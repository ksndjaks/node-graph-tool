import { analyzeDag } from '../../../core/engine';
import type { ItemNotes } from '../../../core/types/annotations';
import type { GraphEvaluationResult } from '../../../core/types/extension';
import type { CoreEdge, CoreNode, FlowPort } from '../../../core/types/graph';
import {
  evaluateDeepLearningGraph,
  getDeepLearningEdgeEval,
  getDeepLearningNodeEval,
  getDeepLearningSummary,
} from '../engine';
import { operatorRegistry } from '../operators';
import type {
  DeepLearningGraphSummary,
  DeepLearningNodeEval,
  TensorShape,
} from '../types';

export interface CodegenResult {
  ok: boolean;
  code: string;
  className: string;
  warnings: string[];
  errors: string[];
  inputShapes: Record<string, TensorShape>;
  outputCount: number;
}

export interface GeneratePyTorchCodeParams {
  nodes: CoreNode[];
  edges: CoreEdge[];
  itemNotes?: ItemNotes;
  evaluation?: GraphEvaluationResult;
  className?: string;
}

const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await',
  'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
  'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'try', 'while', 'with', 'yield',
]);

const RESERVED_MODULE_ATTRS = new Set([
  ...PYTHON_KEYWORDS,
  'self',
  'forward',
  'training',
  'eval',
  'train',
  'modules',
  'named_modules',
  'children',
  'named_children',
  'parameters',
  'named_parameters',
  'buffers',
  'named_buffers',
  'state_dict',
  'load_state_dict',
  'to',
  'cpu',
  'cuda',
  'zero_grad',
]);

function isDeepLearningNode(node: CoreNode): boolean {
  return node.type.startsWith('dl.') || operatorRegistry.has(node.type);
}

function resolvePortId(handle: string | null | undefined, ports: FlowPort[]): string | undefined {
  if (handle != null) return handle;
  return ports.length === 1 ? ports[0].id : undefined;
}

function sanitizeClassName(rawName?: string): string {
  const trimmed = rawName?.trim() ?? '';
  if (trimmed.length === 0) return 'CustomModel';

  const words = trimmed
    .replace(/[^A-Za-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'CustomModel';

  const joined = words
    .map((word) => (words.length > 1 ? word[0].toUpperCase() + word.slice(1) : word))
    .join('');
  const candidate = /^\d/.test(joined) ? `Model_${joined}` : joined;
  return PYTHON_KEYWORDS.has(candidate) ? `${candidate}Model` : candidate;
}

function buildLayerAttrBase(raw: string): string {
  const sanitized = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  const core = sanitized.length > 0 ? sanitized : 'item';
  return core.startsWith('layer_') ? core : `layer_${core}`;
}

function allocateUniqueName(
  base: string,
  used: Set<string>,
  reserved: Set<string> = PYTHON_KEYWORDS,
): string {
  let candidate = reserved.has(base) ? `${base}_layer` : base;
  if (!used.has(candidate) && !reserved.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}_${suffix}`) || reserved.has(`${candidate}_${suffix}`)) {
    suffix += 1;
  }
  const unique = `${candidate}_${suffix}`;
  used.add(unique);
  return unique;
}

function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
}

function formatNoteComments(
  itemNotes: ItemNotes,
  nodeId: string,
  indent: string,
): string[] {
  const note = itemNotes[nodeId];
  if (!note || note.exportAsCodeComment !== true) return [];
  if (typeof note.content !== 'string') return [];

  const normalized = normalizeLineBreaks(note.content).trim();
  if (normalized.length === 0) return [];

  const lines = normalized
    .split('\n')
    .map((line) => line.trimEnd());
  return lines.map((line, index) => {
    if (index === 0) return `${indent}# [Note] ${line}`;
    return line.length > 0 ? `${indent}# ${line}` : `${indent}#`;
  });
}

