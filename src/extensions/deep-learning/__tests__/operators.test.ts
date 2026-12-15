import { describe, expect, it } from 'vitest';
import type { CoreNode } from '../../../core/types/graph';
import {
  DEEP_LEARNING_OPERATORS,
  formatFlops,
  formatParamCount,
  formatTensorShape,
  operatorRegistry,
  toCoreNodeTypeDefinition,
} from '../operators';

function makeNode(
  type: string,
  customProps: Record<string, unknown> = {},
  id = 'node_test',
): CoreNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: {
      title: type,
      customProps,
    },
  };
}

function getOperator(type: string) {
  const definition = operatorRegistry.get(type);
  expect(definition).toBeDefined();
  if (!definition) {
    throw new Error(`Operator ${type} is not registered`);
  }
  return definition;
}

describe('Deep Learning OperatorRegistry & Helpers', () => {
  const expectedTypes = [
    'dl.input',
    'dl.conv2d',
    'dl.maxpool2d',
    'dl.avgpool2d',
    'dl.batchnorm2d',
    'dl.layernorm',
    'dl.relu',
    'dl.gelu',
    'dl.add',
    'dl.concat',
    'dl.flatten',
    'dl.linear',
    'dl.multihead_attention',
  ];

  it('registers all 13 deep learning operators with complete metadata', () => {
    expect(DEEP_LEARNING_OPERATORS).toHaveLength(13);
    expect(operatorRegistry.list()).toHaveLength(13);

    for (const type of expectedTypes) {
      expect(operatorRegistry.has(type)).toBe(true);
      const definition = getOperator(type);
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.defaultSize.width).toBeGreaterThan(0);
      expect(definition.defaultSize.height).toBeGreaterThan(0);
      expect(definition.outputs.length).toBe(1);
      expect(typeof definition.infer).toBe('function');
      expect(typeof definition.formatSummary).toBe('function');
      expect(typeof definition.pytorch.buildInitLine).toBe('function');
      expect(typeof definition.pytorch.buildForwardLine).toBe('function');

      const coreType = toCoreNodeTypeDefinition(definition);
      expect(coreType.type).toBe(type);
      expect(coreType.group).toBe(definition.category);
      expect(coreType.defaultData?.customProps).toEqual(definition.defaultParams);
      expect(coreType.inputs).toEqual(definition.inputs);
      expect(coreType.outputs).toEqual(definition.outputs);
    }
  });

  it('supports both infer(node, inputShapes) and infer({ node, inputShapes, params }) call forms', () => {
    const relu = getOperator('dl.relu');
    const node = makeNode('dl.relu', { inplace: true });

    const directResult = relu.infer(node, { in: [1, 64, 56, 56] });
    const contextResult = relu.infer({
      node,
      inputShapes: { in: [1, 64, 56, 56] },
      params: { inplace: true },
    });

    expect(directResult).toEqual({
      ok: true,
      outputShape: [1, 64, 56, 56],
      paramsCount: 0,
      flops: 0,
    });
    expect(contextResult).toEqual(directResult);
  });

  it('formats tensor shapes, parameter counts, and FLOPs concisely', () => {
    expect(formatTensorShape([])).toBe('[]');
    expect(formatTensorShape([128])).toBe('[128]');
    expect(formatTensorShape([128], true)).toBe('[128]');
    expect(formatTensorShape([6, 4, 4], false)).toBe('[6, 4, 4]');
    expect(formatTensorShape([1, 64, 56, 56])).toBe('[B, 64, 56, 56]');
    expect(formatTensorShape([4, 3, 224, 224])).toBe('[B=4, 3, 224, 224]');

    expect(formatParamCount(512)).toBe('512');
    expect(formatParamCount(1_500)).toBe('1.5K');
    expect(formatParamCount(25_600_000)).toBe('25.6M');
    expect(formatFlops(1_800_000_000)).toBe('1.8G');
    expect(formatFlops(2_000_000_000_000)).toBe('2T');
  });
});

