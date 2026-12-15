import type { CoreNode, FlowPort, Size } from '../../core/types/graph';

export type TensorShape = number[];

export type OperatorCategory =
  | '输入'
  | '卷积与池化'
  | '归一化与激活'
  | '张量运算'
  | '全连接与注意力';

export type OperatorParamKind = 'number' | 'boolean' | 'select';

export type OperatorParamValue = string | number | boolean;

export interface OperatorParamSchema {
  key: string;
  label: string;
  kind: OperatorParamKind;
  defaultValue: OperatorParamValue;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  options?: string[];
  description?: string;
}

export type OperatorInputShapes = Record<string, TensorShape | undefined>;

export type OperatorInferenceResult =
  | {
    ok: true;
    outputShape: TensorShape;
    paramsCount: number;
    flops: number;
    hasBatchAxis?: boolean;
  }
  | {
    ok: false;
    error: string;
    portId?: string;
  };

export interface OperatorInferenceContext {
  node: CoreNode;
  inputShapes: OperatorInputShapes;
  params: Record<string, OperatorParamValue>;
}

export type RawOperatorInfer = (context: OperatorInferenceContext) => OperatorInferenceResult;

/** Supports both infer(node, inputShapes) and infer({ node, inputShapes }). */
export type OperatorInfer = (
  nodeOrContext: CoreNode | OperatorInferenceContext,
  inputShapes?: OperatorInputShapes,
) => OperatorInferenceResult;

export interface OperatorPyTorchContext {
  node: CoreNode;
  inputVariables: string[];
  outputVariable: string;
}

export interface DeepLearningOperatorDefinition {
  type: string;
  label: string;
  category: OperatorCategory;
  description: string;
  color: string;
  defaultSize: Size;
  inputs: FlowPort[];
  outputs: FlowPort[];
  paramsSchema: OperatorParamSchema[];
  defaultParams: Record<string, OperatorParamValue>;
  infer: OperatorInfer;
  formatSummary: (node: CoreNode, result?: OperatorInferenceResult) => string;
  pytorch: {
    buildInitLine: (node: CoreNode) => string;
    buildForwardLine: (context: OperatorPyTorchContext) => string;
  };
}

export type DeepLearningOperatorInit = Omit<DeepLearningOperatorDefinition, 'infer'> & {
  infer: RawOperatorInfer;
};

export interface DeepLearningNodeEval {
  nodeId: string;
  operatorType: string;
  status: 'ok' | 'error' | 'pending';
  inputShapes: Record<string, TensorShape>;
  outputShape?: TensorShape;
  formattedOutputShape?: string;
  hasBatchAxis?: boolean;
  paramsCount: number;
  flops: number;
  summaryText: string;
  errorMessage?: string;
  errorPortId?: string;
  topoIndex: number;
}

export interface DeepLearningEdgeEval {
  edgeId: string;
  status: 'ok' | 'error' | 'pending';
  shape?: TensorShape;
  formattedShape?: string;
  hasBatchAxis?: boolean;
  errorMessage?: string;
}

export interface DeepLearningGraphSummary {
  totalParams: number;
  totalFlops: number;
  formattedParams: string;
  formattedFlops: string;
  validNodes: number;
  errorNodes: number;
  pendingNodes: number;
  hasCycle: boolean;
  cycleNodeIds: string[];
  topoOrder: string[];
}
