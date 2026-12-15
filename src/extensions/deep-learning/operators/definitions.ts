import type { CoreNode, FlowPort } from '../../../core/types/graph';
import type {
  DeepLearningOperatorDefinition,
  OperatorInputShapes,
  OperatorParamValue,
  OperatorPyTorchContext,
  TensorShape,
} from '../types';
import {
  defineOperator,
  formatTensorShape,
  OperatorInferenceError,
  operatorRegistry,
} from './registry';

type Params = Record<string, OperatorParamValue>;

const INPUT_PORT: FlowPort = { id: 'in', label: '输入', dataType: 'tensor' };
const OUTPUT_PORT: FlowPort = { id: 'out', label: '输出', dataType: 'tensor' };
const INPUT_A_PORT: FlowPort = { id: 'in_a', label: '输入 A', dataType: 'tensor' };
const INPUT_B_PORT: FlowPort = { id: 'in_b', label: '输入 B', dataType: 'tensor' };

function numberParam(params: Params, key: string): number {
  return params[key] as number;
}

function booleanParam(params: Params, key: string): boolean {
  return params[key] as boolean;
}

function stringParam(params: Params, key: string): string {
  return params[key] as string;
}

function rawParam(node: CoreNode, key: string, fallback: OperatorParamValue): OperatorParamValue {
  const value = node.data.customProps?.[key];
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return fallback;
}

function validateShape(shape: TensorShape, portId: string): TensorShape {
  if (shape.length === 0 || shape.some((dimension) => !Number.isInteger(dimension) || dimension <= 0)) {
    throw new OperatorInferenceError('张量 Shape 必须由正整数组成', portId);
  }
  return shape;
}

function requireInputShape(inputShapes: OperatorInputShapes, portId = 'in'): TensorShape {
  const shape = inputShapes[portId];
  if (!shape) {
    throw new OperatorInferenceError(`缺少输入端口 ${portId} 的张量 Shape`, portId);
  }
  return validateShape(shape, portId);
}

function requireRank(
  shape: TensorShape,
  rank: number,
  label: string,
  portId = 'in',
): void {
  if (shape.length !== rank) {
    throw new OperatorInferenceError(
      `${label} 期望 ${rank} 维输入，实际收到 ${shape.length} 维`,
      portId,
    );
  }
}

function product(dimensions: number[]): number {
  const value = dimensions.reduce((result, dimension) => result * dimension, 1);
  if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
    throw new OperatorInferenceError('张量元素数量超出可计算范围', 'out');
  }
  return value;
}

function spatialOutputSize(
  inputSize: number,
  kernelSize: number,
  stride: number,
  padding: number,
  dilation: number,
  label: string,
): number {
  const outputSize = Math.floor(
    (inputSize + 2 * padding - dilation * (kernelSize - 1) - 1) / stride + 1,
  );
  if (!Number.isFinite(outputSize) || outputSize <= 0) {
    throw new OperatorInferenceError(
      `${label} 输出空间尺寸必须为正数，请检查 kernel_size、stride、padding 与 dilation`,
      'out',
    );
  }
  return outputSize;
}

function resolveDimension(
  dimension: number,
  rank: number,
  label: string,
  portId = 'in',
): number {
  const resolved = dimension < 0 ? dimension + rank : dimension;
  if (!Number.isInteger(resolved) || resolved < 0 || resolved >= rank) {
    throw new OperatorInferenceError(`${label} ${dimension} 超出张量维度范围 [0, ${rank - 1}]`, portId);
  }
  return resolved;
}

function assertSameShape(left: TensorShape, right: TensorShape, label: string): void {
  if (left.length !== right.length || left.some((dimension, index) => dimension !== right[index])) {
    throw new OperatorInferenceError(
      `${label} 期望两个输入 Shape 完全一致，实际收到 ${formatTensorShape(left)} 与 ${formatTensorShape(right)}`,
      'in_b',
    );
  }
}

function moduleName(node: CoreNode): string {
  const sanitized = node.id.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  const base = sanitized.length > 0 ? sanitized : 'item';
  return base.startsWith('layer_') ? base : `layer_${base}`;
}

function pyValue(value: OperatorParamValue): string {
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string') {
    return `'${value
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')}'`;
  }
  return String(value);
}

