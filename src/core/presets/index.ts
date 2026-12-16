import type { DiagramSpec } from '../agent/types';
import type { LayoutScoreProfile } from '../agent/layoutScore';
import type { GroupFrameAnnotation, ItemNotes, StickyNoteAnnotation } from '../types/annotations';
import type { CoreEdge, CoreNode, Point } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import { nodeRegistry } from '../registry/nodeRegistry';

/**
 * 纯核心（零 extensions 依赖）技术图模板注册表。
 *
 * 每个模板都由独立工厂函数返回全新副本：节点、端口、批注与分组数组互不共享，
 * 调用方可以安全修改加载后的项目。节点 ID 使用稳定语义 ID（`svc_gateway` 等），
 * 便于 Agent 加载模板后直接做局部增量修改。
 */
export type CorePresetCategory =
  | 'architecture'
  | 'database'
  | 'network'
  | 'delivery'
  | 'generative-ai'
  | 'agent'
  | 'retrieval';

export interface CorePresetDefinition {
  id: string;
  name: string;
  description: string;
  category: CorePresetCategory;
  /** 该模板在设计上最贴合的评分配置（模板必须在 default 与它下都达标）。 */
  recommendedProfile: LayoutScoreProfile;
  /** 每次调用返回全新项目；不得共享任何可变对象。 */
  create: () => FlowProjectFile;
  /** 可选的声明式 spec，与 create() 等价，供只接受 DiagramSpec 的调用方使用。 */
  spec?: DiagramSpec;
}

export type CorePresetSummary = Omit<CorePresetDefinition, 'create' | 'spec'>;

const VIEWPORT = { x: 20, y: 40, zoom: 0.85 } as const;

