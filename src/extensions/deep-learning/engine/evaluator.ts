import { analyzeDag, topologicalSort } from '../../../core/engine';
import type {
  GraphEvaluationContext,
  GraphEvaluationError,
  GraphEvaluationResult,
} from '../../../core/types/extension';
import type { CoreEdge, CoreNode, FlowPort } from '../../../core/types/graph';
import {
  formatFlops,
  formatParamCount,
  formatTensorShape,
  operatorRegistry,
} from '../operators';
import type {
  DeepLearningEdgeEval,
  DeepLearningGraphSummary,
  DeepLearningNodeEval,
  TensorShape,
} from '../types';

export const DEEP_LEARNING_SUMMARY_KEY = 'deep-learning:summary';

const DEEP_LEARNING_EXTENSION_ID = 'deep-learning';

type NodeStatus = DeepLearningNodeEval['status'];

interface NormalizedIncomingEdge {
  edge: CoreEdge;
  portId: string;
  sourceHandle: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTensorShape(value: unknown): value is TensorShape {
  return Array.isArray(value) && value.every((dimension) => typeof dimension === 'number' && Number.isFinite(dimension));
}

function isShapeRecord(value: unknown): value is Record<string, TensorShape> {
  return isRecord(value) && Object.values(value).every(isTensorShape);
}

function isNodeEval(value: unknown): value is DeepLearningNodeEval {
  return isRecord(value)
    && typeof value.nodeId === 'string'
    && typeof value.operatorType === 'string'
    && (value.status === 'ok' || value.status === 'error' || value.status === 'pending')
    && isShapeRecord(value.inputShapes)
    && (value.hasBatchAxis === undefined || typeof value.hasBatchAxis === 'boolean')
    && typeof value.paramsCount === 'number'
    && typeof value.flops === 'number'
    && typeof value.summaryText === 'string'
    && typeof value.topoIndex === 'number';
}

function isEdgeEval(value: unknown): value is DeepLearningEdgeEval {
  return isRecord(value)
    && typeof value.edgeId === 'string'
    && (value.status === 'ok' || value.status === 'error' || value.status === 'pending')
    && (value.shape === undefined || isTensorShape(value.shape))
    && (value.hasBatchAxis === undefined || typeof value.hasBatchAxis === 'boolean');
}

function isGraphSummary(value: unknown): value is DeepLearningGraphSummary {
  return isRecord(value)
    && typeof value.totalParams === 'number'
    && typeof value.totalFlops === 'number'
    && typeof value.formattedParams === 'string'
    && typeof value.formattedFlops === 'string'
    && typeof value.validNodes === 'number'
    && typeof value.errorNodes === 'number'
    && typeof value.pendingNodes === 'number'
    && typeof value.hasCycle === 'boolean'
    && Array.isArray(value.cycleNodeIds)
    && value.cycleNodeIds.every((id) => typeof id === 'string')
    && Array.isArray(value.topoOrder)
    && value.topoOrder.every((id) => typeof id === 'string');
}

function isDeepLearningNode(node: CoreNode): boolean {
  return node.type.startsWith('dl.') || operatorRegistry.has(node.type);
}

function resolvePortId(handle: string | null | undefined, ports: FlowPort[]): string | undefined {
  if (handle != null) return handle;
  return ports.length === 1 ? ports[0].id : undefined;
}

function baseNodeEval(
  node: CoreNode,
  status: NodeStatus,
  topoIndex: number,
  inputShapes: Record<string, TensorShape> = {},
): DeepLearningNodeEval {
  return {
    nodeId: node.id,
    operatorType: node.type,
    status,
    inputShapes,
    paramsCount: 0,
    flops: 0,
    summaryText: status === 'pending' ? '等待上游张量形状' : '',
    topoIndex,
  };
}

function failNode(
  node: CoreNode,
  topoIndex: number,
  inputShapes: Record<string, TensorShape>,
  code: string,
  message: string,
  portId: string | undefined,
  errors: GraphEvaluationError[],
): DeepLearningNodeEval {
  const evaluation: DeepLearningNodeEval = {
    ...baseNodeEval(node, 'error', topoIndex, inputShapes),
    summaryText: message,
    errorMessage: message,
    ...(portId !== undefined ? { errorPortId: portId } : {}),
  };
  errors.push({
    code,
    message,
    extensionId: DEEP_LEARNING_EXTENSION_ID,
    nodeId: node.id,
    ...(portId !== undefined ? { details: { portId } } : {}),
  });
  return evaluation;
}

function buildSummary(
  nodeResults: Record<string, DeepLearningNodeEval>,
  topoOrder: string[],
  cycleNodeIds: string[],
): DeepLearningGraphSummary {
  const evaluations = Object.values(nodeResults);
  const totalParams = evaluations.reduce((total, evaluation) => total + (evaluation.status === 'ok' ? evaluation.paramsCount : 0), 0);
  const totalFlops = evaluations.reduce((total, evaluation) => total + (evaluation.status === 'ok' ? evaluation.flops : 0), 0);
  return {
    totalParams,
    totalFlops,
    formattedParams: formatParamCount(totalParams),
    formattedFlops: formatFlops(totalFlops),
    validNodes: evaluations.filter((evaluation) => evaluation.status === 'ok').length,
    errorNodes: evaluations.filter((evaluation) => evaluation.status === 'error').length,
    pendingNodes: evaluations.filter((evaluation) => evaluation.status === 'pending').length,
    hasCycle: cycleNodeIds.length > 0,
    cycleNodeIds,
    topoOrder,
  };
}

function buildResult(
  nodeResults: Record<string, DeepLearningNodeEval>,
  edgeResults: Record<string, DeepLearningEdgeEval>,
  errors: GraphEvaluationError[],
  topoOrder: string[],
  cycleNodeIds: string[],
): GraphEvaluationResult {
  const summary = buildSummary(nodeResults, topoOrder, cycleNodeIds);
  return {
    values: { [DEEP_LEARNING_SUMMARY_KEY]: summary },
    nodeResults,
    edgeResults,
    metrics: {
      totalParams: summary.totalParams,
      totalFlops: summary.totalFlops,
      formattedParams: summary.formattedParams,
      formattedFlops: summary.formattedFlops,
      validNodes: summary.validNodes,
      errorNodes: summary.errorNodes,
      pendingNodes: summary.pendingNodes,
    },
    errors,
  };
}

/**
 * Evaluates deep-learning operators in stable topological order. Operator-specific
 * shape rules stay entirely in the registry; this engine only resolves graph wiring,
 * propagates failures, and aggregates registry-provided metrics.
 */
export function evaluateDeepLearningGraph(context: GraphEvaluationContext): GraphEvaluationResult {
  const { nodes, edges } = context;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const dlNodes = nodes.filter(isDeepLearningNode);
  const dlNodeById = new Map(dlNodes.map((node) => [node.id, node]));
  const dlEdges = edges.filter((edge) => dlNodeById.has(edge.source) && dlNodeById.has(edge.target));
  const incomingByNode = new Map<string, CoreEdge[]>();
  const nodeResults: Record<string, DeepLearningNodeEval> = {};
  const edgeResults: Record<string, DeepLearningEdgeEval> = {};
  const errors: GraphEvaluationError[] = [];

  for (const node of dlNodes) {
    incomingByNode.set(node.id, []);
  }
  for (const edge of dlEdges) {
    incomingByNode.get(edge.target)?.push(edge);
    edgeResults[edge.id] = { edgeId: edge.id, status: 'pending' };
  }

  const invalidEndpointEdges = edges.filter(
    (edge) => (!nodeById.has(edge.source) || !nodeById.has(edge.target))
      && (dlNodeById.has(edge.source) || dlNodeById.has(edge.target)),
  );
  if (invalidEndpointEdges.length > 0) {
    for (const node of dlNodes) {
      nodeResults[node.id] = baseNodeEval(node, 'pending', -1);
    }
    for (const edge of invalidEndpointEdges) {
      const message = `连线 ${edge.source} -> ${edge.target} 引用了不存在的节点`;
      edgeResults[edge.id] = { edgeId: edge.id, status: 'error', errorMessage: message };
      errors.push({
        code: 'DL_INVALID_ENDPOINT',
        message,
        extensionId: DEEP_LEARNING_EXTENSION_ID,
        edgeId: edge.id,
      });
    }
    return buildResult(nodeResults, edgeResults, errors, [], []);
  }

  const cycleNodeIds: string[] = [];
  const cycleNodeIdSet = new Set<string>();
  const cycleMessagesByNode = new Map<string, string>();
  try {
    let remainingNodes = dlNodes;
    let remainingEdges = dlEdges;
    while (remainingNodes.length > 0) {
      const analysis = analyzeDag(remainingNodes, remainingEdges);
      const cycle = analysis.cycle;
      if (!cycle || cycle.length === 0) break;

      const message = `检测到循环依赖: ${cycle.join(' -> ')}`;
      const uniqueCycleNodes = [...new Set(cycle)];
      for (const nodeId of uniqueCycleNodes) {
        if (!cycleNodeIdSet.has(nodeId)) {
          cycleNodeIdSet.add(nodeId);
          cycleNodeIds.push(nodeId);
          cycleMessagesByNode.set(nodeId, message);
        }
      }
      remainingNodes = dlNodes.filter((node) => !cycleNodeIdSet.has(node.id));
      remainingEdges = dlEdges.filter((edge) => !cycleNodeIdSet.has(edge.source) && !cycleNodeIdSet.has(edge.target));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const node of dlNodes) nodeResults[node.id] = baseNodeEval(node, 'pending', -1);
    for (const edge of dlEdges) edgeResults[edge.id] = { edgeId: edge.id, status: 'error', errorMessage: message };
    errors.push({
      code: 'DL_GRAPH_ANALYSIS_FAILED',
      message,
      extensionId: DEEP_LEARNING_EXTENSION_ID,
    });
    return buildResult(nodeResults, edgeResults, errors, [], []);
  }

  const acyclicNodes = dlNodes.filter((node) => !cycleNodeIdSet.has(node.id));
  const acyclicEdges = dlEdges.filter((edge) => !cycleNodeIdSet.has(edge.source) && !cycleNodeIdSet.has(edge.target));

  if (cycleNodeIds.length > 0) {
    for (const nodeId of cycleNodeIds) {
      const node = dlNodeById.get(nodeId);
      if (!node) continue;
      const message = cycleMessagesByNode.get(nodeId) ?? `检测到循环依赖: ${cycleNodeIds.join(' -> ')}`;
      nodeResults[nodeId] = {
        ...baseNodeEval(node, 'error', -1),
        summaryText: message,
        errorMessage: message,
      };
      errors.push({
        code: 'DL_CYCLE_DETECTED',
        message,
        extensionId: DEEP_LEARNING_EXTENSION_ID,
        nodeId,
        details: { cycleNodeIds },
      });
    }
  }

  let topoOrder: string[] = [];
  try {
    topoOrder = topologicalSort(acyclicNodes, acyclicEdges);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const node of acyclicNodes) nodeResults[node.id] = baseNodeEval(node, 'pending', -1);
    errors.push({
      code: 'DL_GRAPH_ANALYSIS_FAILED',
      message,
      extensionId: DEEP_LEARNING_EXTENSION_ID,
    });
  }