function buildDiagnosticCode(className: string, messages: string[], warnings: string[]): string {
  const lines = [
    `# 无法生成可运行的 PyTorch 模型 (${className})，请先修复以下问题：`,
    ...messages.map((message) => `# - ${normalizeLineBreaks(message).replace(/\n/g, ' ')}`),
  ];
  if (warnings.length > 0) {
    lines.push('#');
    lines.push('# 附加提示：');
    for (const warning of warnings) {
      lines.push(`# - ${normalizeLineBreaks(warning).replace(/\n/g, ' ')}`);
    }
  }
  return lines.join('\n');
}

function resolveFreshEvaluation(
  nodes: CoreNode[],
  edges: CoreEdge[],
  dlNodes: CoreNode[],
  dlEdges: CoreEdge[],
  provided?: GraphEvaluationResult,
): {
  raw: GraphEvaluationResult;
  summary: DeepLearningGraphSummary | undefined;
  nodeEvals: Record<string, DeepLearningNodeEval>;
} {
  const providedSummary = getDeepLearningSummary(provided);
  if (provided && providedSummary) {
    const nodeEvals: Record<string, DeepLearningNodeEval> = {};
    let allMatched = true;
    for (const node of dlNodes) {
      const nodeEval = getDeepLearningNodeEval(provided, node.id);
      if (!nodeEval) {
        allMatched = false;
        break;
      }
      nodeEvals[node.id] = nodeEval;
    }
    if (allMatched && dlEdges.every((edge) => Boolean(getDeepLearningEdgeEval(provided, edge.id)))) {
      return { raw: provided, summary: providedSummary, nodeEvals };
    }
  }

  const evaluated = evaluateDeepLearningGraph({
    nodes,
    edges,
    extensionData: {},
  });
  const nodeEvals: Record<string, DeepLearningNodeEval> = {};
  for (const node of dlNodes) {
    const nodeEval = getDeepLearningNodeEval(evaluated, node.id);
    if (nodeEval) {
      nodeEvals[node.id] = nodeEval;
    }
  }
  return {
    raw: evaluated,
    summary: getDeepLearningSummary(evaluated),
    nodeEvals,
  };
}

/**
 * Translates a validated deep-learning DAG into a runnable PyTorch `nn.Module`
 * script purely via the operator registry templates, preserving multi-branch
 * skip connections and node comments opted into code export.
 */
