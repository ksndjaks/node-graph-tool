import type {
  FlowExtension,
  GraphEvaluationError,
  GraphEvaluationResult,
} from '../types/extension';

export interface PipelineGraph {
  nodes: import('../types/graph').CoreNode[];
  edges: import('../types/graph').CoreEdge[];
}

export interface ExtensionPipelineResult {
  values: Record<string, unknown>;
  nodeResults: Record<string, unknown>;
  edgeResults: Record<string, unknown>;
  metrics: Record<string, number | string>;
  errors: GraphEvaluationError[];
  extensionResults: Record<string, GraphEvaluationResult>;
}

/** Runs enabled extensions sequentially so each evaluator can inspect prior results. */
export async function runExtensionPipeline(
  graph: PipelineGraph,
  extensions: FlowExtension[],
  extensionData: Record<string, unknown> = {},
): Promise<ExtensionPipelineResult> {
  const result: ExtensionPipelineResult = {
    values: {},
    nodeResults: {},
    edgeResults: {},
    metrics: {},
    errors: [],
    extensionResults: {},
  };

  for (const extension of extensions) {
    for (const validate of extension.edgeValidators ?? []) {
      for (const edge of graph.edges) {
        const validationError = validate({
          edge,
          source: graph.nodes.find((node) => node.id === edge.source),
          target: graph.nodes.find((node) => node.id === edge.target),
          nodes: graph.nodes,
          edges: graph.edges,
          extensionData,
        });
        if (validationError) {
          result.errors.push({
            code: 'EDGE_VALIDATION_FAILED',
            message: validationError,
            extensionId: extension.id,
            edgeId: edge.id,
          });
        }
      }
    }

    if (!extension.evaluateGraph) continue;
    try {
      const extensionResult = (await extension.evaluateGraph({
        nodes: graph.nodes,
        edges: graph.edges,
        extensionData,
        previous: result,
      })) ?? {};
      result.extensionResults[extension.id] = extensionResult;
      Object.assign(result.values, extensionResult.values ?? {});
      Object.assign(result.nodeResults, extensionResult.nodeResults ?? {});
      Object.assign(result.edgeResults, extensionResult.edgeResults ?? {});
      Object.assign(result.metrics, extensionResult.metrics ?? {});
      result.errors.push(...(extensionResult.errors ?? []));
    } catch (error) {
      result.errors.push({
        code: 'EXTENSION_EVALUATION_FAILED',
        message: error instanceof Error ? error.message : String(error),
        extensionId: extension.id,
      });
    }
  }

  return result;
}