describe('Deep Learning Operators — Normal Inference', () => {
  it('infers dl.input in image, sequence, and vector modes', () => {
    const op = getOperator('dl.input');

    const imageNode = makeNode('dl.input', {
      mode: 'image',
      batch_size: 1,
      channels: 3,
      height: 224,
      width: 224,
    });
    const imageRes = op.infer(imageNode, {});
    expect(imageRes).toEqual({
      ok: true,
      outputShape: [1, 3, 224, 224],
      paramsCount: 0,
      flops: 0,
    });
    expect(op.formatSummary(imageNode, imageRes)).toBe('image · [B, 3, 224, 224]');

    const seqNode = makeNode('dl.input', {
      mode: 'sequence',
      batch_size: 2,
      seq_len: 128,
      features: 768,
    });
    expect(op.infer(seqNode, {})).toEqual({
      ok: true,
      outputShape: [2, 128, 768],
      paramsCount: 0,
      flops: 0,
    });

    const vecNode = makeNode('dl.input', {
      mode: 'vector',
      batch_size: 4,
      features: 512,
    });
    expect(op.infer(vecNode, {})).toEqual({
      ok: true,
      outputShape: [4, 512],
      paramsCount: 0,
      flops: 0,
    });
  });

  it('infers dl.conv2d shape, params, and FLOPs with stride, padding, dilation, groups, and bias', () => {
    const op = getOperator('dl.conv2d');

    const standardNode = makeNode('dl.conv2d', {
      in_channels: 3,
      out_channels: 64,
      kernel_size: 7,
      stride: 2,
      padding: 3,
      dilation: 1,
      groups: 1,
      bias: true,
    });
    // (224 + 6 - 6 - 1)/2 + 1 = 112
    const standardParams = 64 * 3 * 7 * 7 + 64;
    const standardMacs = 1 * 112 * 112 * 64 * 3 * 7 * 7;
    expect(op.infer(standardNode, { in: [1, 3, 224, 224] })).toEqual({
      ok: true,
      outputShape: [1, 64, 112, 112],
      paramsCount: standardParams,
      flops: 2 * standardMacs,
    });

    const groupedNode = makeNode('dl.conv2d', {
      in_channels: 8,
      out_channels: 16,
      kernel_size: 3,
      stride: 1,
      padding: 2,
      dilation: 2,
      groups: 4,
      bias: false,
    });
    // (10 + 4 - 2*(3-1) - 1)/1 + 1 = 10
    const groupedParams = 16 * (8 / 4) * 3 * 3;
    const groupedMacs = 2 * 10 * 10 * 16 * (8 / 4) * 3 * 3;
    expect(op.infer(groupedNode, { in: [2, 8, 10, 10] })).toEqual({
      ok: true,
      outputShape: [2, 16, 10, 10],
      paramsCount: groupedParams,
      flops: 2 * groupedMacs,
    });
    expect(op.formatSummary(groupedNode)).toBe('8→16 · k=3, s=1, p=2');
  });

  it('infers dl.maxpool2d and dl.avgpool2d', () => {
    const maxPool = getOperator('dl.maxpool2d');
    const maxNode = makeNode('dl.maxpool2d', { kernel_size: 2, stride: 2, padding: 0 });
    expect(maxPool.infer(maxNode, { in: [1, 64, 56, 56] })).toEqual({
      ok: true,
      outputShape: [1, 64, 28, 28],
      paramsCount: 0,
      flops: 2 * 1 * 64 * 28 * 28 * 2 * 2,
    });

    const avgPool = getOperator('dl.avgpool2d');
    const avgNode = makeNode('dl.avgpool2d', { kernel_size: 3, stride: 2, padding: 1 });
    // (32 + 2 - 3)/2 + 1 = 16
    expect(avgPool.infer(avgNode, { in: [2, 32, 32, 32] })).toEqual({
      ok: true,
      outputShape: [2, 32, 16, 16],
      paramsCount: 0,
      flops: 2 * 2 * 32 * 16 * 16 * 3 * 3,
    });
  });

  it('infers dl.batchnorm2d and dl.layernorm with and without affine parameters', () => {
    const bn = getOperator('dl.batchnorm2d');
    const bnAffine = makeNode('dl.batchnorm2d', { num_features: 64, affine: true });
    expect(bn.infer(bnAffine, { in: [2, 64, 14, 14] })).toEqual({
      ok: true,
      outputShape: [2, 64, 14, 14],
      paramsCount: 128,
      flops: 2 * 2 * 64 * 14 * 14,
    });
    const bnNoAffine = makeNode('dl.batchnorm2d', { num_features: 64, affine: false });
    expect(bn.infer(bnNoAffine, { in: [2, 64, 14, 14] })).toEqual({
      ok: true,
      outputShape: [2, 64, 14, 14],
      paramsCount: 0,
      flops: 2 * 2 * 64 * 14 * 14,
    });

    const ln = getOperator('dl.layernorm');
    const lnAffine = makeNode('dl.layernorm', { normalized_shape: 256, elementwise_affine: true });
    expect(ln.infer(lnAffine, { in: [2, 16, 256] })).toEqual({
      ok: true,
      outputShape: [2, 16, 256],
      paramsCount: 512,
      flops: 2 * 2 * 16 * 256,
    });
    const lnNoAffine = makeNode('dl.layernorm', { normalized_shape: 256, elementwise_affine: false });
    expect(ln.infer(lnNoAffine, { in: [2, 16, 256] })).toEqual({
      ok: true,
      outputShape: [2, 16, 256],
      paramsCount: 0,
      flops: 2 * 2 * 16 * 256,
    });
  });

  it('infers dl.relu and dl.gelu preserving arbitrary shapes', () => {
    const relu = getOperator('dl.relu');
    expect(relu.infer(makeNode('dl.relu'), { in: [2, 128, 7, 7] })).toEqual({
      ok: true,
      outputShape: [2, 128, 7, 7],
      paramsCount: 0,
      flops: 0,
    });

    const gelu = getOperator('dl.gelu');
    const geluNoneNode = makeNode('dl.gelu', { approximate: 'none' });
    expect(gelu.infer(geluNoneNode, { in: [2, 32, 768] })).toEqual({
      ok: true,
      outputShape: [2, 32, 768],
      paramsCount: 0,
      flops: 8 * 2 * 32 * 768,
    });
    const geluTanhNode = makeNode('dl.gelu', { approximate: 'tanh' });
    expect(gelu.infer(geluTanhNode, { in: [2, 32, 768] })).toEqual({
      ok: true,
      outputShape: [2, 32, 768],
      paramsCount: 0,
      flops: 10 * 2 * 32 * 768,
    });
    expect(gelu.formatSummary(geluTanhNode)).toBe('approximate=tanh');
  });

  it('infers dl.add, dl.concat (positive/negative/zero dim), and dl.flatten', () => {
    const add = getOperator('dl.add');
    expect(add.infer(makeNode('dl.add'), { in_a: [1, 16, 16, 16], in_b: [1, 16, 16, 16] })).toEqual({
      ok: true,
      outputShape: [1, 16, 16, 16],
      paramsCount: 0,
      flops: 4096,
    });
    expect(add.infer(makeNode('dl.add'), { in_a: [2, 64, 28, 28], in_b: [2, 64, 28, 28] })).toEqual({
      ok: true,
      outputShape: [2, 64, 28, 28],
      paramsCount: 0,
      flops: 2 * 64 * 28 * 28,
    });

    const concat = getOperator('dl.concat');
    expect(
      concat.infer(makeNode('dl.concat', { dim: 1 }), {
        in_a: [2, 32, 14, 14],
        in_b: [2, 64, 14, 14],
      }),
    ).toEqual({
      ok: true,
      outputShape: [2, 96, 14, 14],
      paramsCount: 0,
      flops: 0,
    });
    expect(
      concat.infer(makeNode('dl.concat', { dim: -1 }), {
        in_a: [2, 16, 64],
        in_b: [2, 16, 128],
      }),
    ).toEqual({
      ok: true,
      outputShape: [2, 16, 192],
      paramsCount: 0,
      flops: 0,
    });
    const concatBatchRes = concat.infer(makeNode('dl.concat', { dim: 0 }), {
      in_a: [2, 4, 4],
      in_b: [4, 4, 4],
    });
    expect(concatBatchRes).toEqual({
      ok: true,
      outputShape: [6, 4, 4],
      paramsCount: 0,
      flops: 0,
      hasBatchAxis: false,
    });
    if (concatBatchRes.ok) {
      expect(formatTensorShape(concatBatchRes.outputShape, concatBatchRes.hasBatchAxis)).toBe('[6, 4, 4]');
    }

    const flatten = getOperator('dl.flatten');
    expect(flatten.infer(makeNode('dl.flatten', { start_dim: 1, end_dim: -1 }), { in: [2, 64, 7, 7] })).toEqual({
      ok: true,
      outputShape: [2, 3136],
      paramsCount: 0,
      flops: 0,
    });
    expect(flatten.infer(makeNode('dl.flatten', { start_dim: 1, end_dim: 2 }), { in: [2, 4, 5, 6] })).toEqual({
      ok: true,
      outputShape: [2, 20, 6],
      paramsCount: 0,
      flops: 0,
    });
    const flattenAllRes = flatten.infer(makeNode('dl.flatten', { start_dim: 0, end_dim: -1 }), {
      in: [2, 64],
    });
    expect(flattenAllRes).toEqual({
      ok: true,
      outputShape: [128],
      paramsCount: 0,
      flops: 0,
      hasBatchAxis: false,
    });
    if (flattenAllRes.ok) {
      expect(formatTensorShape(flattenAllRes.outputShape, flattenAllRes.hasBatchAxis)).toBe('[128]');
    }
    const flattenMultiDimZeroRes = flatten.infer(
      makeNode('dl.flatten', { start_dim: -3, end_dim: 1 }),
      { in: [2, 3, 4] },
    );
    expect(flattenMultiDimZeroRes).toEqual({
      ok: true,
      outputShape: [6, 4],
      paramsCount: 0,
      flops: 0,
      hasBatchAxis: false,
    });
    if (flattenMultiDimZeroRes.ok) {
      expect(
        formatTensorShape(flattenMultiDimZeroRes.outputShape, flattenMultiDimZeroRes.hasBatchAxis),
      ).toBe('[6, 4]');
    }
  });

  it('infers dl.linear for 2D and 3D inputs', () => {
    const linear = getOperator('dl.linear');

    const headNode = makeNode('dl.linear', { in_features: 512, out_features: 10, bias: true });
    expect(linear.infer(headNode, { in: [4, 512] })).toEqual({
      ok: true,
      outputShape: [4, 10],
      paramsCount: 512 * 10 + 10,
      flops: 2 * 4 * 512 * 10,
    });

    const seqNode = makeNode('dl.linear', { in_features: 256, out_features: 1024, bias: false });
    expect(linear.infer(seqNode, { in: [2, 16, 256] })).toEqual({
      ok: true,
      outputShape: [2, 16, 1024],
      paramsCount: 256 * 1024,
      flops: 2 * 2 * 16 * 256 * 1024,
    });
  });

  it('infers dl.multihead_attention for batch_first=true and batch_first=false', () => {
    const mha = getOperator('dl.multihead_attention');

    const batchFirstNode = makeNode('dl.multihead_attention', {
      embed_dim: 256,
      num_heads: 8,
      dropout: 0.1,
      bias: true,
      batch_first: true,
    });
    const expectedParams = 4 * 256 * 256 + 4 * 256;
    const expectedFlops = 2 * (4 * 2 * 16 * 256 * 256 + 2 * 2 * 16 * 16 * 256);
    expect(mha.infer(batchFirstNode, { in: [2, 16, 256] })).toEqual({
      ok: true,
      outputShape: [2, 16, 256],
      paramsCount: expectedParams,
      flops: expectedFlops,
    });

    const seqFirstNode = makeNode('dl.multihead_attention', {
      embed_dim: 128,
      num_heads: 4,
      bias: false,
      batch_first: false,
    });
    const seqFirstFlops = 2 * (4 * 3 * 10 * 128 * 128 + 2 * 3 * 10 * 10 * 128);
    expect(mha.infer(seqFirstNode, { in: [10, 3, 128] })).toEqual({
      ok: true,
      outputShape: [10, 3, 128],
      paramsCount: 4 * 128 * 128,
      flops: seqFirstFlops,
    });
  });
});