  for (let topoIndex = 0; topoIndex < topoOrder.length; topoIndex += 1) {
    const nodeId = topoOrder[topoIndex];
    const node = dlNodeById.get(nodeId);
    if (!node) continue;
    const definition = operatorRegistry.get(node.type);
    if (!definition) {
      nodeResults[nodeId] = failNode(
        node,
        topoIndex,
        {},
        'DL_UNKNOWN_OPERATOR',
        `未注册的深度学习算子: ${node.type}`,
        undefined,
        errors,
      );
      continue;
    }

    const inputPorts = definition.inputs ?? [];
    const inputPortIds = new Set(inputPorts.map((port) => port.id));
    const normalizedIncoming: NormalizedIncomingEdge[] = [];
    let wiringError: { code: string; message: string; portId?: string } | undefined;

    for (const edge of incomingByNode.get(nodeId) ?? []) {
      const portId = resolvePortId(edge.targetHandle, inputPorts);
      if (!portId || !inputPortIds.has(portId)) {
        wiringError ??= {
          code: 'DL_INVALID_PORT',
          message: `节点 ${nodeId} 收到未知输入端口 ${edge.targetHandle ?? '(未指定)'} 的连线`,
          portId: edge.targetHandle ?? undefined,
        };
        continue;
      }
      const sourceHandle = resolvePortId(edge.sourceHandle, outputPortsForSource(dlNodeById, edge.source));
      if (!sourceHandle) {
        wiringError ??= {
          code: 'DL_INVALID_PORT',
          message: `连线 ${edge.id} 的来源节点 ${edge.source} 未指定输出端口`,
          portId,
        };
        continue;
      }
      const sourceDefinition = operatorRegistry.get(dlNodeById.get(edge.source)?.type ?? '');
      if (sourceDefinition && !(sourceDefinition.outputs ?? []).some((port) => port.id === sourceHandle)) {
        wiringError ??= {
          code: 'DL_INVALID_PORT',
          message: `连线 ${edge.id} 引用了不存在的来源端口 ${sourceHandle}`,
          portId,
        };
        continue;
      }
      normalizedIncoming.push({ edge, portId, sourceHandle });
    }

    const missingInputPorts: FlowPort[] = [];
    for (const port of inputPorts) {
      const connections = normalizedIncoming.filter((incoming) => incoming.portId === port.id);
      if (connections.length === 0) {
        missingInputPorts.push(port);
      } else if (connections.length > 1) {
        wiringError ??= {
          code: 'DL_MULTIPLE_INPUTS',
          message: `节点 ${nodeId} 的输入端口 ${port.id} 只能连接一条连线，实际收到 ${connections.length} 条`,
          portId: port.id,
        };
      }
    }

    if (wiringError) {
      nodeResults[nodeId] = failNode(
        node,
        topoIndex,
        {},
        wiringError.code,
        wiringError.message,
        wiringError.portId,
        errors,
      );
      continue;
    }

    const inputShapes: Record<string, TensorShape> = {};
    let waitingForUpstream = false;
    for (const incoming of normalizedIncoming) {
      const sourceEvaluation = nodeResults[incoming.edge.source];
      if (!sourceEvaluation || sourceEvaluation.status !== 'ok' || !sourceEvaluation.outputShape) {
        waitingForUpstream = true;
        continue;
      }
      inputShapes[incoming.portId] = sourceEvaluation.outputShape;
    }

    if (missingInputPorts.length > 0) {
      const missingSummary = `等待输入端口 ${missingInputPorts.map((port) => port.id).join(', ')} 连线`;
      nodeResults[nodeId] = {
        ...baseNodeEval(node, 'pending', topoIndex, inputShapes),
        summaryText: missingSummary,
      };
      continue;
    }

    if (waitingForUpstream) {
      nodeResults[nodeId] = baseNodeEval(node, 'pending', topoIndex, inputShapes);
      continue;
    }

    let inference;
    try {
      inference = definition.infer(node, inputShapes);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      nodeResults[nodeId] = failNode(
        node,
        topoIndex,
        inputShapes,
        'DL_INFERENCE_FAILED',
        `算子 ${node.type} 推导失败: ${message}`,
        undefined,
        errors,
      );
      continue;
    }

    if (!inference.ok) {
      nodeResults[nodeId] = failNode(
        node,
        topoIndex,
        inputShapes,
        'DL_INFERENCE_FAILED',
        inference.error,
        inference.portId,
        errors,
      );
      continue;
    }

    const inputsHaveBatchAxis = normalizedIncoming.every(
      (incoming) => nodeResults[incoming.edge.source]?.hasBatchAxis !== false,
    );
    const hasBatchAxis = inputsHaveBatchAxis && inference.hasBatchAxis !== false;

    let summaryText: string;
    try {
      summaryText = definition.formatSummary(node, inference);
    } catch {
      summaryText = formatTensorShape(inference.outputShape, hasBatchAxis);
    }

    nodeResults[nodeId] = {
      ...baseNodeEval(node, 'ok', topoIndex, inputShapes),
      outputShape: inference.outputShape,
      hasBatchAxis,
      formattedOutputShape: formatTensorShape(inference.outputShape, hasBatchAxis),
      paramsCount: inference.paramsCount,
      flops: inference.flops,
      summaryText,
    };
  }