function makeNode(
  id: string,
  type: string,
  position: Point,
  title: string,
  customProps: Record<string, unknown> = {},
  size?: { width?: number; height?: number },
): CoreNode {
  const definition = nodeRegistry.get(type);
  if (!definition) throw new Error(`技术图模板引用了未注册的节点类型: ${type}`);
  return {
    id,
    type,
    position: { ...position },
    data: {
      title,
      customProps: {
        ...(definition.defaultData?.customProps ?? {}),
        ...customProps,
      },
      inputs: definition.inputs?.map((port) => ({ ...port })),
      outputs: definition.outputs?.map((port) => ({ ...port })),
    },
    width: size?.width ?? definition.defaultSize?.width,
    height: size?.height ?? definition.defaultSize?.height,
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  options: {
    sourceHandle?: string;
    targetHandle?: string;
    label?: string;
    dashed?: boolean;
  } = {},
): CoreEdge {
  return {
    id,
    source,
    target,
    sourceHandle: options.sourceHandle ?? 'out',
    targetHandle: options.targetHandle ?? 'in',
    type: 'annotated',
    ...(options.label ? { label: options.label } : {}),
    ...(options.dashed ? { dashed: true } : {}),
  };
}

function makeSticky(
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

function makeGroup(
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

function makeNote(content: string, timestamp: string): ItemNotes[string] {
  return { content, updatedAt: timestamp };
}

function buildProject(
  id: string,
  name: string,
  description: string,
  nodes: CoreNode[],
  edges: CoreEdge[],
  annotations: { stickyNotes: StickyNoteAnnotation[]; groups: GroupFrameAnnotation[]; itemNotes?: ItemNotes },
): FlowProjectFile {
  const timestamp = new Date().toISOString();
  return {
    schemaVersion: '1.0.0',
    metadata: {
      id: `${id}-${timestamp.replace(/[^0-9]/g, '').slice(0, 14)}`,
      name,
      description,
      createdAt: timestamp,
      updatedAt: timestamp,
      enabledExtensions: [],
    },
    viewport: { ...VIEWPORT },
    graph: { nodes, edges },
    annotations: {
      stickyNotes: annotations.stickyNotes,
      groups: annotations.groups,
      itemNotes: annotations.itemNotes ?? {},
    },
    extensionData: {},
  };
}

// ----------------------------------------------------------------
// 1. 微服务架构
// ----------------------------------------------------------------
function createMicroservicesPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('svc_client', 'core.input', { x: 40, y: 300 }, 'Web / Mobile 客户端'),
    makeNode('svc_gateway', 'core.process', { x: 320, y: 300 }, 'API Gateway', {
      operation: '鉴权 / 限流 / 路由',
    }, { width: 200 }),
    makeNode('svc_auth', 'core.process', { x: 760, y: 80 }, 'Auth Service', {
      operation: 'JWT / OAuth2',
    }),
    makeNode('svc_orders', 'core.process', { x: 760, y: 260 }, 'Order Service', {
      operation: '订单生命周期',
    }),
    makeNode('svc_payments', 'core.process', { x: 760, y: 440 }, 'Payment Service', {
      operation: '支付与对账',
    }),
    makeNode('svc_catalog', 'core.process', { x: 760, y: 620 }, 'Catalog Service', {
      operation: '商品与库存',
    }),
    makeNode('svc_bus', 'core.multiport', { x: 1120, y: 260 }, 'Message Bus', {
      broker: 'Kafka',
    }, { width: 200, height: 140 }),
    makeNode('svc_worker', 'core.process', { x: 1120, y: 80 }, 'Notification Worker', {
      operation: '异步事件消费',
    }),
    makeNode('svc_orders_db', 'core.card.table', { x: 1460, y: 210 }, 'orders', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'user_id', type: 'uuid', pk: false },
        { id: 'row_3', name: 'status', type: 'varchar', pk: false },
        { id: 'row_4', name: 'created_at', type: 'timestamp', pk: false },
      ],
    }, { width: 260, height: 220 }),
  ];
  const edges = [
    makeEdge('svc_e_client_gw', 'svc_client', 'svc_gateway', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('svc_e_gw_auth', 'svc_gateway', 'svc_auth'),
    makeEdge('svc_e_gw_orders', 'svc_gateway', 'svc_orders'),
    makeEdge('svc_e_gw_payments', 'svc_gateway', 'svc_payments'),
    makeEdge('svc_e_gw_catalog', 'svc_gateway', 'svc_catalog'),
    makeEdge('svc_e_orders_bus', 'svc_orders', 'svc_bus', { sourceHandle: 'out', targetHandle: 'in-1' }),
    makeEdge('svc_e_payments_bus', 'svc_payments', 'svc_bus', { sourceHandle: 'out', targetHandle: 'in-2' }),
    makeEdge('svc_e_bus_worker', 'svc_bus', 'svc_worker', { sourceHandle: 'out-1', targetHandle: 'in', dashed: true }),
    makeEdge('svc_e_bus_db', 'svc_bus', 'svc_orders_db', { sourceHandle: 'out-2', targetHandle: 'in-left' }),
  ];
  const groups = [
    makeGroup(
      'svc_group_edge',
      '接入层',
      '客户端经 API Gateway 统一入口',
      20, 230, 560, 220, '#DBEAFE',
      ['svc_client', 'svc_gateway'],
      now,
    ),
    makeGroup(
      'svc_group_services',
      '服务层',
      '按领域拆分的独立服务',
      720, 40, 280, 760, '#EDE9FE',
      ['svc_auth', 'svc_orders', 'svc_payments', 'svc_catalog'],
      now,
    ),
    makeGroup(
      'svc_group_infra',
      '基础设施',
      '消息总线、异步消费与持久化',
      1100, 40, 700, 500, '#DCFCE7',
      ['svc_bus', 'svc_worker', 'svc_orders_db'],
      now,
    ),
  ];
  const stickyNotes = [
    makeSticky(
      'svc_sticky_legend', 40, 40, 300, 150,
      '### 微服务架构\n- 同步调用走 Gateway\n- 订单事件经 Kafka 异步解耦\n- 每个服务独立数据库',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-microservices',
    '微服务架构',
    'API Gateway + 领域服务 + 消息总线 + 订单库的标准微服务蓝图',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 2. 数据库 ER
// ----------------------------------------------------------------
function createDatabaseErPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const tableSize = { width: 260, height: 220 };
  const nodes = [
    makeNode('er_users', 'core.card.table', { x: 40, y: 80 }, 'users', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'email', type: 'varchar', pk: false },
        { id: 'row_3', name: 'display_name', type: 'varchar', pk: false },
      ],
    }, tableSize),
    makeNode('er_orders', 'core.card.table', { x: 460, y: 80 }, 'orders', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'user_id', type: 'uuid', pk: false },
        { id: 'row_3', name: 'total_amount', type: 'decimal', pk: false },
        { id: 'row_4', name: 'status', type: 'varchar', pk: false },
      ],
    }, tableSize),
    makeNode('er_order_items', 'core.card.table', { x: 880, y: 80 }, 'order_items', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'order_id', type: 'uuid', pk: false },
        { id: 'row_3', name: 'product_id', type: 'uuid', pk: false },
        { id: 'row_4', name: 'quantity', type: 'int', pk: false },
      ],
    }, tableSize),
    makeNode('er_payments', 'core.card.table', { x: 460, y: 420 }, 'payments', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'order_id', type: 'uuid', pk: false },
        { id: 'row_3', name: 'method', type: 'varchar', pk: false },
        { id: 'row_4', name: 'paid_at', type: 'timestamp', pk: false },
      ],
    }, tableSize),
    makeNode('er_products', 'core.card.table', { x: 880, y: 420 }, 'products', {
      rows: [
        { id: 'row_1', name: 'id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'sku', type: 'varchar', pk: false },
        { id: 'row_3', name: 'price', type: 'decimal', pk: false },
        { id: 'row_4', name: 'stock', type: 'int', pk: false },
      ],
    }, tableSize),
  ];
  const edges = [
    makeEdge('er_e_users_orders', 'er_users', 'er_orders', { sourceHandle: 'out-right', targetHandle: 'in-left', label: '1 : N' }),
    makeEdge('er_e_orders_items', 'er_orders', 'er_order_items', { sourceHandle: 'out-right', targetHandle: 'in-left', label: '1 : N' }),
    makeEdge('er_e_orders_payments', 'er_orders', 'er_payments', { sourceHandle: 'out-bottom', targetHandle: 'in-top', label: '1 : 1' }),
    makeEdge('er_e_items_products', 'er_order_items', 'er_products', { sourceHandle: 'out-bottom', targetHandle: 'in-top', label: 'N : 1' }),
  ];
  const stickyNotes = [
    makeSticky('er_sticky_rules', 40, 420, 300, 200,
      '### 建模约定\n- 主键统一 `uuid`\n- 金额使用 `decimal(12,2)`\n- 订单与明细 1:N\n- 订单与支付 1:1',
      '#DBEAFE', now,
    ),
  ];
  return buildProject(
    'preset-database-er',
    '数据库 ER 模型',
    '用户、订单、明细、支付与商品的实体关系模板，可直接改字段后导出 SQL/设计稿',
    nodes, edges, { stickyNotes, groups: [], itemNotes: { er_orders: makeNote('订单聚合根；金额与状态由支付/履约流程回写。', now) } },
  );
}

