import { describe, expect, it } from 'vitest';
import type { ItemNotes } from '../../../core/types/annotations';
import type { CoreEdge, CoreNode } from '../../../core/types/graph';
import { generatePyTorchCode } from '../codegen';
import { evaluateDeepLearningGraph } from '../engine';

function makeNode(
  id: string,
  type: string,
  customProps: Record<string, unknown> = {},
  title = type,
): CoreNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: {
      title,
      customProps,
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  targetHandle?: string,
  sourceHandle = 'out',
): CoreEdge {
  return {
    id,
    source,
    target,
    sourceHandle,
    ...(targetHandle ? { targetHandle } : {}),
  };
}

function assertBalancedPyTorchModule(code: string, className: string): void {
  expect(code).toContain('import torch\nimport torch.nn as nn');
  expect(code).toContain(`class ${className}(nn.Module):`);
  expect(code).toContain('    def __init__(self) -> None:\n        super().__init__()');
  expect(code).toContain('    def forward(self,');
  expect(code).toContain('if __name__ == "__main__":');
}

describe('PyTorch Code Generator (codegen)', () => {
  it('generates runnable PyTorch code for a standard CNN pipeline', () => {
    const nodes: CoreNode[] = [
      makeNode('input', 'dl.input', {
        mode: 'image',
        batch_size: 1,
        channels: 3,
        height: 32,
        width: 32,
      }),
      makeNode('conv1', 'dl.conv2d', {
        in_channels: 3,
        out_channels: 16,
        kernel_size: 3,
        stride: 1,
        padding: 1,
      }),
      makeNode('bn1', 'dl.batchnorm2d', { num_features: 16 }),
      makeNode('relu1', 'dl.relu', { inplace: false }),
      makeNode('pool1', 'dl.maxpool2d', { kernel_size: 2, stride: 2, padding: 0 }),
      makeNode('flat1', 'dl.flatten', { start_dim: 1, end_dim: -1 }),
      makeNode('fc1', 'dl.linear', { in_features: 16 * 16 * 16, out_features: 10 }),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e1', 'input', 'conv1', 'in'),
      makeEdge('e2', 'conv1', 'bn1', 'in'),
      makeEdge('e3', 'bn1', 'relu1', 'in'),
      makeEdge('e4', 'relu1', 'pool1', 'in'),
      makeEdge('e5', 'pool1', 'flat1', 'in'),
      makeEdge('e6', 'flat1', 'fc1', 'in'),
    ];

    const result = generatePyTorchCode({ nodes, edges, itemNotes: {} });

    expect(result.ok).toBe(true);
    expect(result.className).toBe('CustomModel');
    expect(result.errors).toEqual([]);
    expect(result.inputShapes).toEqual({ x: [1, 3, 32, 32] });
    expect(result.outputCount).toBe(1);

    expect(result.code).toContain('class CustomModel(nn.Module):');
    expect(result.code).toContain('self.layer_conv1 = nn.Conv2d(3, 16, kernel_size=3, stride=1, padding=1');
    expect(result.code).toContain('self.layer_bn1 = nn.BatchNorm2d(16,');
    expect(result.code).toContain('self.layer_relu1 = nn.ReLU(inplace=False)');
    expect(result.code).toContain('self.layer_pool1 = nn.MaxPool2d(kernel_size=2, stride=2, padding=0)');
    expect(result.code).toContain('torch.flatten(');
    expect(result.code).toContain('self.layer_fc1 = nn.Linear(4096, 10, bias=True)');
    expect(result.code).toContain('if __name__ == "__main__":');
    expect(result.code).toContain('model.eval()');
    expect(result.code).toContain('sample_x = torch.randn(1, 3, 32, 32)');
    expect(result.code).toContain('with torch.no_grad():');

    assertBalancedPyTorchModule(result.code, 'CustomModel');
  });

  it('handles ResNet residual Add branch regardless of edge order and sanitizes className', () => {
    const nodes: CoreNode[] = [
      makeNode('input', 'dl.input', {
        mode: 'image',
        batch_size: 2,
        channels: 16,
        height: 16,
        width: 16,
      }),
      makeNode('conv1', 'dl.conv2d', { in_channels: 16, out_channels: 16, kernel_size: 3, padding: 1 }),
      makeNode('bn1', 'dl.batchnorm2d', { num_features: 16 }),
      makeNode('relu1', 'dl.relu', { inplace: false }),
      makeNode('conv2', 'dl.conv2d', { in_channels: 16, out_channels: 16, kernel_size: 3, padding: 1 }),
      makeNode('add1', 'dl.add'),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e1', 'input', 'conv1', 'in'),
      makeEdge('e2', 'conv1', 'bn1', 'in'),
      makeEdge('e3', 'bn1', 'relu1', 'in'),
      makeEdge('e4', 'relu1', 'conv2', 'in'),
      // Put skip connection (in_b) before main path (in_a) intentionally
      makeEdge('e_skip', 'input', 'add1', 'in_b'),
      makeEdge('e_main', 'conv2', 'add1', 'in_a'),
    ];

    const result = generatePyTorchCode({
      nodes,
      edges,
      itemNotes: {},
      className: 'my-resnet 18',
    });

    expect(result.ok).toBe(true);
    expect(result.className).toBe('MyResnet18');
    expect(result.code).toContain('class MyResnet18(nn.Module):');
    expect(result.code).toContain('x_5 = x_4 + x');
    expect(result.code).toContain('sample_x = torch.randn(2, 16, 16, 16)');
    assertBalancedPyTorchModule(result.code, 'MyResnet18');
  });

  it('handles Concat port ordering and multi-input / multi-output models', () => {
    const nodes: CoreNode[] = [
      makeNode('in_left', 'dl.input', { mode: 'image', batch_size: 2, channels: 8, height: 14, width: 14 }),
      makeNode('in_right', 'dl.input', { mode: 'image', batch_size: 2, channels: 16, height: 14, width: 14 }),
      makeNode('cat', 'dl.concat', { dim: 1 }),
      makeNode('head_a', 'dl.relu'),
      makeNode('head_b', 'dl.avgpool2d', { kernel_size: 2, stride: 2, padding: 0 }),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e_b', 'in_right', 'cat', 'in_b'),
      makeEdge('e_a', 'in_left', 'cat', 'in_a'),
      makeEdge('e_out_a', 'cat', 'head_a', 'in'),
      makeEdge('e_out_b', 'cat', 'head_b', 'in'),
    ];

    const result = generatePyTorchCode({ nodes, edges, itemNotes: {} });

    expect(result.ok).toBe(true);
    expect(result.outputCount).toBe(2);
    expect(result.inputShapes).toEqual({
      x_1: [2, 8, 14, 14],
      x_2: [2, 16, 14, 14],
    });
    expect(result.code).toContain('def forward(self, x_1, x_2):');
    expect(result.code).toContain('x_3 = torch.cat([x_1, x_2], dim=1)');
    expect(result.code).toContain('return (');
    expect(result.code).toContain('sample_x_1 = torch.randn(2, 8, 14, 14)');
    expect(result.code).toContain('sample_x_2 = torch.randn(2, 16, 14, 14)');
    assertBalancedPyTorchModule(result.code, 'CustomModel');
  });

  it('generates Transformer block with MultiheadAttention tuple unpacking', () => {
    const nodes: CoreNode[] = [
      makeNode('seq_in', 'dl.input', { mode: 'sequence', batch_size: 2, seq_len: 16, features: 256 }),
      makeNode('mha', 'dl.multihead_attention', {
        embed_dim: 256,
        num_heads: 8,
        dropout: 0.1,
        bias: true,
        batch_first: true,
      }),
      makeNode('res_add', 'dl.add'),
      makeNode('norm1', 'dl.layernorm', { normalized_shape: 256 }),
      makeNode('ffn1', 'dl.linear', { in_features: 256, out_features: 1024 }),
      makeNode('gelu', 'dl.gelu', { approximate: 'tanh' }),
      makeNode('ffn2', 'dl.linear', { in_features: 1024, out_features: 256 }),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e1', 'seq_in', 'mha', 'in'),
      makeEdge('e2', 'mha', 'res_add', 'in_a'),
      makeEdge('e3', 'seq_in', 'res_add', 'in_b'),
      makeEdge('e4', 'res_add', 'norm1', 'in'),
      makeEdge('e5', 'norm1', 'ffn1', 'in'),
      makeEdge('e6', 'ffn1', 'gelu', 'in'),
      makeEdge('e7', 'gelu', 'ffn2', 'in'),
    ];

    const evaluation = evaluateDeepLearningGraph({ nodes, edges, extensionData: {} });
    const result = generatePyTorchCode({ nodes, edges, itemNotes: {}, evaluation });

    expect(result.ok).toBe(true);
    expect(result.code).toContain(
      'self.layer_mha = nn.MultiheadAttention(256, 8, dropout=0.1, bias=True, batch_first=True)',
    );
    expect(result.code).toContain('x_1, _ = self.layer_mha(x, x, x, need_weights=False)');
    expect(result.code).toContain('self.layer_gelu = nn.GELU(approximate=\'tanh\')');
    expect(result.code).toContain('sample_x = torch.randn(2, 16, 256)');
    assertBalancedPyTorchModule(result.code, 'CustomModel');
  });

  it('exports itemNotes as Python comments only when exportAsCodeComment is enabled', () => {
    const nodes: CoreNode[] = [
      makeNode('in1', 'dl.input', { mode: 'image', batch_size: 1, channels: 3, height: 16, width: 16 }),
      makeNode('conv1', 'dl.conv2d', { in_channels: 3, out_channels: 3, kernel_size: 3, padding: 1 }),
      makeNode('relu1', 'dl.relu'),
      makeNode('add1', 'dl.add'),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e1', 'in1', 'conv1', 'in'),
      makeEdge('e2', 'conv1', 'relu1', 'in'),
      makeEdge('e3', 'relu1', 'add1', 'in_a'),
      makeEdge('e4', 'in1', 'add1', 'in_b'),
    ];
    const itemNotes: ItemNotes = {
      conv1: {
        content: '特征提取层\n保持 16x16 分辨率',
        updatedAt: '2026-12-06T00:00:00Z',
        exportAsCodeComment: true,
      },
      relu1: {
        content: '不应该导出的注释',
        updatedAt: '2026-12-06T00:00:00Z',
        exportAsCodeComment: false,
      },
      add1: {
        content: '残差融合\r使用单独 CR 换行\r\n兼容 CRLF\u2028兼容 LS',
        updatedAt: '2026-12-06T00:00:00Z',
        exportAsCodeComment: true,
      },
      in1: {
        content: '   \r\n\r  ',
        updatedAt: '2026-12-06T00:00:00Z',
        exportAsCodeComment: true,
      },
    };

    const result = generatePyTorchCode({ nodes, edges, itemNotes });

    expect(result.ok).toBe(true);
    expect(result.code).toContain(
      '        # [Note] 特征提取层\n        # 保持 16x16 分辨率\n        self.layer_conv1 = nn.Conv2d(',
    );
    expect(result.code).toContain(
      '        # [Note] 残差融合\n        # 使用单独 CR 换行\n        # 兼容 CRLF\n        # 兼容 LS\n        x_3 = x_2 + x',
    );
    expect(result.code).not.toContain('\r');
    expect(result.code).not.toContain('\u2028');
    expect(result.code).not.toContain('不应该导出的注释');
    expect(result.code.match(/# \[Note\]/g)).toHaveLength(2);
    assertBalancedPyTorchModule(result.code, 'CustomModel');
  });

  it('allocates unique valid layer_-prefixed Python identifiers for nn.Module methods and colliding IDs', () => {
    const nodes: CoreNode[] = [
      makeNode('in', 'dl.input', { mode: 'vector', batch_size: 2, features: 16 }),
      makeNode('add_module', 'dl.linear', { in_features: 16, out_features: 16 }),
      makeNode('state_dict', 'dl.linear', { in_features: 16, out_features: 16 }),
      makeNode('eval', 'dl.relu'),
      makeNode('class', 'dl.linear', { in_features: 16, out_features: 16 }),
      makeNode('forward', 'dl.relu'),
      makeNode('fc-1', 'dl.linear', { in_features: 16, out_features: 8 }),
      makeNode('fc_1', 'dl.linear', { in_features: 8, out_features: 4 }),
    ];
    const edges: CoreEdge[] = [
      makeEdge('e1', 'in', 'add_module', 'in'),
      makeEdge('e2', 'add_module', 'state_dict', 'in'),
      makeEdge('e3', 'state_dict', 'eval', 'in'),
      makeEdge('e4', 'eval', 'class', 'in'),
      makeEdge('e5', 'class', 'forward', 'in'),
      makeEdge('e6', 'forward', 'fc-1', 'in'),
      makeEdge('e7', 'fc-1', 'fc_1', 'in'),
    ];

    const result = generatePyTorchCode({ nodes, edges, itemNotes: {} });

    expect(result.ok).toBe(true);
    expect(result.code).toContain('self.layer_add_module = nn.Linear(');
    expect(result.code).toContain('self.layer_state_dict = nn.Linear(');
    expect(result.code).toContain('self.layer_eval = nn.ReLU(');
    expect(result.code).toContain('self.layer_class = nn.Linear(');
    expect(result.code).toContain('self.layer_forward = nn.ReLU(');
    expect(result.code).toContain('self.layer_fc_1 = nn.Linear(16, 8');
    expect(result.code).toContain('self.layer_fc_1_2 = nn.Linear(8, 4');
    expect(result.code).not.toContain('self.add_module =');
    expect(result.code).not.toContain('self.add_module(');
    expect(result.code).not.toContain('self.state_dict =');
    expect(result.code).not.toContain('self.eval =');
    expect(result.code).not.toContain('self.forward =');
    expect(result.code).not.toContain('self.class =');
    assertBalancedPyTorchModule(result.code, 'CustomModel');
  });

  it('gracefully degrades on empty graphs, errors, pending nodes, cycles, and mixed non-DL nodes', () => {
    const emptyRes = generatePyTorchCode({ nodes: [], edges: [], itemNotes: {} });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.outputCount).toBe(0);
    expect(emptyRes.errors.length).toBeGreaterThan(0);
    expect(emptyRes.code.split('\n').every((line) => line.startsWith('#'))).toBe(true);

    // Channel mismatch error
    const mismatchNodes: CoreNode[] = [
      makeNode('in1', 'dl.input', { mode: 'image', batch_size: 1, channels: 3, height: 16, width: 16 }),
      makeNode('conv1', 'dl.conv2d', { in_channels: 64, out_channels: 128 }),
    ];
    const mismatchEdges = [makeEdge('e1', 'in1', 'conv1', 'in')];
    const mismatchRes = generatePyTorchCode({ nodes: mismatchNodes, edges: mismatchEdges, itemNotes: {} });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.errors.some((err) => err.includes('64'))).toBe(true);
    expect(mismatchRes.code.split('\n').every((line) => line.startsWith('#'))).toBe(true);

    // Cycle
    const cycleNodes: CoreNode[] = [
      makeNode('c1', 'dl.relu'),
      makeNode('c2', 'dl.relu'),
    ];
    const cycleEdges: CoreEdge[] = [
      makeEdge('e1', 'c1', 'c2', 'in'),
      makeEdge('e2', 'c2', 'c1', 'in'),
    ];
    const cycleRes = generatePyTorchCode({ nodes: cycleNodes, edges: cycleEdges, itemNotes: {} });
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.errors.some((err) => err.includes('循环依赖'))).toBe(true);
    expect(cycleRes.code.split('\n').every((line) => line.startsWith('#'))).toBe(true);

    // Mixed non-DL core node ignored cleanly
    const mixedNodes: CoreNode[] = [
      makeNode('core1', 'core.input', {}, 'Core Input'),
      makeNode('dl_in', 'dl.input', { mode: 'vector', batch_size: 2, features: 32 }),
      makeNode('dl_fc', 'dl.linear', { in_features: 32, out_features: 4 }),
    ];
    const mixedEdges: CoreEdge[] = [makeEdge('e1', 'dl_in', 'dl_fc', 'in')];
    const mixedRes = generatePyTorchCode({ nodes: mixedNodes, edges: mixedEdges, itemNotes: {} });
    expect(mixedRes.ok).toBe(true);
    expect(mixedRes.warnings).toContain('已忽略 1 个非深度学习节点');
    assertBalancedPyTorchModule(mixedRes.code, 'CustomModel');
  });
});