  for (const edge of dlEdges) {
    const sourceEvaluation = nodeResults[edge.source];
    if (!sourceEvaluation) {
      edgeResults[edge.id] = {
        edgeId: edge.id,
        status: 'error',
        errorMessage: `来源节点 ${edge.source} 缺少求值结果`,
      };
    } else if (sourceEvaluation.status === 'error') {
      edgeResults[edge.id] = {
        edgeId: edge.id,
        status: 'error',
        errorMessage: sourceEvaluation.errorMessage ?? '来源节点推导失败',
      };
    } else if (sourceEvaluation.status === 'pending' || !sourceEvaluation.outputShape) {
      edgeResults[edge.id] = { edgeId: edge.id, status: 'pending' };
    } else {
      const hasBatchAxis = sourceEvaluation.hasBatchAxis !== false;
      edgeResults[edge.id] = {
        edgeId: edge.id,
        status: 'ok',
        shape: sourceEvaluation.outputShape,
        hasBatchAxis,
        formattedShape: sourceEvaluation.formattedOutputShape
          ?? formatTensorShape(sourceEvaluation.outputShape, hasBatchAxis),
      };
    }
  }

  return buildResult(nodeResults, edgeResults, errors, topoOrder, cycleNodeIds);
}

function outputPortsForSource(nodeById: Map<string, CoreNode>, sourceId: string): FlowPort[] {
  const source = nodeById.get(sourceId);
  if (!source) return [];
  return operatorRegistry.get(source.type)?.outputs ?? [];
}

export function getDeepLearningSummary(evaluation: GraphEvaluationResult | undefined): DeepLearningGraphSummary | undefined {
  const summary = evaluation?.values?.[DEEP_LEARNING_SUMMARY_KEY];
  return isGraphSummary(summary) ? summary : undefined;
}

export function getDeepLearningNodeEval(
  evaluation: GraphEvaluationResult | undefined,
  nodeId: string,
): DeepLearningNodeEval | undefined {
  const nodeEvaluation = evaluation?.nodeResults?.[nodeId];
  return isNodeEval(nodeEvaluation) ? nodeEvaluation : undefined;
}

export function getDeepLearningEdgeEval(
  evaluation: GraphEvaluationResult | undefined,
  edgeId: string,
): DeepLearningEdgeEval | undefined {
  const edgeEvaluation = evaluation?.edgeResults?.[edgeId];
  return isEdgeEval(edgeEvaluation) ? edgeEvaluation : undefined;
}
