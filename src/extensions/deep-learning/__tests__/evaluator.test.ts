import { describe, expect, it, vi } from 'vitest';
import type { CoreEdge, CoreNode } from '../../../core/types/graph';
import {
  evaluateDeepLearningGraph,
  getDeepLearningEdgeEval,
  getDeepLearningNodeEval,
  getDeepLearningSummary,
} from '../engine';
import { operatorRegistry } from '../operators';

function makeDlNode(
  id: string,
  type: string,
  customProps: Record<string, unknown> = {},
): CoreNode {
  const definition = operatorRegistry.get(type);
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: {
      title: definition?.label ?? id,
      customProps: {
        ...(definition?.defaultParams ?? {}),
        ...customProps,
      },
      inputs: definition?.inputs.map((port) => ({ ...port })),
      outputs: definition?.outputs.map((port) => ({ ...port })),
    },
  };
}

function makeCoreNode(id: string, type: string): CoreNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: {
      title: id,
      customProps: {},
      inputs: [{ id: 'in', label: '输入' }],
      outputs: [{ id: 'out', label: '输出' }],
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  targetHandle = 'in',
  sourceHandle = 'out',
): CoreEdge {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    type: 'core.annotated',
  };
}

function evaluate(nodes: CoreNode[], edges: CoreEdge[]) {
  return evaluateDeepLearningGraph({
    nodes,
    edges,
    extensionData: {},
  });
}

