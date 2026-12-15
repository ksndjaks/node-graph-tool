import type {
  GroupFrameAnnotation,
  ItemNotes,
  StickyNoteAnnotation,
} from '../../../core/types/annotations';
import type { ExtensionPreset } from '../../../core/types/extension';
import type { CoreEdge, CoreNode, Point } from '../../../core/types/graph';
import type { FlowProjectFile } from '../../../core/types/project';
import { operatorRegistry } from '../operators';

const DL_EXTENSION_ID = 'deep-learning';

interface PresetSpec {
  id: string;
  name: string;
  description: string;
  nodes: CoreNode[];
  edges: CoreEdge[];
  stickyNotes: StickyNoteAnnotation[];
  groups: GroupFrameAnnotation[];
  itemNotes: ItemNotes;
}

function makeOperatorNode(
  id: string,
  type: string,
  position: Point,
  customProps: Record<string, unknown> = {},
  title?: string,
): CoreNode {
  const definition = operatorRegistry.get(type);
  if (!definition) {
    throw new Error(`预设引用了未注册的深度学习算子: ${type}`);
  }
  return {
    id,
    type,
    position,
    data: {
      title: title ?? definition.label,
      customProps: {
        ...definition.defaultParams,
        ...customProps,
      },
      inputs: definition.inputs.map((port) => ({ ...port })),
      outputs: definition.outputs.map((port) => ({ ...port })),
    },
    width: definition.defaultSize.width,
    height: definition.defaultSize.height,
  };
}

function makeTensorEdge(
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
    type: 'annotated',
  };
}

function makeStickyNote(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  content: string,
  color: string,
  timestamp: string,
): StickyNoteAnnotation {
  return {
    id,
    x,
    y,
    width,
    height,
    content,
    color,
    createdAt: timestamp,
    updatedAt: timestamp,
    zIndex: 10,
  };
}

function makeGroupFrame(
  id: string,
  title: string,
  description: string,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
  memberNodeIds: string[],
  timestamp: string,
): GroupFrameAnnotation {
  return {
    id,
    title,
    description,
    x,
    y,
    width,
    height,
    color,
    collapsed: false,
    memberNodeIds,
    memberStickyIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    zIndex: -10,
  };
}

function buildPresetProject(spec: PresetSpec, timestamp: string): FlowProjectFile {
  return {
    schemaVersion: '1.0.0',
    metadata: {
      id: `${spec.id}-${timestamp.replace(/[^0-9]/g, '').slice(0, 14)}`,
      name: spec.name,
      description: spec.description,
      createdAt: timestamp,
      updatedAt: timestamp,
      enabledExtensions: [DL_EXTENSION_ID],
    },
    viewport: {
      x: 40,
      y: 80,
      zoom: 0.72,
    },
    graph: {
      nodes: spec.nodes,
      edges: spec.edges,
    },
    annotations: {
      stickyNotes: spec.stickyNotes,
      groups: spec.groups,
      itemNotes: spec.itemNotes,
    },
    extensionData: {},
  };
}

function createCnnPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes: CoreNode[] = [
    makeOperatorNode('cnn_input', 'dl.input', { x: 40, y: 180 }, {
      mode: 'image',
      batch_size: 1,
      channels: 3,
      height: 32,
      width: 32,
    }),
    makeOperatorNode('cnn_conv1', 'dl.conv2d', { x: 350, y: 175 }, {
      in_channels: 3,
      out_channels: 16,
      kernel_size: 3,
      stride: 1,
      padding: 1,
      bias: true,
    }),
    makeOperatorNode('cnn_bn1', 'dl.batchnorm2d', { x: 650, y: 185 }, {
      num_features: 16,
      affine: true,
    }),
    makeOperatorNode('cnn_relu1', 'dl.relu', { x: 940, y: 200 }, { inplace: false }),
    makeOperatorNode('cnn_pool1', 'dl.maxpool2d', { x: 1200, y: 190 }, {
      kernel_size: 2,
      stride: 2,
      padding: 0,
    }),
    makeOperatorNode('cnn_conv2', 'dl.conv2d', { x: 350, y: 440 }, {
      in_channels: 16,
      out_channels: 32,
      kernel_size: 3,
      stride: 1,
      padding: 1,
      bias: true,
    }),
    makeOperatorNode('cnn_relu2', 'dl.relu', { x: 650, y: 465 }, { inplace: false }),
    makeOperatorNode('cnn_pool2', 'dl.avgpool2d', { x: 920, y: 455 }, {
      kernel_size: 2,
      stride: 2,
      padding: 0,
    }),
    makeOperatorNode('cnn_flatten', 'dl.flatten', { x: 1220, y: 460 }, {
      start_dim: 1,
      end_dim: -1,
    }),
    makeOperatorNode('cnn_fc', 'dl.linear', { x: 1500, y: 455 }, {
      in_features: 2048,
      out_features: 10,
      bias: true,
    }),
  ];

  const edges: CoreEdge[] = [
    makeTensorEdge('cnn_e1', 'cnn_input', 'cnn_conv1'),
    makeTensorEdge('cnn_e2', 'cnn_conv1', 'cnn_bn1'),
    makeTensorEdge('cnn_e3', 'cnn_bn1', 'cnn_relu1'),
    makeTensorEdge('cnn_e4', 'cnn_relu1', 'cnn_pool1'),
    makeTensorEdge('cnn_e5', 'cnn_pool1', 'cnn_conv2'),
    makeTensorEdge('cnn_e6', 'cnn_conv2', 'cnn_relu2'),
    makeTensorEdge('cnn_e7', 'cnn_relu2', 'cnn_pool2'),
    makeTensorEdge('cnn_e8', 'cnn_pool2', 'cnn_flatten'),
    makeTensorEdge('cnn_e9', 'cnn_flatten', 'cnn_fc'),
  ];

  const stickyNotes: StickyNoteAnnotation[] = [
    makeStickyNote(
      'cnn_sticky_overview',
      40,
      430,
      260,
      190,
      '### 基础 CNN 分类网络\n- 输入：`[B, 3, 32, 32]`\n- Stage 1 池化后：`[B, 16, 16, 16]`\n- Stage 2 池化后：`[B, 32, 8, 8]`\n- 展平分类头：`[B, 2048] → [B, 10]`',
      '#FEF3C7',
      now,
    ),
  ];

  const groups: GroupFrameAnnotation[] = [
    makeGroupFrame(
      'cnn_group_backbone',
      '卷积特征提取段',
      '两级卷积与下采样提取多尺度空间特征',
      315,
      115,
      1155,
      515,
      '#DBEAFE',
      ['cnn_conv1', 'cnn_bn1', 'cnn_relu1', 'cnn_pool1', 'cnn_conv2', 'cnn_relu2', 'cnn_pool2'],
      now,
    ),
  ];

  const itemNotes: ItemNotes = {
    cnn_conv1: {
      content: '第一层 3x3 卷积，提取边缘与基础纹理特征',
      updatedAt: now,
      exportAsCodeComment: true,
    },
    cnn_fc: {
      content: '10 分类线性输出层',
      updatedAt: now,
      exportAsCodeComment: true,
    },
  };

  return buildPresetProject(
    {
      id: 'preset-cnn-classifier',
      name: '基础 CNN 分类网络',
      description: '标准双卷积下采样分类网络（含批归一化、展平与线性分类头）',
      nodes,
      edges,
      stickyNotes,
      groups,
      itemNotes,
    },
    now,
  );
}

function createResNetPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes: CoreNode[] = [
    makeOperatorNode('res_input', 'dl.input', { x: 40, y: 240 }, {
      mode: 'image',
      batch_size: 1,
      channels: 64,
      height: 16,
      width: 16,
    }),
    makeOperatorNode('res_conv1', 'dl.conv2d', { x: 350, y: 120 }, {
      in_channels: 64,
      out_channels: 64,
      kernel_size: 3,
      stride: 1,
      padding: 1,
      bias: true,
    }),
    makeOperatorNode('res_bn1', 'dl.batchnorm2d', { x: 650, y: 130 }, {
      num_features: 64,
      affine: true,
    }),
    makeOperatorNode('res_relu1', 'dl.relu', { x: 940, y: 145 }, { inplace: false }),
    makeOperatorNode('res_conv2', 'dl.conv2d', { x: 1200, y: 120 }, {
      in_channels: 64,
      out_channels: 64,
      kernel_size: 3,
      stride: 1,
      padding: 1,
      bias: true,
    }),
    makeOperatorNode('res_bn2', 'dl.batchnorm2d', { x: 1500, y: 130 }, {
      num_features: 64,
      affine: true,
    }),
    makeOperatorNode('res_add', 'dl.add', { x: 1790, y: 255 }),
    makeOperatorNode('res_relu2', 'dl.relu', { x: 2060, y: 260 }, { inplace: false }),
    makeOperatorNode('res_pool', 'dl.avgpool2d', { x: 2320, y: 250 }, {
      kernel_size: 2,
      stride: 2,
      padding: 0,
    }),
    makeOperatorNode('res_flatten', 'dl.flatten', { x: 2600, y: 255 }, {
      start_dim: 1,
      end_dim: -1,
    }),
    makeOperatorNode('res_fc', 'dl.linear', { x: 2880, y: 250 }, {
      in_features: 4096,
      out_features: 10,
      bias: true,
    }),
  ];

  const edges: CoreEdge[] = [
    makeTensorEdge('res_e1', 'res_input', 'res_conv1'),
    makeTensorEdge('res_e2', 'res_conv1', 'res_bn1'),
    makeTensorEdge('res_e3', 'res_bn1', 'res_relu1'),
    makeTensorEdge('res_e4', 'res_relu1', 'res_conv2'),
    makeTensorEdge('res_e5', 'res_conv2', 'res_bn2'),
    makeTensorEdge('res_e6', 'res_bn2', 'res_add', 'in_a'),
    makeTensorEdge('res_e_skip', 'res_input', 'res_add', 'in_b'),
    makeTensorEdge('res_e7', 'res_add', 'res_relu2'),
    makeTensorEdge('res_e8', 'res_relu2', 'res_pool'),
    makeTensorEdge('res_e9', 'res_pool', 'res_flatten'),
    makeTensorEdge('res_e10', 'res_flatten', 'res_fc'),
  ];

  const stickyNotes: StickyNoteAnnotation[] = [
    makeStickyNote(
      'res_sticky_skip',
      40,
      460,
      280,
      190,
      '### ResNet 残差跳跃连接\n- 主分支：`Conv2d → BN → ReLU → Conv2d → BN`\n- 恒等支路：`res_input` 直连 `res_add (in_b)`\n- 3D 视口中以抬升弧形管线表达跳跃连接',
      '#DCFCE7',
      now,
    ),
  ];

  const groups: GroupFrameAnnotation[] = [
    makeGroupFrame(
      'res_group_block',
      'ResNet 残差块主体',
      '保持 [B, 64, 16, 16] 维度不变完成恒等残差融合',
      315,
      65,
      1730,
      365,
      '#EDE9FE',
      ['res_conv1', 'res_bn1', 'res_relu1', 'res_conv2', 'res_bn2', 'res_add'],
      now,
    ),
  ];

  const itemNotes: ItemNotes = {
    res_conv1: {
      content: '残差分支首层 3x3 卷积\n保持通道数 64 与空间尺度不变',
      updatedAt: now,
      exportAsCodeComment: true,
    },
    res_add: {
      content: '残差融合：主分支输出 F(x) 与恒等映射 x 相加',
      updatedAt: now,
      exportAsCodeComment: true,
    },
  };

  return buildPresetProject(
    {
      id: 'preset-resnet-block',
      name: 'ResNet 残差块',
      description: '包含恒等跳跃连接与 Add 残差融合的标准 ResNet Block',
      nodes,
      edges,
      stickyNotes,
      groups,
      itemNotes,
    },
    now,
  );
}

function createTransformerPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes: CoreNode[] = [
    makeOperatorNode('tr_input', 'dl.input', { x: 40, y: 230 }, {
      mode: 'sequence',
      batch_size: 2,
      seq_len: 32,
      features: 128,
    }),
    makeOperatorNode('tr_mha', 'dl.multihead_attention', { x: 350, y: 120 }, {
      embed_dim: 128,
      num_heads: 4,
      dropout: 0.1,
      bias: true,
      batch_first: true,
    }),
    makeOperatorNode('tr_add1', 'dl.add', { x: 670, y: 230 }),
    makeOperatorNode('tr_ln1', 'dl.layernorm', { x: 940, y: 220 }, {
      normalized_shape: 128,
      eps: 1e-5,
      elementwise_affine: true,
    }),
    makeOperatorNode('tr_ffn_up', 'dl.linear', { x: 1240, y: 130 }, {
      in_features: 128,
      out_features: 512,
      bias: true,
    }),
    makeOperatorNode('tr_gelu', 'dl.gelu', { x: 1520, y: 140 }, {
      approximate: 'tanh',
    }),
    makeOperatorNode('tr_ffn_down', 'dl.linear', { x: 1780, y: 130 }, {
      in_features: 512,
      out_features: 128,
      bias: true,
    }),
    makeOperatorNode('tr_add2', 'dl.add', { x: 2060, y: 230 }),
    makeOperatorNode('tr_ln2', 'dl.layernorm', { x: 2330, y: 220 }, {
      normalized_shape: 128,
      eps: 1e-5,
      elementwise_affine: true,
    }),
  ];

  const edges: CoreEdge[] = [
    makeTensorEdge('tr_e1', 'tr_input', 'tr_mha'),
    makeTensorEdge('tr_e2', 'tr_mha', 'tr_add1', 'in_a'),
    makeTensorEdge('tr_e_skip1', 'tr_input', 'tr_add1', 'in_b'),
    makeTensorEdge('tr_e3', 'tr_add1', 'tr_ln1'),
    makeTensorEdge('tr_e4', 'tr_ln1', 'tr_ffn_up'),
    makeTensorEdge('tr_e5', 'tr_ffn_up', 'tr_gelu'),
    makeTensorEdge('tr_e6', 'tr_gelu', 'tr_ffn_down'),
    makeTensorEdge('tr_e7', 'tr_ffn_down', 'tr_add2', 'in_a'),
    makeTensorEdge('tr_e_skip2', 'tr_ln1', 'tr_add2', 'in_b'),
    makeTensorEdge('tr_e8', 'tr_add2', 'tr_ln2'),
  ];

  const stickyNotes: StickyNoteAnnotation[] = [
    makeStickyNote(
      'tr_sticky_arch',
      40,
      450,
      290,
      200,
      '### 微型 Transformer Encoder\n- 序列张量：`[B=2, L=32, D=128]`\n- 子层 1：4 头自注意力 + 残差 + LayerNorm\n- 子层 2：`128 → 512 (GELU) → 128` 前馈网络 + 残差 + LayerNorm',
      '#FCE7F3',
      now,
    ),
  ];

  const groups: GroupFrameAnnotation[] = [
    makeGroupFrame(
      'tr_group_attn',
      '多头自注意力子层',
      'MultiheadAttention + 残差融合 + LayerNorm',
      315,
      65,
      890,
      350,
      '#E0F2FE',
      ['tr_mha', 'tr_add1', 'tr_ln1'],
      now,
    ),
    makeGroupFrame(
      'tr_group_ffn',
      '前馈网络子层 (FFN)',
      '4x 升维 GELU 非线性变换与残差归一化',
      1215,
      65,
      1380,
      350,
      '#FEF3C7',
      ['tr_ffn_up', 'tr_gelu', 'tr_ffn_down', 'tr_add2', 'tr_ln2'],
      now,
    ),
  ];

  const itemNotes: ItemNotes = {
    tr_mha: {
      content: '4 头自注意力层，batch_first=True，返回张量自动解包',
      updatedAt: now,
      exportAsCodeComment: true,
    },
    tr_add1: {
      content: '注意力子层残差连接',
      updatedAt: now,
      exportAsCodeComment: true,
    },
    tr_ffn_up: {
      content: 'FFN 升维映射：128 -> 512',
      updatedAt: now,
      exportAsCodeComment: true,
    },
  };

  return buildPresetProject(
    {
      id: 'preset-transformer-encoder',
      name: '微型 Transformer Encoder',
      description: '包含多头自注意力、双残差连接、LayerNorm 与 GELU FFN 的编码器块',
      nodes,
      edges,
      stickyNotes,
      groups,
      itemNotes,
    },
    now,
  );
}

export const DEEP_LEARNING_PRESETS: ExtensionPreset[] = [
  {
    id: 'preset-cnn-classifier',
    name: '基础 CNN 分类网络',
    description: 'Input -> Conv2d -> BN -> ReLU -> MaxPool2d -> Conv2d -> ReLU -> AvgPool2d -> Flatten -> Linear',
    create: createCnnPreset,
  },
  {
    id: 'preset-resnet-block',
    name: 'ResNet 残差块',
    description: '双卷积残差主干 + 恒等跳跃连接 Add 融合 + 池化展平分类头',
    create: createResNetPreset,
  },
  {
    id: 'preset-transformer-encoder',
    name: '微型 Transformer Encoder',
    description: 'MultiheadAttention + Add + LayerNorm -> Linear -> GELU -> Linear + Add + LayerNorm',
    create: createTransformerPreset,
  },
];