describe('Deep Learning Operators — Error & Boundary Handling', () => {
  it('returns structured errors on invalid parameter values or invalid tensor shapes', () => {
    const inputOp = getOperator('dl.input');
    expect(inputOp.infer(makeNode('dl.input', { mode: 'audio' }), {})).toEqual({
      ok: false,
      error: expect.stringContaining('image / sequence / vector'),
      portId: undefined,
    });
    expect(inputOp.infer(makeNode('dl.input', { batch_size: 0 }), {})).toEqual({
      ok: false,
      error: expect.stringContaining('不能小于 1'),
      portId: undefined,
    });
    expect(inputOp.infer(makeNode('dl.input', { channels: 2.5 }), {})).toEqual({
      ok: false,
      error: expect.stringContaining('必须是整数'),
      portId: undefined,
    });

    const relu = getOperator('dl.relu');
    expect(relu.infer(makeNode('dl.relu'), {})).toEqual({
      ok: false,
      error: expect.stringContaining('缺少输入端口 in'),
      portId: 'in',
    });
    expect(relu.infer(makeNode('dl.relu'), { in: [1, 0, 16, 16] })).toEqual({
      ok: false,
      error: expect.stringContaining('正整数'),
      portId: 'in',
    });
  });

  it('rejects Conv2d channel mismatch, non-4D input, invalid groups, and non-positive spatial size', () => {
    const conv = getOperator('dl.conv2d');

    expect(
      conv.infer(makeNode('dl.conv2d', { in_channels: 64, out_channels: 128 }), {
        in: [1, 32, 56, 56],
      }),
    ).toEqual({
      ok: false,
      error: 'Conv2d 期望输入通道 64，实际收到 32',
      portId: 'in',
    });

    expect(conv.infer(makeNode('dl.conv2d'), { in: [1, 3, 224] })).toEqual({
      ok: false,
      error: 'Conv2d 期望 4 维输入，实际收到 3 维',
      portId: 'in',
    });

    expect(
      conv.infer(makeNode('dl.conv2d', { in_channels: 6, out_channels: 16, groups: 4 }), {
        in: [1, 6, 32, 32],
      }),
    ).toEqual({
      ok: false,
      error: expect.stringContaining('groups'),
      portId: 'in',
    });

    expect(
      conv.infer(
        makeNode('dl.conv2d', { in_channels: 3, out_channels: 16, kernel_size: 7, padding: 0 }),
        { in: [1, 3, 4, 4] },
      ),
    ).toEqual({
      ok: false,
      error: expect.stringContaining('输出空间尺寸必须为正数'),
      portId: 'out',
    });
  });

  it('rejects Pool2d, BatchNorm2d, and LayerNorm shape or rank conflicts', () => {
    const pool = getOperator('dl.maxpool2d');
    expect(pool.infer(makeNode('dl.maxpool2d', { kernel_size: 4, stride: 2, padding: 0 }), { in: [1, 16, 2, 2] })).toEqual({
      ok: false,
      error: expect.stringContaining('输出空间尺寸必须为正数'),
      portId: 'out',
    });

    const bn = getOperator('dl.batchnorm2d');
    expect(bn.infer(makeNode('dl.batchnorm2d', { num_features: 64 }), { in: [1, 32, 28, 28] })).toEqual({
      ok: false,
      error: 'BatchNorm2d 期望输入通道 64，实际收到 32',
      portId: 'in',
    });
    expect(bn.infer(makeNode('dl.batchnorm2d', { num_features: 64 }), { in: [1, 64] })).toEqual({
      ok: false,
      error: 'BatchNorm2d 期望 4 维输入，实际收到 2 维',
      portId: 'in',
    });

    const ln = getOperator('dl.layernorm');
    expect(ln.infer(makeNode('dl.layernorm', { normalized_shape: 768 }), { in: [2, 16, 512] })).toEqual({
      ok: false,
      error: 'LayerNorm 期望最后一维为 768，实际收到 512',
      portId: 'in',
    });
  });

  it('rejects Add, Concat, and Flatten dimension mismatches', () => {
    const add = getOperator('dl.add');
    expect(add.infer(makeNode('dl.add'), { in_a: [1, 64, 28, 28], in_b: [1, 32, 28, 28] })).toEqual({
      ok: false,
      error: expect.stringContaining('[B, 64, 28, 28] 与 [B, 32, 28, 28]'),
      portId: 'in_b',
    });

    const concat = getOperator('dl.concat');
    expect(
      concat.infer(makeNode('dl.concat', { dim: 1 }), {
        in_a: [1, 32, 28, 28],
        in_b: [1, 32, 28],
      }),
    ).toEqual({
      ok: false,
      error: expect.stringContaining('4 维与 3 维'),
      portId: 'in_b',
    });
    expect(
      concat.infer(makeNode('dl.concat', { dim: 1 }), {
        in_a: [1, 32, 28, 28],
        in_b: [1, 64, 14, 28],
      }),
    ).toEqual({
      ok: false,
      error: expect.stringContaining('非拼接维度 2 上不一致：28 与 14'),
      portId: 'in_b',
    });
    expect(
      concat.infer(makeNode('dl.concat', { dim: 5 }), {
        in_a: [1, 32, 28, 28],
        in_b: [1, 64, 28, 28],
      }),
    ).toEqual({
      ok: false,
      error: expect.stringContaining('超出张量维度范围'),
      portId: 'in_a',
    });

    const flatten = getOperator('dl.flatten');
    expect(flatten.infer(makeNode('dl.flatten', { start_dim: 2, end_dim: 1 }), { in: [1, 64, 7, 7] })).toEqual({
      ok: false,
      error: expect.stringContaining('start_dim (2) 不能大于 end_dim (1)'),
      portId: 'in',
    });
    expect(flatten.infer(makeNode('dl.flatten', { start_dim: 0, end_dim: 5 }), { in: [1, 64, 7, 7] })).toEqual({
      ok: false,
      error: expect.stringContaining('超出张量维度范围'),
      portId: 'in',
    });
  });

  it('rejects Linear feature mismatch and MultiheadAttention rank/embed/head divisibility errors', () => {
    const linear = getOperator('dl.linear');
    expect(linear.infer(makeNode('dl.linear', { in_features: 512, out_features: 10 }), { in: [4, 256] })).toEqual({
      ok: false,
      error: 'Linear 期望输入特征 512，实际收到 256',
      portId: 'in',
    });

    const mha = getOperator('dl.multihead_attention');
    expect(mha.infer(makeNode('dl.multihead_attention'), { in: [1, 3, 32, 32] })).toEqual({
      ok: false,
      error: 'MultiheadAttention 期望 3 维输入，实际收到 4 维',
      portId: 'in',
    });
    expect(
      mha.infer(makeNode('dl.multihead_attention', { embed_dim: 256, num_heads: 8 }), {
        in: [2, 16, 128],
      }),
    ).toEqual({
      ok: false,
      error: 'MultiheadAttention 期望嵌入维度 256，实际收到 128',
      portId: 'in',
    });
    expect(
      mha.infer(makeNode('dl.multihead_attention', { embed_dim: 250, num_heads: 8 }), {
        in: [2, 16, 250],
      }),
    ).toEqual({
      ok: false,
      error: 'MultiheadAttention embed_dim (250) 必须能被 num_heads (8) 整除',
      portId: 'in',
    });
  });
});