describe('deep-learning DAG evaluator', () => {
  it('evaluates a standard CNN pipeline with exact intermediate shapes, edge labels, Params and FLOPs', () => {
    const nodes = [
      makeDlNode('input', 'dl.input', {
        mode: 'image',
        batch_size: 1,
        channels: 3,
        height: 32,
        width: 32,
      }),
      makeDlNode('conv1', 'dl.conv2d', {
        in_channels: 3,
        out_channels: 16,
        kernel_size: 3,
        stride: 1,
        padding: 1,
        bias: true,
      }),
      makeDlNode('bn1', 'dl.batchnorm2d', { num_features: 16, affine: true }),
      makeDlNode('relu1', 'dl.relu'),
      makeDlNode('pool1', 'dl.maxpool2d', { kernel_size: 2, stride: 2, padding: 0 }),
      makeDlNode('flatten', 'dl.flatten', { start_dim: 1, end_dim: -1 }),
      makeDlNode('fc', 'dl.linear', { in_features: 4096, out_features: 10, bias: true }),
    ];
    const edges = [
      makeEdge('e1', 'input', 'conv1'),
      makeEdge('e2', 'conv1', 'bn1'),
      makeEdge('e3', 'bn1', 'relu1'),
      makeEdge('e4', 'relu1', 'pool1'),
      makeEdge('e5', 'pool1', 'flatten'),
      makeEdge('e6', 'flatten', 'fc'),
    ];

    const result = evaluate(nodes, edges);
    const summary = getDeepLearningSummary(result);

    expect(result.errors).toEqual([]);
    expect(summary).toMatchObject({
      validNodes: 7,
      errorNodes: 0,
      pendingNodes: 0,
      hasCycle: false,
      cycleNodeIds: [],
      topoOrder: ['input', 'conv1', 'bn1', 'relu1', 'pool1', 'flatten', 'fc'],
    });

    expect(getDeepLearningNodeEval(result, 'input')?.outputShape).toEqual([1, 3, 32, 32]);
    expect(getDeepLearningNodeEval(result, 'conv1')).toMatchObject({
      status: 'ok',
      outputShape: [1, 16, 32, 32],
      formattedOutputShape: '[B, 16, 32, 32]',
      paramsCount: 448,
      flops: 884736,
    });
    expect(getDeepLearningNodeEval(result, 'bn1')).toMatchObject({
      status: 'ok',
      outputShape: [1, 16, 32, 32],
      paramsCount: 32,
      flops: 32768,
    });
    expect(getDeepLearningNodeEval(result, 'pool1')).toMatchObject({
      status: 'ok',
      outputShape: [1, 16, 16, 16],
      paramsCount: 0,
      flops: 32768,
    });
    expect(getDeepLearningNodeEval(result, 'flatten')?.outputShape).toEqual([1, 4096]);
    expect(getDeepLearningNodeEval(result, 'fc')).toMatchObject({
      status: 'ok',
      outputShape: [1, 10],
      formattedOutputShape: '[B, 10]',
      paramsCount: 40970,
      flops: 81920,
    });

    expect(getDeepLearningEdgeEval(result, 'e1')).toMatchObject({
      status: 'ok',
      shape: [1, 3, 32, 32],
      formattedShape: '[B, 3, 32, 32]',
    });
    expect(getDeepLearningEdgeEval(result, 'e5')).toMatchObject({
      status: 'ok',
      shape: [1, 16, 16, 16],
      formattedShape: '[B, 16, 16, 16]',
    });
    expect(getDeepLearningEdgeEval(result, 'e6')).toMatchObject({
      status: 'ok',
      shape: [1, 4096],
      formattedShape: '[B, 4096]',
    });

    const expectedTotalParams = 448 + 32 + 40970;
    const expectedTotalFlops = 884736 + 32768 + 32768 + 81920;
    expect(summary?.totalParams).toBe(expectedTotalParams);
    expect(summary?.totalFlops).toBe(expectedTotalFlops);
    expect(result.metrics).toMatchObject({
      totalParams: expectedTotalParams,
      totalFlops: expectedTotalFlops,
      validNodes: 7,
      errorNodes: 0,
      pendingNodes: 0,
    });
  });

  it('evaluates a ResNet residual Add block for both matching and conflicting branches', () => {
    const baseNodes = (conv2OutChannels: number) => [
      makeDlNode('input', 'dl.input', {
        mode: 'image',
        batch_size: 1,
        channels: 16,
        height: 16,
        width: 16,
      }),
      makeDlNode('conv1', 'dl.conv2d', {
        in_channels: 16,
        out_channels: 16,
        kernel_size: 3,
        stride: 1,
        padding: 1,
      }),
      makeDlNode('relu1', 'dl.relu'),
      makeDlNode('conv2', 'dl.conv2d', {
        in_channels: 16,
        out_channels: conv2OutChannels,
        kernel_size: 3,
        stride: 1,
        padding: 1,
      }),
      makeDlNode('add', 'dl.add'),
      makeDlNode('relu2', 'dl.relu'),
    ];
    const edges = [
      makeEdge('e1', 'input', 'conv1'),
      makeEdge('e2', 'conv1', 'relu1'),
      makeEdge('e3', 'relu1', 'conv2'),
      makeEdge('e4', 'conv2', 'add', 'in_a'),
      makeEdge('e_skip', 'input', 'add', 'in_b'),
      makeEdge('e5', 'add', 'relu2'),
    ];

    const matching = evaluate(baseNodes(16), edges);
    expect(matching.errors).toEqual([]);
    expect(getDeepLearningSummary(matching)).toMatchObject({
      validNodes: 6,
      errorNodes: 0,
      pendingNodes: 0,
    });
    expect(getDeepLearningNodeEval(matching, 'add')).toMatchObject({
      outputShape: [1, 16, 16, 16],
      flops: 4096,
    });
    expect(getDeepLearningNodeEval(matching, 'relu2')?.outputShape).toEqual([1, 16, 16, 16]);
    expect(getDeepLearningSummary(matching)?.totalFlops).toBe(2363392);

    const conflicting = evaluate(baseNodes(32), edges);
    expect(getDeepLearningSummary(conflicting)).toMatchObject({
      validNodes: 4,
      errorNodes: 1,
      pendingNodes: 1,
    });
    expect(getDeepLearningNodeEval(conflicting, 'add')).toMatchObject({
      status: 'error',
      errorPortId: 'in_b',
    });
    expect(getDeepLearningNodeEval(conflicting, 'relu2')?.status).toBe('pending');
    expect(getDeepLearningEdgeEval(conflicting, 'e5')?.status).toBe('error');
    expect(conflicting.errors).toEqual([
      expect.objectContaining({
        nodeId: 'add',
        details: { portId: 'in_b' },
      }),
    ]);
  });

  it('evaluates Concat for matching non-concat dimensions and rejects non-concat mismatches', () => {
    const buildConcatGraph = (heightB: number) => {
      const nodes = [
        makeDlNode('in_a', 'dl.input', { mode: 'image', batch_size: 2, channels: 8, height: 16, width: 16 }),
        makeDlNode('in_b', 'dl.input', { mode: 'image', batch_size: 2, channels: 12, height: heightB, width: 16 }),
        makeDlNode('concat', 'dl.concat', { dim: 1 }),
        makeDlNode('after', 'dl.relu'),
      ];
      const edges = [
        makeEdge('ea', 'in_a', 'concat', 'in_a'),
        makeEdge('eb', 'in_b', 'concat', 'in_b'),
        makeEdge('ec', 'concat', 'after'),
      ];
      return evaluate(nodes, edges);
    };

    const valid = buildConcatGraph(16);
    expect(valid.errors).toEqual([]);
    expect(getDeepLearningNodeEval(valid, 'concat')).toMatchObject({
      status: 'ok',
      outputShape: [2, 20, 16, 16],
      formattedOutputShape: '[B=2, 20, 16, 16]',
    });
    expect(getDeepLearningNodeEval(valid, 'after')?.outputShape).toEqual([2, 20, 16, 16]);

    const invalid = buildConcatGraph(14);
    expect(getDeepLearningNodeEval(invalid, 'concat')).toMatchObject({
      status: 'error',
      errorPortId: 'in_b',
    });
    expect(getDeepLearningNodeEval(invalid, 'after')?.status).toBe('pending');
    expect(getDeepLearningSummary(invalid)).toMatchObject({
      validNodes: 2,
      errorNodes: 1,
      pendingNodes: 1,
    });
  });

  it('evaluates a mini Transformer block end-to-end', () => {
    const nodes = [
      makeDlNode('input', 'dl.input', {
        mode: 'sequence',
        batch_size: 2,
        seq_len: 16,
        features: 64,
      }),
      makeDlNode('mha', 'dl.multihead_attention', {
        embed_dim: 64,
        num_heads: 4,
        bias: true,
        batch_first: true,
      }),
      makeDlNode('add', 'dl.add'),
      makeDlNode('norm', 'dl.layernorm', { normalized_shape: 64, elementwise_affine: true }),
      makeDlNode('fc1', 'dl.linear', { in_features: 64, out_features: 256, bias: true }),
      makeDlNode('gelu', 'dl.gelu', { approximate: 'none' }),
      makeDlNode('fc2', 'dl.linear', { in_features: 256, out_features: 64, bias: true }),
    ];
    const edges = [
      makeEdge('e1', 'input', 'mha'),
      makeEdge('e2', 'mha', 'add', 'in_a'),
      makeEdge('e_res', 'input', 'add', 'in_b'),
      makeEdge('e3', 'add', 'norm'),
      makeEdge('e4', 'norm', 'fc1'),
      makeEdge('e5', 'fc1', 'gelu'),
      makeEdge('e6', 'gelu', 'fc2'),
    ];

    const result = evaluate(nodes, edges);
    const summary = getDeepLearningSummary(result);

    expect(result.errors).toEqual([]);
    expect(summary).toMatchObject({
      validNodes: 7,
      errorNodes: 0,
      pendingNodes: 0,
      hasCycle: false,
    });
    expect(getDeepLearningNodeEval(result, 'mha')?.outputShape).toEqual([2, 16, 64]);
    expect(getDeepLearningNodeEval(result, 'add')?.flops).toBe(2048);
    expect(getDeepLearningNodeEval(result, 'fc1')?.outputShape).toEqual([2, 16, 256]);
    expect(getDeepLearningNodeEval(result, 'gelu')).toMatchObject({
      outputShape: [2, 16, 256],
      flops: 65536,
    });
    expect(getDeepLearningNodeEval(result, 'gelu')?.flops).toBeGreaterThan(0);
    expect(getDeepLearningNodeEval(result, 'fc2')?.outputShape).toEqual([2, 16, 64]);
    expect(getDeepLearningEdgeEval(result, 'e4')).toMatchObject({
      status: 'ok',
      formattedShape: '[B=2, 16, 64]',
    });
    expect(summary?.totalParams).toBeGreaterThan(0);
    expect(summary?.totalFlops).toBe(3348480);
  });

  it('reports channel mismatch errors and safely degrades all downstream nodes to pending', () => {
    const nodes = [
      makeDlNode('input', 'dl.input', { mode: 'image', batch_size: 1, channels: 3, height: 16, width: 16 }),
      makeDlNode('conv1', 'dl.conv2d', { in_channels: 3, out_channels: 16, kernel_size: 3, stride: 1, padding: 1 }),
      makeDlNode('conv2', 'dl.conv2d', { in_channels: 32, out_channels: 64, kernel_size: 3, stride: 1, padding: 1 }),
      makeDlNode('bn', 'dl.batchnorm2d', { num_features: 64 }),
      makeDlNode('relu', 'dl.relu'),
    ];
    const edges = [
      makeEdge('e1', 'input', 'conv1'),
      makeEdge('e2', 'conv1', 'conv2'),
      makeEdge('e3', 'conv2', 'bn'),
      makeEdge('e4', 'bn', 'relu'),
    ];

    const result = evaluate(nodes, edges);
    expect(getDeepLearningSummary(result)).toMatchObject({
      validNodes: 2,
      errorNodes: 1,
      pendingNodes: 2,
    });
    expect(getDeepLearningNodeEval(result, 'conv2')).toMatchObject({
      status: 'error',
      errorPortId: 'in',
    });
    expect(getDeepLearningNodeEval(result, 'conv2')?.errorMessage).toContain('32');
    expect(getDeepLearningNodeEval(result, 'conv2')?.errorMessage).toContain('16');
    expect(getDeepLearningNodeEval(result, 'bn')?.status).toBe('pending');
    expect(getDeepLearningNodeEval(result, 'relu')?.status).toBe('pending');
    expect(getDeepLearningEdgeEval(result, 'e3')?.status).toBe('error');
    expect(getDeepLearningEdgeEval(result, 'e4')?.status).toBe('pending');
  });

  it('detects single and disjoint cycles without crashing while evaluating acyclic branches', () => {
    const nodes = [
      makeDlNode('conv_a', 'dl.conv2d'),
      makeDlNode('relu_a', 'dl.relu'),
      makeDlNode('after_cycle', 'dl.relu'),
      makeDlNode('cycle_b1', 'dl.relu'),
      makeDlNode('cycle_b2', 'dl.relu'),
      makeDlNode('ok_in', 'dl.input', { mode: 'vector', batch_size: 4, features: 12 }),
      makeDlNode('ok_relu', 'dl.relu'),
    ];
    const edges = [
      makeEdge('c1', 'conv_a', 'relu_a'),
      makeEdge('c2', 'relu_a', 'conv_a'),
      makeEdge('c_out', 'relu_a', 'after_cycle'),
      makeEdge('d1', 'cycle_b1', 'cycle_b2'),
      makeEdge('d2', 'cycle_b2', 'cycle_b1'),
      makeEdge('ok_e', 'ok_in', 'ok_relu'),
    ];

    const result = evaluate(nodes, edges);
    const summary = getDeepLearningSummary(result);

    expect(summary?.hasCycle).toBe(true);
    expect(summary?.cycleNodeIds).toEqual(expect.arrayContaining(['conv_a', 'relu_a', 'cycle_b1', 'cycle_b2']));
    expect(getDeepLearningNodeEval(result, 'conv_a')?.status).toBe('error');
    expect(getDeepLearningNodeEval(result, 'relu_a')?.status).toBe('error');
    expect(getDeepLearningNodeEval(result, 'cycle_b1')?.status).toBe('error');
    expect(getDeepLearningNodeEval(result, 'cycle_b2')?.status).toBe('error');
    expect(getDeepLearningNodeEval(result, 'after_cycle')?.status).toBe('pending');
    expect(getDeepLearningNodeEval(result, 'ok_in')?.status).toBe('ok');
    expect(getDeepLearningNodeEval(result, 'ok_relu')?.outputShape).toEqual([4, 12]);
    expect(result.errors?.filter((error) => error.code === 'DL_CYCLE_DETECTED').length).toBe(4);
  });

  it('marks missing-input nodes as pending and rejects multiple edges on a single input port', () => {
    const missingNodes = [
      makeDlNode('input', 'dl.input', { mode: 'vector', batch_size: 1, features: 8 }),
      makeDlNode('conv_unwired', 'dl.conv2d'),
      makeDlNode('add_partial', 'dl.add'),
    ];
    const missingEdges = [
      makeEdge('e_partial', 'input', 'add_partial', 'in_a'),
    ];

    const missingResult = evaluate(missingNodes, missingEdges);
    expect(missingResult.errors).toEqual([]);
    expect(getDeepLearningNodeEval(missingResult, 'conv_unwired')?.status).toBe('pending');
    expect(getDeepLearningNodeEval(missingResult, 'add_partial')?.status).toBe('pending');
    expect(getDeepLearningSummary(missingResult)).toMatchObject({
      validNodes: 1,
      errorNodes: 0,
      pendingNodes: 2,
    });

    const multiNodes = [
      makeDlNode('in1', 'dl.input', { mode: 'image', batch_size: 1, channels: 3, height: 8, width: 8 }),
      makeDlNode('in2', 'dl.input', { mode: 'image', batch_size: 1, channels: 3, height: 8, width: 8 }),
      makeDlNode('relu', 'dl.relu'),
      makeDlNode('downstream', 'dl.gelu'),
    ];
    const multiEdges = [
      makeEdge('m1', 'in1', 'relu', 'in'),
      makeEdge('m2', 'in2', 'relu', 'in'),
      makeEdge('m3', 'relu', 'downstream', 'in'),
    ];

    const multiResult = evaluate(multiNodes, multiEdges);
    expect(getDeepLearningNodeEval(multiResult, 'relu')).toMatchObject({
      status: 'error',
      errorPortId: 'in',
    });
    expect(getDeepLearningNodeEval(multiResult, 'downstream')?.status).toBe('pending');
    expect(multiResult.errors).toEqual([
      expect.objectContaining({
        code: 'DL_MULTIPLE_INPUTS',
        nodeId: 'relu',
        details: { portId: 'in' },
      }),
    ]);
  });

  it('catches unexpected operator exceptions and degrades downstream nodes to pending', () => {
    const baseGet = operatorRegistry.get.bind(operatorRegistry);
    const throwingDefinition = {
      ...baseGet('dl.relu')!,
      infer: () => {
        throw new Error('unexpected operator crash');
      },
    };
    const spy = vi.spyOn(operatorRegistry, 'get').mockImplementation((type: string) => (
      type === 'dl.relu' ? throwingDefinition : baseGet(type)
    ));

    try {
      const nodes = [
        makeDlNode('input', 'dl.input', { mode: 'vector', batch_size: 2, features: 16 }),
        makeDlNode('boom', 'dl.relu'),
        makeDlNode('downstream', 'dl.gelu'),
      ];
      const edges = [
        makeEdge('e1', 'input', 'boom'),
        makeEdge('e2', 'boom', 'downstream'),
      ];

      const result = evaluate(nodes, edges);
      expect(getDeepLearningNodeEval(result, 'boom')).toMatchObject({
        status: 'error',
      });
      expect(getDeepLearningNodeEval(result, 'boom')?.errorMessage).toContain('unexpected operator crash');
      expect(getDeepLearningNodeEval(result, 'downstream')?.status).toBe('pending');
      expect(getDeepLearningEdgeEval(result, 'e2')?.status).toBe('error');
    } finally {
      spy.mockRestore();
    }
  });

  it('safely ignores non-deep-learning nodes and reports unknown dl.* operators', () => {
    const nodes = [
      makeCoreNode('core_in', 'core.input'),
      makeCoreNode('core_proc', 'core.process'),
      makeDlNode('dl_in', 'dl.input', { mode: 'vector', batch_size: 1, features: 4 }),
      makeDlNode('dl_unknown', 'dl.nonexistent'),
    ];
    const edges = [
      makeEdge('core_e1', 'core_in', 'core_proc'),
      makeEdge('core_cycle', 'core_proc', 'core_in'),
      makeEdge('mixed_e', 'core_proc', 'dl_in'),
    ];

    const result = evaluate(nodes, edges);
    const summary = getDeepLearningSummary(result);

    expect(getDeepLearningNodeEval(result, 'core_in')).toBeUndefined();
    expect(getDeepLearningNodeEval(result, 'core_proc')).toBeUndefined();
    expect(getDeepLearningEdgeEval(result, 'core_e1')).toBeUndefined();
    expect(getDeepLearningEdgeEval(result, 'mixed_e')).toBeUndefined();

    expect(getDeepLearningNodeEval(result, 'dl_in')?.status).toBe('ok');
    expect(getDeepLearningNodeEval(result, 'dl_unknown')?.status).toBe('error');
    expect(summary).toMatchObject({
      validNodes: 1,
      errorNodes: 1,
      pendingNodes: 0,
      hasCycle: false,
    });
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: 'DL_UNKNOWN_OPERATOR',
        nodeId: 'dl_unknown',
      }),
    ]);
  });

  it('propagates hasBatchAxis=false from Flatten(start_dim=0) and Concat(dim=0) without B= prefix', () => {
    const flattenNodes = [
      makeDlNode('input', 'dl.input', { mode: 'vector', batch_size: 2, features: 64 }),
      makeDlNode('flatten', 'dl.flatten', { start_dim: 0, end_dim: -1 }),
      makeDlNode('relu', 'dl.relu'),
    ];
    const flattenEdges = [
      makeEdge('e_in', 'input', 'flatten'),
      makeEdge('e_flat', 'flatten', 'relu'),
    ];

    const flattenResult = evaluate(flattenNodes, flattenEdges);
    expect(flattenResult.errors).toEqual([]);
    expect(getDeepLearningNodeEval(flattenResult, 'input')).toMatchObject({
      outputShape: [2, 64],
      hasBatchAxis: true,
      formattedOutputShape: '[B=2, 64]',
    });
    expect(getDeepLearningNodeEval(flattenResult, 'flatten')).toMatchObject({
      outputShape: [128],
      hasBatchAxis: false,
      formattedOutputShape: '[128]',
    });
    expect(getDeepLearningNodeEval(flattenResult, 'relu')).toMatchObject({
      outputShape: [128],
      hasBatchAxis: false,
      formattedOutputShape: '[128]',
    });
    expect(getDeepLearningEdgeEval(flattenResult, 'e_in')).toMatchObject({
      status: 'ok',
      hasBatchAxis: true,
      formattedShape: '[B=2, 64]',
    });
    expect(getDeepLearningEdgeEval(flattenResult, 'e_flat')).toMatchObject({
      status: 'ok',
      hasBatchAxis: false,
      formattedShape: '[128]',
    });

    const concatNodes = [
      makeDlNode('in_a', 'dl.input', { mode: 'sequence', batch_size: 2, seq_len: 4, features: 4 }),
      makeDlNode('in_b', 'dl.input', { mode: 'sequence', batch_size: 4, seq_len: 4, features: 4 }),
      makeDlNode('concat', 'dl.concat', { dim: 0 }),
      makeDlNode('after', 'dl.relu'),
    ];
    const concatEdges = [
      makeEdge('ea', 'in_a', 'concat', 'in_a'),
      makeEdge('eb', 'in_b', 'concat', 'in_b'),
      makeEdge('ec', 'concat', 'after'),
    ];

    const concatResult = evaluate(concatNodes, concatEdges);
    expect(concatResult.errors).toEqual([]);
    expect(getDeepLearningNodeEval(concatResult, 'concat')).toMatchObject({
      outputShape: [6, 4, 4],
      hasBatchAxis: false,
      formattedOutputShape: '[6, 4, 4]',
    });
    expect(getDeepLearningNodeEval(concatResult, 'after')).toMatchObject({
      outputShape: [6, 4, 4],
      hasBatchAxis: false,
      formattedOutputShape: '[6, 4, 4]',
    });
    expect(getDeepLearningEdgeEval(concatResult, 'ec')).toMatchObject({
      status: 'ok',
      hasBatchAxis: false,
      formattedShape: '[6, 4, 4]',
    });
  });
});