function buildInitLine(node: CoreNode, expression: string): string {
  return `self.${moduleName(node)} = ${expression}`;
}

function buildModuleForwardLine(
  context: OperatorPyTorchContext,
  argumentsText?: string,
): string {
  const input = context.inputVariables[0] ?? 'x';
  return `${context.outputVariable} = self.${moduleName(context.node)}(${argumentsText ?? input})`;
}

function createPoolOperator(
  type: 'dl.maxpool2d' | 'dl.avgpool2d',
  label: string,
  moduleName: string,
): DeepLearningOperatorDefinition {
  return defineOperator({
    type,
    label,
    category: '卷积与池化',
    description: `${label}，保持通道数不变并下采样空间尺寸`,
    color: '#06b6d4',
    defaultSize: { width: 230, height: 150 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      {
        key: 'kernel_size',
        label: '池化核',
        kind: 'number',
        defaultValue: 2,
        min: 1,
        step: 1,
        integer: true,
      },
      {
        key: 'stride',
        label: '步长',
        kind: 'number',
        defaultValue: 2,
        min: 1,
        step: 1,
        integer: true,
      },
      {
        key: 'padding',
        label: '填充',
        kind: 'number',
        defaultValue: 0,
        min: 0,
        step: 1,
        integer: true,
      },
    ],
    defaultParams: { kernel_size: 2, stride: 2, padding: 0 },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      requireRank(shape, 4, label);
      const [batch, channels, height, width] = shape;
      const kernelSize = numberParam(params, 'kernel_size');
      const stride = numberParam(params, 'stride');
      const padding = numberParam(params, 'padding');
      const outputHeight = spatialOutputSize(height, kernelSize, stride, padding, 1, label);
      const outputWidth = spatialOutputSize(width, kernelSize, stride, padding, 1, label);
      const outputShape = [batch, channels, outputHeight, outputWidth];
      const macs = batch * channels * outputHeight * outputWidth * kernelSize * kernelSize;
      return { ok: true, outputShape, paramsCount: 0, flops: 2 * macs };
    },
    formatSummary: (node) => {
      const kernelSize = rawParam(node, 'kernel_size', 2);
      const stride = rawParam(node, 'stride', 2);
      const padding = rawParam(node, 'padding', 0);
      return `k=${kernelSize}, s=${stride}, p=${padding}`;
    },
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.${moduleName}(kernel_size=${rawParam(node, 'kernel_size', 2)}, stride=${rawParam(node, 'stride', 2)}, padding=${rawParam(node, 'padding', 0)})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  });
}