export function generatePyTorchCode(params: GeneratePyTorchCodeParams): CodegenResult {
  const className = sanitizeClassName(params.className);
  const nodes = params.nodes ?? [];
  const edges = params.edges ?? [];
  const itemNotes = params.itemNotes ?? {};
  const warnings: string[] = [];

  try {
    const dlNodes = nodes.filter(isDeepLearningNode);
    const dlNodeIds = new Set(dlNodes.map((node) => node.id));
    const dlEdges = edges.filter((edge) => dlNodeIds.has(edge.source) && dlNodeIds.has(edge.target));

    if (nodes.length > dlNodes.length) {
      warnings.push(`已忽略 ${nodes.length - dlNodes.length} 个非深度学习节点`);
    }

    if (dlNodes.length === 0) {
      const errors = ['当前画布没有深度学习算子节点'];
      return {
        ok: false,
        code: buildDiagnosticCode(className, errors, warnings),
        className,
        warnings,
        errors,
        inputShapes: {},
        outputCount: 0,
      };
    }

    const { raw, summary, nodeEvals } = resolveFreshEvaluation(
      nodes,
      edges,
      dlNodes,
      dlEdges,
      params.evaluation,
    );
    const dag = analyzeDag(dlNodes, dlEdges);

    const collectedErrors: string[] = [];
    if (dag.cycle) {
      collectedErrors.push(`检测到循环依赖: ${dag.cycle.join(' -> ')}`);
    }
    if (raw.errors) {
      for (const error of raw.errors) {
        if (!collectedErrors.includes(error.message)) {
          collectedErrors.push(error.message);
        }
      }
    }
    for (const node of dlNodes) {
      const nodeEval = nodeEvals[node.id];
      if (!nodeEval) {
        collectedErrors.push(`节点 ${node.id} 缺少推导结果`);
        continue;
      }
      if (nodeEval.status === 'error' && nodeEval.errorMessage && !collectedErrors.includes(nodeEval.errorMessage)) {
        collectedErrors.push(nodeEval.errorMessage);
      } else if (nodeEval.status === 'pending') {
        const label = node.data.title || node.id;
        collectedErrors.push(`节点 ${label} (${node.id}) 处于 pending 状态，请先检查上游错误或补全输入连线`);
      }
    }

    if (collectedErrors.length > 0 || !summary || dag.topologicalOrder.length !== dlNodes.length) {
      const finalErrors = collectedErrors.length > 0 ? collectedErrors : ['计算图尚不完整，无法生成 PyTorch 代码'];
      return {
        ok: false,
        code: buildDiagnosticCode(className, finalErrors, warnings),
        className,
        warnings,
        errors: finalErrors,
        inputShapes: {},
        outputCount: 0,
      };
    }

    const dlNodeById = new Map(dlNodes.map((node) => [node.id, node]));
    const incomingByNode = new Map<string, CoreEdge[]>();
    const outgoingCount = new Map<string, number>();
    for (const node of dlNodes) {
      incomingByNode.set(node.id, []);
      outgoingCount.set(node.id, 0);
    }
    for (const edge of dlEdges) {
      incomingByNode.get(edge.target)?.push(edge);
      outgoingCount.set(edge.source, (outgoingCount.get(edge.source) ?? 0) + 1);
    }

    const sourceNodes = dag.topologicalOrder
      .map((nodeId) => dlNodeById.get(nodeId))
      .filter((node): node is CoreNode => {
        if (!node) return false;
        const definition = operatorRegistry.get(node.type);
        return Boolean(definition && (definition.inputs ?? []).length === 0);
      });

    const usedAttrNames = new Set<string>(RESERVED_MODULE_ATTRS);
    const usedVarNames = new Set<string>(['self', ...PYTHON_KEYWORDS]);
    const inputVarByNodeId = new Map<string, string>();
    const inputShapes: Record<string, TensorShape> = {};
    const inputArgOrder: Array<{ varName: string; shape: TensorShape }> = [];

    sourceNodes.forEach((node, index) => {
      const baseName = sourceNodes.length === 1 ? 'x' : `x_${index + 1}`;
      const varName = allocateUniqueName(baseName, usedVarNames);
      inputVarByNodeId.set(node.id, varName);
      const shape = nodeEvals[node.id]?.outputShape ?? [];
      inputShapes[varName] = shape;
      inputArgOrder.push({ varName, shape });
    });

    const initLines: string[] = [];
    const forwardLines: string[] = [];
    const nodeOutputVar = new Map<string, string>();
    let stepIndex = 1;

    for (const nodeId of dag.topologicalOrder) {
      const node = dlNodeById.get(nodeId);
      if (!node) continue;

      const definition = operatorRegistry.get(node.type);
      if (!definition) {
        const errors = [`未注册的深度学习算子: ${node.type}`];
        return {
          ok: false,
          code: buildDiagnosticCode(className, errors, warnings),
          className,
          warnings,
          errors,
          inputShapes,
          outputCount: 0,
        };
      }

      const inputPorts = definition.inputs ?? [];
      const noteComments = formatNoteComments(itemNotes, node.id, '        ');

      if (inputPorts.length === 0) {
        const inputVar = inputVarByNodeId.get(node.id) ?? allocateUniqueName('x', usedVarNames);
        nodeOutputVar.set(node.id, inputVar);
        if (noteComments.length > 0) {
          forwardLines.push(...noteComments);
          forwardLines.push(
            `        ${definition.pytorch.buildForwardLine({
              node,
              inputVariables: [inputVar],
              outputVariable: inputVar,
            })}`,
          );
        }
        continue;
      }

      const incomingEdges = incomingByNode.get(node.id) ?? [];
      const edgeByPortId = new Map<string, CoreEdge>();
      for (const edge of incomingEdges) {
        const portId = resolvePortId(edge.targetHandle, inputPorts);
        if (portId) {
          edgeByPortId.set(portId, edge);
        }
      }

      const inputVariables = inputPorts.map((port) => {
        const incomingEdge = edgeByPortId.get(port.id);
        return incomingEdge ? (nodeOutputVar.get(incomingEdge.source) ?? 'x') : 'x';
      });

      const attrName = allocateUniqueName(
        buildLayerAttrBase(node.id),
        usedAttrNames,
        RESERVED_MODULE_ATTRS,
      );
      const effectiveNode: CoreNode = { ...node, id: attrName };
      const initLine = definition.pytorch.buildInitLine(effectiveNode).trim();

      while (usedVarNames.has(`x_${stepIndex}`)) {
        stepIndex += 1;
      }
      const outputVar = allocateUniqueName(`x_${stepIndex}`, usedVarNames);
      stepIndex += 1;
      nodeOutputVar.set(node.id, outputVar);

      if (initLine.length > 0) {
        if (noteComments.length > 0) {
          initLines.push(...noteComments);
        }
        initLines.push(`        ${initLine}`);
      } else if (noteComments.length > 0) {
        forwardLines.push(...noteComments);
      }

      const forwardLine = definition.pytorch.buildForwardLine({
        node: effectiveNode,
        inputVariables,
        outputVariable: outputVar,
      }).trim();
      forwardLines.push(`        ${forwardLine}`);
    }

    const sinkVars = dag.topologicalOrder
      .filter((nodeId) => (outgoingCount.get(nodeId) ?? 0) === 0)
      .map((nodeId) => nodeOutputVar.get(nodeId))
      .filter((varName): varName is string => Boolean(varName));

    if (sinkVars.length === 0) {
      const errors = ['未能识别模型输出节点'];
      return {
        ok: false,
        code: buildDiagnosticCode(className, errors, warnings),
        className,
        warnings,
        errors,
        inputShapes,
        outputCount: 0,
      };
    }

    const forwardSignatureArgs = ['self', ...inputArgOrder.map((entry) => entry.varName)].join(', ');
    const returnExpr = sinkVars.length === 1 ? sinkVars[0] : `(${sinkVars.join(', ')})`;

    const mainSampleLines = inputArgOrder.map(
      ({ varName, shape }) => `    sample_${varName} = torch.randn(${shape.join(', ')})`,
    );
    const mainCallArgs = inputArgOrder.map(({ varName }) => `sample_${varName}`).join(', ');

    const codeLines = [
      'import torch',
      'import torch.nn as nn',
      '',
      '',
      `class ${className}(nn.Module):`,
      '    def __init__(self) -> None:',
      '        super().__init__()',
      ...initLines,
      '',
      `    def forward(${forwardSignatureArgs}):`,
      ...forwardLines,
      `        return ${returnExpr}`,
      '',
      '',
      'if __name__ == "__main__":',
      `    model = ${className}()`,
      '    model.eval()',
      ...mainSampleLines,
      '    with torch.no_grad():',
      `        output = model(${mainCallArgs})`,
      '    if isinstance(output, tuple):',
      '        print("Output shapes:", [tuple(item.shape) for item in output])',
      '    else:',
      '        print("Output shape:", tuple(output.shape))',
      '',
    ];

    return {
      ok: true,
      code: codeLines.join('\n'),
      className,
      warnings,
      errors: [],
      inputShapes,
      outputCount: sinkVars.length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const errors = [`代码生成异常: ${message}`];
    return {
      ok: false,
      code: buildDiagnosticCode(className, errors, warnings),
      className,
      warnings,
      errors,
      inputShapes: {},
      outputCount: 0,
    };
  }
}