// ----------------------------------------------------------------
// 3. 网络拓扑
// ----------------------------------------------------------------
function createNetworkTopologyPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('net_internet', 'core.shape.ellipse', { x: 40, y: 260 }, 'Internet', {}, { width: 150, height: 100 }),
    makeNode('net_firewall', 'core.shape.diamond', { x: 280, y: 250 }, 'WAF / 防火墙', {}, { width: 150, height: 110 }),
    makeNode('net_lb', 'core.process', { x: 520, y: 240 }, '负载均衡', { operation: 'L7 / TLS 终止' }),
    makeNode('net_web1', 'core.shape.rect', { x: 800, y: 120 }, 'Web-1', {}, { width: 160, height: 96 }),
    makeNode('net_web2', 'core.shape.rect', { x: 800, y: 300 }, 'Web-2', {}, { width: 160, height: 96 }),
    makeNode('net_app', 'core.process', { x: 1080, y: 210 }, '应用服务器', { operation: '无状态 API' }),
    makeNode('net_db', 'core.card.table', { x: 1360, y: 120 }, 'PostgreSQL', {
      rows: [
        { id: 'row_1', name: 'primary', type: 'writer', pk: true },
        { id: 'row_2', name: 'replica', type: 'reader', pk: false },
      ],
    }, { width: 240, height: 184 }),
    makeNode('net_cache', 'core.process', { x: 1360, y: 380 }, 'Redis 缓存', { operation: '会话 / 热点数据' }),
  ];
  const edges = [
    makeEdge('net_e_internet_fw', 'net_internet', 'net_firewall', { sourceHandle: 'out-right', targetHandle: 'in-left' }),
    makeEdge('net_e_fw_lb', 'net_firewall', 'net_lb', { sourceHandle: 'out-right', targetHandle: 'in-left' }),
    makeEdge('net_e_lb_web1', 'net_lb', 'net_web1', { sourceHandle: 'out', targetHandle: 'in-left' }),
    makeEdge('net_e_lb_web2', 'net_lb', 'net_web2', { sourceHandle: 'out', targetHandle: 'in-left' }),
    makeEdge('net_e_web1_app', 'net_web1', 'net_app', { sourceHandle: 'out-right', targetHandle: 'in' }),
    makeEdge('net_e_web2_app', 'net_web2', 'net_app', { sourceHandle: 'out-right', targetHandle: 'in' }),
    makeEdge('net_e_app_db', 'net_app', 'net_db', { sourceHandle: 'out', targetHandle: 'in-top' }),
    makeEdge('net_e_app_cache', 'net_app', 'net_cache', { sourceHandle: 'out', targetHandle: 'in-left' }),
  ];
  const groups = [
    makeGroup('net_group_edge', '边缘接入', '公网流量经 WAF 清洗后进入负载均衡', 20, 210, 700, 200, '#FEE2E2', ['net_internet', 'net_firewall', 'net_lb'], now),
    makeGroup('net_group_web', 'Web 层', '双实例无状态部署', 780, 80, 200, 340, '#DBEAFE', ['net_web1', 'net_web2'], now),
    makeGroup('net_group_data', '数据层', '主从数据库与缓存', 1340, 80, 280, 440, '#DCFCE7', ['net_db', 'net_cache'], now),
  ];
  const stickyNotes = [
    makeSticky('net_sticky_legend', 40, 60, 320, 120,
      '### 网络分区\n- DMZ：WAF / 负载均衡\n- 应用区：无状态服务\n- 数据区：主从库 + 缓存',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-network-topology',
    '网络拓扑',
    '公网入口、WAF、负载均衡、Web 与应用服务器、数据库与缓存的典型分区拓扑',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 4. CI/CD 流水线
// ----------------------------------------------------------------
function createCicdPipelinePreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('cicd_checkout', 'core.process', { x: 80, y: 140 }, 'Checkout', { operation: '拉取代码' }),
    makeNode('cicd_install', 'core.process', { x: 80, y: 300 }, 'Install', { operation: '依赖安装' }),
    makeNode('cicd_test', 'core.process', { x: 80, y: 460 }, 'Test', { operation: '单测 + 类型检查' }),
    makeNode('cicd_image', 'core.process', { x: 460, y: 140 }, 'Build Image', { operation: '容器镜像' }),
    makeNode('cicd_push', 'core.process', { x: 460, y: 300 }, 'Push Registry', { operation: '镜像仓库' }),
    makeNode('cicd_deploy', 'core.process', { x: 460, y: 460 }, 'Deploy Staging', { operation: '预发环境' }),
    makeNode('cicd_smoke', 'core.process', { x: 840, y: 140 }, 'Smoke Test', { operation: '冒烟验证' }),
    makeNode('cicd_canary', 'core.process', { x: 840, y: 300 }, 'Canary 5%', { operation: '灰度发布' }),
    makeNode('cicd_promote', 'core.process', { x: 840, y: 460 }, 'Promote 100%', { operation: '全量发布' }),
    makeNode('cicd_rollback', 'core.process', { x: 1120, y: 300 }, 'Rollback', { operation: '一键回滚' }),
  ];
  const edges = [
    makeEdge('cicd_e1', 'cicd_checkout', 'cicd_install', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e2', 'cicd_install', 'cicd_test', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e3', 'cicd_test', 'cicd_image', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e4', 'cicd_image', 'cicd_push', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e5', 'cicd_push', 'cicd_deploy', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e6', 'cicd_deploy', 'cicd_smoke', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e7', 'cicd_smoke', 'cicd_canary', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e8', 'cicd_canary', 'cicd_promote', { sourceHandle: 'out', targetHandle: 'in' }),
    makeEdge('cicd_e9', 'cicd_promote', 'cicd_rollback', { sourceHandle: 'out', targetHandle: 'in', dashed: true }),
  ];
  const groups = [
    makeGroup('cicd_group_ci', 'CI 持续集成', '构建、依赖与自动化测试', 40, 80, 300, 620, '#DBEAFE', ['cicd_checkout', 'cicd_install', 'cicd_test'], now),
    makeGroup('cicd_group_cd', 'CD 持续部署', '镜像构建、推送与预发部署', 420, 80, 300, 620, '#EDE9FE', ['cicd_image', 'cicd_push', 'cicd_deploy'], now),
    makeGroup('cicd_group_release', '发布与回滚', '冒烟、灰度、全量与回滚', 800, 80, 520, 620, '#DCFCE7', ['cicd_smoke', 'cicd_canary', 'cicd_promote', 'cicd_rollback'], now),
  ];
  const stickyNotes = [
    makeSticky('cicd_sticky_rules', 1360, 80, 320, 160,
      '### 发布门禁\n- 单测与类型检查全绿\n- 镜像签名后才可推送\n- 灰度 5% 观察 10 分钟后全量',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-cicd-pipeline',
    'CI / CD 流水线',
    '代码提交到灰度发布的完整流水线，含冒烟、全量与回滚分支',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 5. LLM 推理流程
// ----------------------------------------------------------------
function createLlmInferencePreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('llm_prompt', 'core.input', { x: 40, y: 220 }, 'Prompt'),
    makeNode('llm_tokenizer', 'core.process', { x: 300, y: 220 }, 'Tokenizer', { operation: 'BPE 编码' }),
    makeNode('llm_decoder', 'core.process', { x: 560, y: 220 }, 'Transformer Decoder', { operation: 'N 层自注意力 + FFN' }, { width: 220 }),
    makeNode('llm_logits', 'core.process', { x: 860, y: 220 }, 'Logits', { operation: '词表概率分布' }),
    makeNode('llm_sampler', 'core.condition', { x: 1080, y: 220 }, 'Sampler', { condition: 'top-p / temperature' }, { width: 190, height: 124 }),
    makeNode('llm_answer', 'core.output', { x: 1360, y: 220 }, 'Response'),
    makeNode('llm_fallback', 'core.output', { x: 1360, y: 440 }, 'Fallback / Retry'),
  ];
  const edges = [
    makeEdge('llm_e1', 'llm_prompt', 'llm_tokenizer'),
    makeEdge('llm_e2', 'llm_tokenizer', 'llm_decoder'),
    makeEdge('llm_e3', 'llm_decoder', 'llm_logits'),
    makeEdge('llm_e4', 'llm_logits', 'llm_sampler'),
    makeEdge('llm_e5', 'llm_sampler', 'llm_answer', { sourceHandle: 'true', label: '采样完成' }),
    makeEdge('llm_e6', 'llm_sampler', 'llm_fallback', { sourceHandle: 'false', label: '超时 / 空输出', dashed: true }),
  ];
  const groups = [
    makeGroup('llm_group_pipeline', '生成管线', '预填充 → 解码 → 采样', 20, 180, 1520, 200, '#DBEAFE', ['llm_prompt', 'llm_tokenizer', 'llm_decoder', 'llm_logits', 'llm_sampler', 'llm_answer'], now),
  ];
  const stickyNotes = [
    makeSticky('llm_sticky_kv', 40, 430, 320, 180,
      '### 推理要点\n- KV Cache 复用历史 token\n- 采样温度与 top-p 可配置\n- 空输出/超时走 fallback',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-llm-inference',
    'LLM 推理流程',
    'Prompt、Tokenizer、Transformer 解码、采样与回退分支的单次生成流程',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 6. Agent 多角色协作
// ----------------------------------------------------------------
function createAgentCollaborationPreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('agent_user', 'core.input', { x: 40, y: 300 }, '用户目标'),
    makeNode('agent_orchestrator', 'core.process', { x: 300, y: 300 }, 'Orchestrator', { operation: '任务拆分与调度' }, { width: 200 }),
    makeNode('agent_planner', 'core.process', { x: 560, y: 100 }, 'Planner', { operation: '制定步骤' }),
    makeNode('agent_researcher', 'core.process', { x: 560, y: 300 }, 'Researcher', { operation: '检索与取证' }),
    makeNode('agent_critic', 'core.process', { x: 560, y: 560 }, 'Critic', { operation: '质量与风险复核' }),
    makeNode('agent_tools', 'core.multiport', { x: 840, y: 40 }, 'Tool Runtime', { tools: 'shell / http / files' }, { width: 200, height: 140 }),
    makeNode('agent_executor', 'core.process', { x: 1120, y: 300 }, 'Executor', { operation: '执行与汇总' }),
    makeNode('agent_memory', 'core.card.table', { x: 840, y: 620 }, 'memory', {
      rows: [
        { id: 'row_1', name: 'goal', type: 'text', pk: true },
        { id: 'row_2', name: 'findings', type: 'json', pk: false },
        { id: 'row_3', name: 'decisions', type: 'json', pk: false },
      ],
    }, { width: 260, height: 220 }),
    makeNode('agent_output', 'core.output', { x: 1400, y: 300 }, '交付结果'),
  ];
  const edges = [
    makeEdge('agent_e1', 'agent_user', 'agent_orchestrator'),
    makeEdge('agent_e2', 'agent_orchestrator', 'agent_planner'),
    makeEdge('agent_e3', 'agent_orchestrator', 'agent_researcher'),
    makeEdge('agent_e4', 'agent_orchestrator', 'agent_critic'),
    makeEdge('agent_e5', 'agent_planner', 'agent_executor', { dashed: true }),
    makeEdge('agent_e6', 'agent_researcher', 'agent_executor'),
    makeEdge('agent_e7', 'agent_critic', 'agent_executor', { dashed: true }),
    makeEdge('agent_e8', 'agent_tools', 'agent_executor', { sourceHandle: 'out-1', dashed: true }),
    makeEdge('agent_e9', 'agent_memory', 'agent_executor', { sourceHandle: 'out-right', targetHandle: 'in' }),
    makeEdge('agent_e10', 'agent_executor', 'agent_output'),
  ];
  const groups = [
    makeGroup('agent_group_entry', '接入与编排', '用户目标进入调度器', 20, 240, 520, 220, '#DBEAFE', ['agent_user', 'agent_orchestrator'], now),
    makeGroup('agent_group_roles', '角色层', '规划、检索与评审并行', 540, 60, 240, 640, '#EDE9FE', ['agent_planner', 'agent_researcher', 'agent_critic'], now),
    makeGroup('agent_group_exec', '执行层', '工具运行时与执行器', 820, 40, 800, 380, '#DCFCE7', ['agent_tools', 'agent_executor', 'agent_output'], now),
  ];
  const stickyNotes = [
    makeSticky('agent_sticky_rules', 40, 60, 420, 150,
      '### 协作约定\n- 角色只读共享记忆，写回由 Executor 统一提交\n- Critic 不通过时回到 Planner 重排步骤',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-agent-collaboration',
    'Agent 多角色协作',
    'Orchestrator 拆分任务，Planner / Researcher / Critic 并行，Executor 汇总交付',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 7. RAG 检索增强生成
// ----------------------------------------------------------------
function createRagPipelinePreset(): FlowProjectFile {
  const now = new Date().toISOString();
  const nodes = [
    makeNode('rag_docs', 'core.input', { x: 40, y: 80 }, '文档语料'),
    makeNode('rag_chunker', 'core.process', { x: 300, y: 80 }, 'Chunker', { operation: '按 512 token 切片' }),
    makeNode('rag_embedder', 'core.process', { x: 560, y: 80 }, 'Embedding', { operation: '向量化' }),
    makeNode('rag_vector_db', 'core.card.table', { x: 820, y: 60 }, 'vector_index', {
      rows: [
        { id: 'row_1', name: 'chunk_id', type: 'uuid', pk: true },
        { id: 'row_2', name: 'embedding', type: 'vector(1536)', pk: false },
        { id: 'row_3', name: 'source', type: 'text', pk: false },
      ],
    }, { width: 260, height: 220 }),
    makeNode('rag_question', 'core.input', { x: 40, y: 380 }, '用户问题'),
    makeNode('rag_retriever', 'core.process', { x: 300, y: 380 }, 'Retriever', { operation: 'Top-K 召回' }),
    makeNode('rag_reranker', 'core.process', { x: 560, y: 380 }, 'Reranker', { operation: '交叉编码重排' }),
    makeNode('rag_prompt', 'core.process', { x: 820, y: 380 }, 'Prompt Builder', { operation: '拼装上下文' }),
    makeNode('rag_llm', 'core.process', { x: 1080, y: 380 }, 'LLM', { operation: '生成回答' }),
    makeNode('rag_answer', 'core.output', { x: 1360, y: 380 }, '带引用回答'),
  ];
  const edges = [
    makeEdge('rag_e1', 'rag_docs', 'rag_chunker'),
    makeEdge('rag_e2', 'rag_chunker', 'rag_embedder'),
    makeEdge('rag_e3', 'rag_embedder', 'rag_vector_db', { sourceHandle: 'out', targetHandle: 'in-left' }),
    makeEdge('rag_e4', 'rag_question', 'rag_retriever'),
    makeEdge('rag_e5', 'rag_retriever', 'rag_reranker'),
    makeEdge('rag_e6', 'rag_reranker', 'rag_prompt'),
    makeEdge('rag_e7', 'rag_vector_db', 'rag_prompt', { sourceHandle: 'out-bottom', targetHandle: 'in-top', label: 'Top-K', dashed: true }),
    makeEdge('rag_e8', 'rag_prompt', 'rag_llm'),
    makeEdge('rag_e9', 'rag_llm', 'rag_answer'),
  ];
  const groups = [
    makeGroup('rag_group_ingest', '离线索引', '文档切分、向量化并写入索引', 20, 40, 1100, 240, '#DBEAFE', ['rag_docs', 'rag_chunker', 'rag_embedder', 'rag_vector_db'], now),
    makeGroup('rag_group_query', '在线问答', '召回、重排、拼装与生成', 20, 340, 1560, 200, '#DCFCE7', ['rag_question', 'rag_retriever', 'rag_reranker', 'rag_prompt', 'rag_llm', 'rag_answer'], now),
  ];
  const stickyNotes = [
    makeSticky('rag_sticky_eval', 1160, 80, 320, 150,
      '### 质量关注点\n- 召回率与重排准确率\n- 引用可追溯\n- 上下文超长时截断策略',
      '#FEF3C7', now,
    ),
  ];
  return buildProject(
    'preset-rag-pipeline',
    'RAG 检索增强',
    '离线索引 + 在线召回重排 + 带引用生成的 RAG 标准流程',
    nodes, edges, { stickyNotes, groups },
  );
}

// ----------------------------------------------------------------
// 注册表
// ----------------------------------------------------------------

export const CORE_TECHNICAL_PRESETS: CorePresetDefinition[] = [
  {
    id: 'preset-microservices',
    name: '微服务架构',
    description: 'API Gateway + 领域服务 + 消息总线 + 订单库的标准微服务蓝图',
    category: 'architecture',
    recommendedProfile: 'architecture',
    create: createMicroservicesPreset,
  },
  {
    id: 'preset-database-er',
    name: '数据库 ER 模型',
    description: '用户、订单、明细、支付与商品的实体关系模板，可直接改字段后导出 SQL/设计稿',
    category: 'database',
    recommendedProfile: 'er',
    create: createDatabaseErPreset,
  },
  {
    id: 'preset-network-topology',
    name: '网络拓扑',
    description: '公网入口、WAF、负载均衡、Web 与应用服务器、数据库与缓存的典型分区拓扑',
    category: 'network',
    recommendedProfile: 'architecture',
    create: createNetworkTopologyPreset,
  },
  {
    id: 'preset-cicd-pipeline',
    name: 'CI / CD 流水线',
    description: '代码提交到灰度发布的完整流水线，含冒烟、全量与回滚分支',
    category: 'delivery',
    recommendedProfile: 'flowchart',
    create: createCicdPipelinePreset,
  },
  {
    id: 'preset-llm-inference',
    name: 'LLM 推理流程',
    description: 'Prompt、Tokenizer、Transformer 解码、采样与回退分支的单次生成流程',
    category: 'generative-ai',
    recommendedProfile: 'flowchart',
    create: createLlmInferencePreset,
  },
  {
    id: 'preset-agent-collaboration',
    name: 'Agent 多角色协作',
    description: 'Orchestrator 拆分任务，Planner / Researcher / Critic 并行，Executor 汇总交付',
    category: 'agent',
    recommendedProfile: 'architecture',
    create: createAgentCollaborationPreset,
  },
  {
    id: 'preset-rag-pipeline',
    name: 'RAG 检索增强',
    description: '离线索引 + 在线召回重排 + 带引用生成的 RAG 标准流程',
    category: 'retrieval',
    recommendedProfile: 'flowchart',
    create: createRagPipelinePreset,
  },
];

/** 只读元数据列表（不含工厂），供 UI 与 Agent 发现模板。 */
export function listCorePresets(): CorePresetSummary[] {
  return CORE_TECHNICAL_PRESETS.map(({ create: _create, spec: _spec, ...summary }) => ({ ...summary }));
}

/** 按 id 取模板定义；未命中返回 undefined。 */
export function getCorePreset(id: string): CorePresetDefinition | undefined {
  const found = CORE_TECHNICAL_PRESETS.find((preset) => preset.id === id);
  return found ? { ...found } : undefined;
}