export const DEEP_LEARNING_OPERATORS: DeepLearningOperatorDefinition[] = [
  defineOperator({
    type: 'dl.input',
    label: '输入张量',
    category: '输入',
    description: '声明图像、序列或向量输入张量',
    color: '#22c55e',
    defaultSize: { width: 230, height: 170 },
    inputs: [],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      {
        key: 'mode',
        label: '输入模式',
        kind: 'select',
        defaultValue: 'image',
        options: ['image', 'sequence', 'vector'],
      },
      { key: 'batch_size', label: 'Batch', kind: 'number', defaultValue: 1, min: 1, step: 1, integer: true },
      { key: 'channels', label: '通道数', kind: 'number', defaultValue: 3, min: 1, step: 1, integer: true },
      { key: 'height', label: '高度', kind: 'number', defaultValue: 224, min: 1, step: 1, integer: true },
      { key: 'width', label: '宽度', kind: 'number', defaultValue: 224, min: 1, step: 1, integer: true },
      { key: 'seq_len', label: '序列长度', kind: 'number', defaultValue: 128, min: 1, step: 1, integer: true },
      { key: 'features', label: '特征维度', kind: 'number', defaultValue: 768, min: 1, step: 1, integer: true },
    ],
    defaultParams: {
      mode: 'image',
      batch_size: 1,
      channels: 3,
      height: 224,
      width: 224,
      seq_len: 128,
      features: 768,
    },
    infer: ({ params }) => {
      const mode = stringParam(params, 'mode');
      const batch = numberParam(params, 'batch_size');
      const shapeBuilders: Record<string, () => TensorShape> = {
        image: () => [
          batch,
          numberParam(params, 'channels'),
          numberParam(params, 'height'),
          numberParam(params, 'width'),
        ],
        sequence: () => [
          batch,
          numberParam(params, 'seq_len'),
          numberParam(params, 'features'),
        ],
        vector: () => [batch, numberParam(params, 'features')],
      };
      const buildShape = shapeBuilders[mode];
      if (!buildShape) throw new OperatorInferenceError(`不支持的输入模式: ${mode}`, 'out');
      const outputShape = validateShape(buildShape(), 'out');
      return { ok: true, outputShape, paramsCount: 0, flops: 0 };
    },
    formatSummary: (node, result) => {
      const mode = rawParam(node, 'mode', 'image');
      return result?.ok ? `${mode} · ${formatTensorShape(result.outputShape, result.hasBatchAxis)}` : String(mode);
    },
    pytorch: {
      buildInitLine: () => '',
      buildForwardLine: ({ inputVariables, outputVariable }) => (
        `${outputVariable} = ${inputVariables[0] ?? 'x'}`
      ),
    },
  }),

  defineOperator({
    type: 'dl.conv2d',
    label: '二维卷积',
    category: '卷积与池化',
    description: 'Conv2d，支持分组卷积与膨胀卷积',
    color: '#2563eb',
    defaultSize: { width: 250, height: 180 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'in_channels', label: '输入通道', kind: 'number', defaultValue: 3, min: 1, step: 1, integer: true },
      { key: 'out_channels', label: '输出通道', kind: 'number', defaultValue: 16, min: 1, step: 1, integer: true },
      { key: 'kernel_size', label: '卷积核', kind: 'number', defaultValue: 3, min: 1, step: 1, integer: true },
      { key: 'stride', label: '步长', kind: 'number', defaultValue: 1, min: 1, step: 1, integer: true },
      { key: 'padding', label: '填充', kind: 'number', defaultValue: 1, min: 0, step: 1, integer: true },
      { key: 'dilation', label: '膨胀', kind: 'number', defaultValue: 1, min: 1, step: 1, integer: true },
      { key: 'groups', label: '分组数', kind: 'number', defaultValue: 1, min: 1, step: 1, integer: true },
      { key: 'bias', label: '偏置', kind: 'boolean', defaultValue: true },
    ],
    defaultParams: {
      in_channels: 3,
      out_channels: 16,
      kernel_size: 3,
      stride: 1,
      padding: 1,
      dilation: 1,
      groups: 1,
      bias: true,
    },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      requireRank(shape, 4, 'Conv2d');
      const [batch, inputChannels, height, width] = shape;
      const inChannels = numberParam(params, 'in_channels');
      const outChannels = numberParam(params, 'out_channels');
      const kernelSize = numberParam(params, 'kernel_size');
      const stride = numberParam(params, 'stride');
      const padding = numberParam(params, 'padding');
      const dilation = numberParam(params, 'dilation');
      const groups = numberParam(params, 'groups');
      const bias = booleanParam(params, 'bias');

      if (inputChannels !== inChannels) {
        throw new OperatorInferenceError(
          `Conv2d 期望输入通道 ${inChannels}，实际收到 ${inputChannels}`,
          'in',
        );
      }
      if (inChannels % groups !== 0 || outChannels % groups !== 0) {
        throw new OperatorInferenceError(
          `Conv2d 输入通道 (${inChannels}) 与输出通道 (${outChannels}) 必须能被 groups (${groups}) 整除`,
          'in',
        );
      }

      const outputHeight = spatialOutputSize(height, kernelSize, stride, padding, dilation, 'Conv2d');
      const outputWidth = spatialOutputSize(width, kernelSize, stride, padding, dilation, 'Conv2d');
      const outputShape = [batch, outChannels, outputHeight, outputWidth];
      const paramsCount = outChannels * (inChannels / groups) * kernelSize * kernelSize
        + (bias ? outChannels : 0);
      const macs = batch * outputHeight * outputWidth * outChannels
        * (inChannels / groups) * kernelSize * kernelSize;
      return { ok: true, outputShape, paramsCount, flops: 2 * macs };
    },
    formatSummary: (node) => {
      const inChannels = rawParam(node, 'in_channels', 3);
      const outChannels = rawParam(node, 'out_channels', 16);
      const kernelSize = rawParam(node, 'kernel_size', 3);
      const stride = rawParam(node, 'stride', 1);
      const padding = rawParam(node, 'padding', 1);
      return `${inChannels}→${outChannels} · k=${kernelSize}, s=${stride}, p=${padding}`;
    },
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.Conv2d(${rawParam(node, 'in_channels', 3)}, ${rawParam(node, 'out_channels', 16)}, kernel_size=${rawParam(node, 'kernel_size', 3)}, stride=${rawParam(node, 'stride', 1)}, padding=${rawParam(node, 'padding', 1)}, dilation=${rawParam(node, 'dilation', 1)}, groups=${rawParam(node, 'groups', 1)}, bias=${pyValue(rawParam(node, 'bias', true))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  createPoolOperator('dl.maxpool2d', '最大池化', 'MaxPool2d'),
  createPoolOperator('dl.avgpool2d', '平均池化', 'AvgPool2d'),

  defineOperator({
    type: 'dl.batchnorm2d',
    label: '二维批归一化',
    category: '归一化与激活',
    description: 'BatchNorm2d，保持 Shape 不变',
    color: '#8b5cf6',
    defaultSize: { width: 240, height: 160 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'num_features', label: '通道数', kind: 'number', defaultValue: 16, min: 1, step: 1, integer: true },
      { key: 'eps', label: 'Epsilon', kind: 'number', defaultValue: 1e-5, min: 0, step: 1e-5 },
      { key: 'momentum', label: 'Momentum', kind: 'number', defaultValue: 0.1, min: 0, max: 1, step: 0.01 },
      { key: 'affine', label: '可学习仿射参数', kind: 'boolean', defaultValue: true },
    ],
    defaultParams: { num_features: 16, eps: 1e-5, momentum: 0.1, affine: true },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      requireRank(shape, 4, 'BatchNorm2d');
      const [batch, channels, height, width] = shape;
      const numFeatures = numberParam(params, 'num_features');
      if (channels !== numFeatures) {
        throw new OperatorInferenceError(
          `BatchNorm2d 期望输入通道 ${numFeatures}，实际收到 ${channels}`,
          'in',
        );
      }
      const affine = booleanParam(params, 'affine');
      return {
        ok: true,
        outputShape: [...shape],
        paramsCount: affine ? 2 * channels : 0,
        flops: 2 * batch * channels * height * width,
      };
    },
    formatSummary: (node) => {
      const channels = rawParam(node, 'num_features', 16);
      const affine = rawParam(node, 'affine', true);
      return `${channels} channels · affine=${String(affine)}`;
    },
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.BatchNorm2d(${rawParam(node, 'num_features', 16)}, eps=${rawParam(node, 'eps', 1e-5)}, momentum=${rawParam(node, 'momentum', 0.1)}, affine=${pyValue(rawParam(node, 'affine', true))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  defineOperator({
    type: 'dl.layernorm',
    label: '层归一化',
    category: '归一化与激活',
    description: 'LayerNorm，在最后一维进行归一化',
    color: '#8b5cf6',
    defaultSize: { width: 240, height: 160 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'normalized_shape', label: '归一化维度', kind: 'number', defaultValue: 768, min: 1, step: 1, integer: true },
      { key: 'eps', label: 'Epsilon', kind: 'number', defaultValue: 1e-5, min: 0, step: 1e-5 },
      { key: 'elementwise_affine', label: '可学习仿射参数', kind: 'boolean', defaultValue: true },
    ],
    defaultParams: { normalized_shape: 768, eps: 1e-5, elementwise_affine: true },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      const normalizedShape = numberParam(params, 'normalized_shape');
      const actualLastDimension = shape[shape.length - 1];
      if (actualLastDimension !== normalizedShape) {
        throw new OperatorInferenceError(
          `LayerNorm 期望最后一维为 ${normalizedShape}，实际收到 ${actualLastDimension}`,
          'in',
        );
      }
      const elementwiseAffine = booleanParam(params, 'elementwise_affine');
      return {
        ok: true,
        outputShape: [...shape],
        paramsCount: elementwiseAffine ? 2 * normalizedShape : 0,
        flops: 2 * product(shape),
      };
    },
    formatSummary: (node) => {
      const normalizedShape = rawParam(node, 'normalized_shape', 768);
      const eps = rawParam(node, 'eps', 1e-5);
      return `shape=${normalizedShape} · eps=${eps}`;
    },
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.LayerNorm(${rawParam(node, 'normalized_shape', 768)}, eps=${rawParam(node, 'eps', 1e-5)}, elementwise_affine=${pyValue(rawParam(node, 'elementwise_affine', true))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  defineOperator({
    type: 'dl.relu',
    label: 'ReLU',
    category: '归一化与激活',
    description: '逐元素 ReLU 激活',
    color: '#f97316',
    defaultSize: { width: 210, height: 130 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'inplace', label: '原地操作', kind: 'boolean', defaultValue: false },
    ],
    defaultParams: { inplace: false },
    infer: ({ inputShapes }) => {
      const shape = requireInputShape(inputShapes);
      return { ok: true, outputShape: [...shape], paramsCount: 0, flops: 0 };
    },
    formatSummary: (node) => `inplace=${String(rawParam(node, 'inplace', false))}`,
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.ReLU(inplace=${pyValue(rawParam(node, 'inplace', false))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  defineOperator({
    type: 'dl.gelu',
    label: 'GELU',
    category: '归一化与激活',
    description: '逐元素 GELU 激活',
    color: '#f97316',
    defaultSize: { width: 210, height: 130 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      {
        key: 'approximate',
        label: '近似方式',
        kind: 'select',
        defaultValue: 'none',
        options: ['none', 'tanh'],
      },
    ],
    defaultParams: { approximate: 'none' },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      const approximate = stringParam(params, 'approximate');
      // 估算口径：approximate='tanh' 含多项式与 tanh 运算计 10 FLOPs/元素，approximate='none'（erf）计 8 FLOPs/元素
      const flopsPerElement = approximate === 'tanh' ? 10 : 8;
      return {
        ok: true,
        outputShape: [...shape],
        paramsCount: 0,
        flops: flopsPerElement * product(shape),
      };
    },
    formatSummary: (node) => `approximate=${String(rawParam(node, 'approximate', 'none'))}`,
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.GELU(approximate=${pyValue(rawParam(node, 'approximate', 'none'))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  defineOperator({
    type: 'dl.add',
    label: '逐元素相加',
    category: '张量运算',
    description: '残差连接，两个输入 Shape 必须完全一致',
    color: '#14b8a6',
    defaultSize: { width: 220, height: 140 },
    inputs: [{ ...INPUT_A_PORT }, { ...INPUT_B_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [],
    defaultParams: {},
    infer: ({ inputShapes }) => {
      const left = requireInputShape(inputShapes, 'in_a');
      const right = requireInputShape(inputShapes, 'in_b');
      assertSameShape(left, right, 'Add');
      return {
        ok: true,
        outputShape: [...left],
        paramsCount: 0,
        flops: product(left),
      };
    },
    formatSummary: () => 'elementwise add',
    pytorch: {
      buildInitLine: () => '',
      buildForwardLine: ({ inputVariables, outputVariable }) => (
        `${outputVariable} = ${inputVariables[0] ?? 'x'} + ${inputVariables[1] ?? 'residual'}`
      ),
    },
  }),

  defineOperator({
    type: 'dl.concat',
    label: '张量拼接',
    category: '张量运算',
    description: '沿指定维度拼接两个张量',
    color: '#14b8a6',
    defaultSize: { width: 220, height: 140 },
    inputs: [{ ...INPUT_A_PORT }, { ...INPUT_B_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'dim', label: '拼接维度', kind: 'number', defaultValue: 1, step: 1, integer: true },
    ],
    defaultParams: { dim: 1 },
    infer: ({ inputShapes, params }) => {
      const left = requireInputShape(inputShapes, 'in_a');
      const right = requireInputShape(inputShapes, 'in_b');
      if (left.length !== right.length) {
        throw new OperatorInferenceError(
          `Concat 期望两个输入维度数一致，实际收到 ${left.length} 维与 ${right.length} 维`,
          'in_b',
        );
      }
      const dimension = resolveDimension(numberParam(params, 'dim'), left.length, 'Concat dim', 'in_a');
      for (let index = 0; index < left.length; index += 1) {
        if (index !== dimension && left[index] !== right[index]) {
          throw new OperatorInferenceError(
            `Concat 在非拼接维度 ${index} 上不一致：${left[index]} 与 ${right[index]}`,
            'in_b',
          );
        }
      }
      const outputShape = left.map((value, index) => (
        index === dimension ? value + right[index] : value
      ));
      return {
        ok: true,
        outputShape,
        paramsCount: 0,
        flops: 0,
        ...(dimension === 0 ? { hasBatchAxis: false } : {}),
      };
    },
    formatSummary: (node) => `dim=${String(rawParam(node, 'dim', 1))}`,
    pytorch: {
      buildInitLine: () => '',
      buildForwardLine: ({ node, inputVariables, outputVariable }) => (
        `${outputVariable} = torch.cat([${inputVariables[0] ?? 'x'}, ${inputVariables[1] ?? 'other'}], dim=${rawParam(node, 'dim', 1)})`
      ),
    },
  }),

  defineOperator({
    type: 'dl.flatten',
    label: '展平',
    category: '张量运算',
    description: '将指定维度范围展平为单一维度',
    color: '#eab308',
    defaultSize: { width: 220, height: 140 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'start_dim', label: '起始维度', kind: 'number', defaultValue: 1, step: 1, integer: true },
      { key: 'end_dim', label: '结束维度', kind: 'number', defaultValue: -1, step: 1, integer: true },
    ],
    defaultParams: { start_dim: 1, end_dim: -1 },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      const startDimension = resolveDimension(
        numberParam(params, 'start_dim'),
        shape.length,
        'Flatten start_dim',
      );
      const endDimension = resolveDimension(
        numberParam(params, 'end_dim'),
        shape.length,
        'Flatten end_dim',
      );
      if (startDimension > endDimension) {
        throw new OperatorInferenceError(
          `Flatten start_dim (${startDimension}) 不能大于 end_dim (${endDimension})`,
          'in',
        );
      }
      const flattenedSize = product(shape.slice(startDimension, endDimension + 1));
      const outputShape = [
        ...shape.slice(0, startDimension),
        flattenedSize,
        ...shape.slice(endDimension + 1),
      ];
      return {
        ok: true,
        outputShape,
        paramsCount: 0,
        flops: 0,
        ...(startDimension === 0 ? { hasBatchAxis: false } : {}),
      };
    },
    formatSummary: (node) => (
      `start=${String(rawParam(node, 'start_dim', 1))}, end=${String(rawParam(node, 'end_dim', -1))}`
    ),
    pytorch: {
      buildInitLine: () => '',
      buildForwardLine: ({ node, inputVariables, outputVariable }) => (
        `${outputVariable} = torch.flatten(${inputVariables[0] ?? 'x'}, start_dim=${rawParam(node, 'start_dim', 1)}, end_dim=${rawParam(node, 'end_dim', -1)})`
      ),
    },
  }),

  defineOperator({
    type: 'dl.linear',
    label: '全连接',
    category: '全连接与注意力',
    description: 'Linear，对最后一个维度进行线性变换',
    color: '#4f46e5',
    defaultSize: { width: 230, height: 150 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'in_features', label: '输入特征', kind: 'number', defaultValue: 128, min: 1, step: 1, integer: true },
      { key: 'out_features', label: '输出特征', kind: 'number', defaultValue: 10, min: 1, step: 1, integer: true },
      { key: 'bias', label: '偏置', kind: 'boolean', defaultValue: true },
    ],
    defaultParams: { in_features: 128, out_features: 10, bias: true },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      const inFeatures = numberParam(params, 'in_features');
      const outFeatures = numberParam(params, 'out_features');
      const bias = booleanParam(params, 'bias');
      const actualInFeatures = shape[shape.length - 1];
      if (actualInFeatures !== inFeatures) {
        throw new OperatorInferenceError(
          `Linear 期望输入特征 ${inFeatures}，实际收到 ${actualInFeatures}`,
          'in',
        );
      }
      const leadingDimensions = shape.slice(0, -1);
      const outputShape = [...leadingDimensions, outFeatures];
      const paramsCount = inFeatures * outFeatures + (bias ? outFeatures : 0);
      const macs = product(leadingDimensions) * inFeatures * outFeatures;
      return { ok: true, outputShape, paramsCount, flops: 2 * macs };
    },
    formatSummary: (node) => (
      `${String(rawParam(node, 'in_features', 128))}→${String(rawParam(node, 'out_features', 10))}`
    ),
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.Linear(${rawParam(node, 'in_features', 128)}, ${rawParam(node, 'out_features', 10)}, bias=${pyValue(rawParam(node, 'bias', true))})`,
      ),
      buildForwardLine: (context) => buildModuleForwardLine(context),
    },
  }),

  defineOperator({
    type: 'dl.multihead_attention',
    label: '多头自注意力',
    category: '全连接与注意力',
    description: 'MultiheadAttention，支持 [B, L, D] 与 [L, B, D]',
    color: '#ec4899',
    defaultSize: { width: 270, height: 180 },
    inputs: [{ ...INPUT_PORT }],
    outputs: [{ ...OUTPUT_PORT }],
    paramsSchema: [
      { key: 'embed_dim', label: '嵌入维度', kind: 'number', defaultValue: 256, min: 1, step: 1, integer: true },
      { key: 'num_heads', label: '注意力头数', kind: 'number', defaultValue: 8, min: 1, step: 1, integer: true },
      { key: 'dropout', label: 'Dropout', kind: 'number', defaultValue: 0.1, min: 0, max: 1, step: 0.01 },
      { key: 'bias', label: '偏置', kind: 'boolean', defaultValue: true },
      { key: 'batch_first', label: 'Batch 在首维', kind: 'boolean', defaultValue: true },
    ],
    defaultParams: {
      embed_dim: 256,
      num_heads: 8,
      dropout: 0.1,
      bias: true,
      batch_first: true,
    },
    infer: ({ inputShapes, params }) => {
      const shape = requireInputShape(inputShapes);
      requireRank(shape, 3, 'MultiheadAttention');
      const embedDim = numberParam(params, 'embed_dim');
      const numHeads = numberParam(params, 'num_heads');
      const bias = booleanParam(params, 'bias');
      const batchFirst = booleanParam(params, 'batch_first');
      const actualEmbedDim = shape[2];
      if (actualEmbedDim !== embedDim) {
        throw new OperatorInferenceError(
          `MultiheadAttention 期望嵌入维度 ${embedDim}，实际收到 ${actualEmbedDim}`,
          'in',
        );
      }
      if (embedDim % numHeads !== 0) {
        throw new OperatorInferenceError(
          `MultiheadAttention embed_dim (${embedDim}) 必须能被 num_heads (${numHeads}) 整除`,
          'in',
        );
      }
      const batch = batchFirst ? shape[0] : shape[1];
      const sequenceLength = batchFirst ? shape[1] : shape[0];
      const paramsCount = 4 * embedDim * embedDim + (bias ? 4 * embedDim : 0);
      const projectionMacs = 4 * batch * sequenceLength * embedDim * embedDim;
      const attentionMacs = 2 * batch * sequenceLength * sequenceLength * embedDim;
      return {
        ok: true,
        outputShape: [...shape],
        paramsCount,
        flops: 2 * (projectionMacs + attentionMacs),
      };
    },
    formatSummary: (node) => {
      const embedDim = rawParam(node, 'embed_dim', 256);
      const numHeads = rawParam(node, 'num_heads', 8);
      const dropout = rawParam(node, 'dropout', 0.1);
      return `D=${embedDim}, H=${numHeads}, dropout=${dropout}`;
    },
    pytorch: {
      buildInitLine: (node) => buildInitLine(
        node,
        `nn.MultiheadAttention(${rawParam(node, 'embed_dim', 256)}, ${rawParam(node, 'num_heads', 8)}, dropout=${rawParam(node, 'dropout', 0.1)}, bias=${pyValue(rawParam(node, 'bias', true))}, batch_first=${pyValue(rawParam(node, 'batch_first', true))})`,
      ),
      buildForwardLine: (context) => {
        const input = context.inputVariables[0] ?? 'x';
        return `${context.outputVariable}, _ = self.${moduleName(context.node)}(${input}, ${input}, ${input}, need_weights=False)`;
      },
    },
  }),
];

for (const definition of DEEP_LEARNING_OPERATORS) {
  operatorRegistry.register(definition);
}
