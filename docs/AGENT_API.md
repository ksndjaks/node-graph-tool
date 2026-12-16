# Node Graph Tool — AI Agent 接口指南（V2.3）

本项目提供面向 AI Agent 的三层开放接口：**浏览器运行时 SDK**、**Vite 本地开发 Bridge（HTTP）** 与 **纯 Node 无头 CLI**，全部复用统一的 Store 原子事务（`runAtomicBatch`）、纯几何引擎（`geometry.ts`）与同一套布局体检引擎（`layoutLinter.ts`）。

V2.3 引入 Agent 独立绘图闭环：布局体检、Token 瘦身的分级查询、跨进程安全的增量文件写入与无头 PNG 栅格化。

---

## 1. 浏览器运行时 SDK（`window.__NODE_GRAPH_AGENT__`）

页面在草稿恢复与扩展注册完成后自动挂载 `window.__NODE_GRAPH_AGENT__`（由 `src/core/agent/agentApi.ts` 提供）。

| 方法 | 说明 |
| --- | --- |
| `getCapabilities(options?)` | 无参调用返回完整能力表（节点类型含 `description` / `defaultSize` / `accentColor` / `iconKey` / `defaultCustomProps` / 端口）；`{ detail: 'compact' }` 返回 Token 瘦身版；`{ group }` / `{ extension }` 可按分组或扩展过滤 |
| `getGraphSummary(options?)` | 无参调用返回完整图快照（含节点/连线/便利贴/分组/批注/求值/`codeWorkspace`）；`{ detail: 'compact' }` 仅返回几何与拓扑；`{ detail: 'normal' }` 追加端口、脱敏属性与摘要；`{ nodeIds }` 只返回目标节点及关联边（`counts` 始终描述全图） |
| `lintLayout(options?)` | 运行布局体检，返回 `{ ok, documentRevision, report }`；`report` 结构见第 4 节 |
| `buildDiagram(spec, options?)` | 声明式一步成图；`options.expectedRevision` 做乐观锁，`options.includeLayoutWarnings: true` 时额外返回 `layoutWarnings` / `layoutLint`（默认关闭，避免每次写入都跑诊断） |
| `applyOperations(ops, options?)` | 单次原子事务批量执行；任一操作失败整批回滚并返回 `failedIndex`（失败操作下标）；同样支持 `includeLayoutWarnings` |
| `loadPreset(presetId)` | 加载扩展预设并自动启用所需扩展 |
| `importProject(projectOrJson)` | 导入 `.flow.json` 对象或 JSON 字符串 |
| `exportFlowJson()` | 导出完整 `.flow.json`（含 `schemaVersion: "1.0.0"`、`codeWorkspace` 与批注） |
| `exportSvg()` | 纯 JS 无头渲染完整矢量 SVG |
| `exportCode()` | 通过 `FlowExtension.agentCapabilities.exportCode` 导出扩展代码（如 PyTorch） |
| `capturePreviewPng({ target, width?, height?, scale? })` | 浏览器内抓图（`canvas2d` 离屏栅格化 / `viewport3d` 已挂载 WebGL 视口）；无头 PNG 请用 CLI |

### 1.1 分级查询的字段口径

`getGraphSummary({ detail: 'compact' })`（**严禁**携带 Base64 图片、完整代码、完整批注或求值详情）：

```ts
{
  ok: true,
  documentRevision: 12,
  detail: 'compact',
  metadata: { id, name, description? },
  counts: { nodes, edges, stickyNotes, groups, itemNotes },
  nodes: [{ id, type, title, bbox: { minX, minY, maxX, maxY, width, height }, rotation }],
  edges: [{ id, source, target, sourceHandle, targetHandle, label? }],
  stickyNotes: [{ id, x, y, width, height, rotation, preview }],
  groups: [{ id, title, collapsed, x, y, width, height, memberNodeIds, memberStickyIds }],
  itemNoteIds: string[]
}
```

- `normal`：在 compact 基础上增加节点 `position` / `size`、端口、脱敏 `customProps`（Base64 折叠为占位摘要）、批注摘要与 `evaluation` 错误摘要；
- `full`：返回完整节点/连线/便利贴/分组/批注对象、完整 `evaluation` 与 `codeWorkspace`；
- `nodeIds` 过滤只影响 `nodes` 与 `edges`，`counts` 永远是全图统计。

`getCapabilities({ detail: 'compact' })` 的节点端口以字符串数组给出：默认侧省略，非默认侧用 `@side` 后缀，例如 `"in"`、`"aux@top"`。

---

## 2. Vite 本地开发 Bridge（`http://127.0.0.1:<port>/api/agent/*`）

运行 `npm run dev` 启动本地服务时，`viteAgentBridge` 自动开启回环 HTTP Bridge，并在工作区根目录写入权限为 `0600` 的发现文件 `.agent-bridge.json`：

```json
{
  "host": "127.0.0.1",
  "port": 5173,
  "url": "http://127.0.0.1:5173",
  "token": "<64-char-hex>",
  "pid": 12345,
  "updatedAt": "..."
}
```

### 安全与路由约束
- **回环限制**：仅接受 `127.0.0.1` / `::1` 来源，校验 `Host` 与浏览器 `Origin` 请求头，跨站来源一律返回 `403 FORBIDDEN_ORIGIN`。
- **令牌鉴权**：所有 `/api/agent/*` 请求必须携带 `X-Agent-Token: <token>`（或 `Authorization: Bearer <token>`），缺失或错误返回 `401 UNAUTHORIZED`。
- **会话路由**：支持多标签页并发打开，可通过 `GET /api/agent/sessions` 查看就绪标签页；多个标签页就绪时必须通过 `?sessionId=...` 或 JSON 请求体中的 `sessionId` 显式指定目标，否则返回 `409 AMBIGUOUS_SESSION`；无就绪标签页返回 `503 NO_READY_SESSION`。
- **串行与幂等**：同一 `sessionId` 内命令严格串行执行；传入 `requestId`（或 `X-Request-Id`）时自动做幂等去重，重试不会重复修改画布。

### 端点列表
- `GET /api/agent/sessions` — 列出活跃标签页会话
- `GET /api/agent/capabilities?sessionId=...&detail=compact|full&group=...&extension=...` — 获取（分级）能力描述
- `GET /api/agent/state?sessionId=...&detail=compact|normal|full&nodeIds=id1&nodeIds=id2` — 获取（分级）图状态与求值快照
- `GET /api/agent/lint?sessionId=...` — 在当前画布上运行布局体检
- `POST /api/agent/operations` — `{ sessionId?, requestId?, expectedRevision?, includeLayoutWarnings?, operations: AgentOperation[] }`
- `POST /api/agent/diagram` — `{ sessionId?, requestId?, expectedRevision?, includeLayoutWarnings?, spec: DiagramSpec }`
- `POST /api/agent/preset` — `{ sessionId?, requestId?, presetId: string }`
- `POST /api/agent/export` — `{ sessionId?, requestId?, format: 'flow-json' | 'svg' | 'png-2d' | 'png-3d' | 'code', width?, height?, scale? }`

查询参数与请求体都只做透传，服务端与浏览器客户端（`viteAgentBridge.ts` + `browserBridgeClient.ts`）保持同一套命令联合类型，避免参数在桥接层被丢弃。

### 统一错误码
`UNAUTHORIZED`、`FORBIDDEN_ORIGIN`、`METHOD_NOT_ALLOWED`、`INVALID_PAYLOAD`、`NO_READY_SESSION`、`AMBIGUOUS_SESSION`、`SESSION_NOT_FOUND`、`TRANSACTION_IN_PROGRESS`、`REVISION_CONFLICT`、`VIEWPORT_3D_UNAVAILABLE`、`EXECUTION_TIMEOUT`、`VALIDATION_ERROR`

---

## 3. 纯 Node 无头 CLI（`npm run agent -- <command>`）

无需启动浏览器即可完成 声明式成图 → 摘要查询 → 布局体检 → 增量修改 → 矢量/位图渲染 → 校验 的完整闭环。

| 命令 | 说明 |
| --- | --- |
| `capabilities [--group g] [--extension id] [--detail compact\|full] [--compact] [--out f]` | 输出能力表，默认紧凑输出 |
| `build [--spec spec.json \| --preset id] [--out out.flow.json] [--svg out.svg] [--py out.py]` | 声明式成图 / 加载预设并导出产物 |
| `inspect --in project.flow.json [--detail compact\|normal\|full] [--nodes id1,id2] [--compact] [--out f]` | 图摘要 + 原始字节 `fileHash`，默认 `compact` |
| `lint --in project.flow.json [--format json\|text] [--fail-on warning\|error] [--out f]` | 空间布局体检（7 类诊断码） |
| `apply-ops --in f --ops ops.json\|- [--out f] [--expected-hash sha256] [--lint] [--lock-timeout ms]` | 原子批量应用操作 |
| `validate --in project.flow.json` | 校验 `.flow.json` 结构并运行扩展求值 |
| `render-svg [--in f \| --preset id] [--out out.svg]` | 无头渲染矢量 SVG |
| `render-png [--in f \| --preset id] --out preview.png [--scale 2] [--bg transparent\|#f8fafc] [--font-file p] [--font-dir d] [--max-pixels n] [--no-system-fonts]` | 无头栅格化 PNG |
| `export-py [--in f \| --preset id] [--out out.py]` | 导出 PyTorch `nn.Module` 代码 |

### 3.1 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功（`lint` 默认对普通警告仍返回 0） |
| `1` | 用法错误、JSON/结构校验失败、`OPERATION_FAILED`、`--fail-on` 命中 |
| `2` | `HASH_CONFLICT`：`--expected-hash` 与实际文件不一致，拒绝写入 |
| `3` | `LOCK_TIMEOUT`：等待写入锁超时 |
| `4` | `PIXEL_LIMIT_EXCEEDED`：PNG 输出像素总量超过上限 |

结构化命令的 JSON 结果写入 stdout，用法/IO 错误写入 stderr。

### 3.2 文件哈希与原子写入协议（`apply-ops`）

| 字段 | 口径 |
| --- | --- |
| `fileHash` | 实际写盘文件原始字节的 SHA-256（64 位小写十六进制） |
| `expectedHash` | 调用方预期的「修改前哈希」（`--expected-hash`） |
| `previousHash` | 锁内实测的「本次修改前」哈希（文件不存在为 `null`） |

写入步骤（原地或 `--out` 目标都适用）：

1. 以 `wx` 独占方式创建同目录锁文件 `<target>.lock`（内含 pid/时间戳），普通占用按 `--lock-timeout`（默认 5000ms）轮询；超过 `lockStaleMs`（默认 30s）的崩溃残留锁会被清理后重试；
2. **锁内重新读取目标文件并计算 SHA-256**，与 `expectedHash` 比较，不一致立即返回 `HASH_CONFLICT` 且不修改原文件；
3. 在同目录创建 `.name.pid.rand.tmp`，写入后 `fsync`；
4. 原子 `rename` 覆盖目标文件，再删除锁文件；失败路径清理临时文件。

单独的「读 → 比较 → 写」存在并发覆盖窗口，锁内二次校验保证双进程写同一文件时只有一个成功（另一个得到 `HASH_CONFLICT`）。

**原地写回默认哈希守卫**：即使未传 `--expected-hash`，CLI 也会默认以读取时的 `fileHash` 在锁内校验。读取之后若其它进程先提交了修改，本次写入返回 `HASH_CONFLICT`（退出码 `2`）而不会覆盖较新改动。`--out` 写入不同文件时不启用该默认守卫（需要显式 `--expected-hash`）。`--ops -` 通过异步消费 `process.stdin` 至 EOF 读取操作，支持慢速与分块管道输入。

`apply-ops` 成功结果：

```json
{
  "ok": true,
  "target": "/abs/model.flow.json",
  "inPlace": true,
  "documentRevision": 7,
  "appliedCount": 3,
  "previousHash": "<64 hex>",
  "fileHash": "<64 hex>",
  "hashGuarded": true,
  "counts": { "nodes": 7, "edges": 2 },
  "lint": { "ok": false, "issueCount": 2, "issues": [] }
}
```

任一操作失败时整批回滚、文件保持不变，并返回失败下标：

```json
{ "ok": false, "code": "OPERATION_FAILED", "failedIndex": 1, "error": "节点不存在: does_not_exist" }
```

`--lint` 会在写入成功后附带布局体检报告（不会因警告阻断写入）。

### 3.3 `inspect` 与 `lint` 输出

`inspect --detail compact`（默认）与 SDK 的 compact 摘要同构，额外带 `fileHash`：

```json
{
  "ok": true,
  "fileHash": "<64 hex>",
  "detail": "compact",
  "documentRevision": 7,
  "metadata": { "id": "...", "name": "..." },
  "counts": { "nodes": 7, "edges": 2, "stickyNotes": 1, "groups": 1, "itemNotes": 0 },
  "nodes": [{ "id": "start", "type": "core.shape.rect", "title": "开始 · 中文", "bbox": { "minX": 40, "minY": 40, "maxX": 220, "maxY": 130, "width": 180, "height": 90 }, "rotation": 0 }],
  "edges": [{ "id": "e1", "source": "start", "target": "overlap_a", "sourceHandle": null, "targetHandle": null, "label": "进入" }],
  "stickyNotes": [{ "id": "note1", "x": 40, "y": 340, "width": 200, "height": 140, "rotation": 0, "preview": "中文便利贴：核对闭环" }],
  "groups": [{ "id": "grp1", "title": "核心分组", "collapsed": false, "x": 20, "y": 20, "width": 480, "height": 150, "memberNodeIds": ["start"], "memberStickyIds": [] }],
  "itemNoteIds": []
}
```

- `compact` / `normal` **不会**输出 Base64 图片或完整代码；`normal` 把 Base64 折叠为 `[base64 omitted: N chars]` 占位，超长文本截断；
- `--nodes id1,id2` 仅收窄 `nodes` 与关联边，`counts` 保持全图；未知 id 被忽略（与 SDK 一致）；
- `--detail full` 返回完整图快照。

`inspect` 与 `capabilities` 直接复用 SDK 的 `getGraphSummary({ detail, nodeIds })` / `getCapabilities({ detail, group, extension })`，CLI 只在最外层追加 `fileHash`，字段与浏览器端 / Bridge 完全一致：省略尺寸与端口的旧版节点会按注册表默认值解析（`core.process` → `180×112`、端口 `in` / `out`），不会出现两套口径。`capabilities --detail compact` 不含描述、图标与 `formats`，与 SDK 精简结果一致。

`lint` 默认输出 JSON（`...report` + `fileHash` + `documentRevision`），`--format text` 输出人类可读清单；默认退出码 `0`，`--fail-on warning|error` 让 CI 按级别失败。

### 3.4 无头 PNG（`render-png`）

- 渲染链路：`.flow.json` → `exportSvg()` → `@resvg/resvg-js` 栅格化；输出像素 = 图幅 × `scale`（默认 2，最大 8）；
- **像素限额**：默认上限 `16_777_216`（4096×4096），可用 `--max-pixels` 收紧；超限直接报 `PIXEL_LIMIT_EXCEEDED`（退出码 4），不写文件；
- **中文字体**：自动探测系统字体目录（Linux `/usr/share/fonts`、`~/.local/share/fonts`；macOS `/System/Library/Fonts` 等；Windows `C:\Windows\Fonts`），支持 `--font-file`、`--font-dir` 与 `NODE_GRAPH_FONT_FILES` 环境变量（macOS/Linux 用 `:` 分隔，Windows 用 `;`）；SVG 含中文但找不到中文字体时输出 `MISSING_CJK_FONT` 警告（仍会渲染）；`--no-system-fonts` 可关闭系统字体加载（配合显式字体文件做确定性渲染）；
- **安全**：渲染前移除指向 `http(s)://`、`file://`、绝对/相对本地路径的资源引用（含嵌套 `data:image/svg+xml` 内层远程引用），只保留内联 `data:` 资源，返回 `EXTERNAL_RESOURCE_BLOCKED` 诊断，防 SSRF 与任意文件读取；
- 输出 JSON 含 `width` / `height` / `scale` / `byteLength` / `fileHash`（PNG 字节 SHA-256）/ `fonts` / `diagnostics`。

### 3.5 浏览器构建隔离

`@resvg/resvg-js` 与 `src/core/agent/pngExporter.ts` **仅供 Node CLI 与测试使用**；`src/core/agent/index.ts` 不导出它们，浏览器入口（`src/main.tsx` → 应用）没有到 `pngExporter` 的 import 链，因此 `vite build` 的浏览器产物不会打入 resvg 原生依赖。`cliClosedLoop.test.ts` 会静态校验该隔离。

---

## 4. 布局体检（Layout Linter）

`src/core/agent/layoutLinter.ts` 导出纯函数 `lintLayout(project, options?)`：零 DOM、零 Store 依赖，只读取 `FlowProjectFile`，仅复用 `geometry.ts` 的几何口径。

```ts
interface LayoutLintReport {
  ok: boolean;              // issueCount === 0
  issueCount: number;
  warningCount: number;
  errorCount: number;
  countsByCode: Record<LayoutLintCode, number>;
  issues: LayoutLintIssue[];
}

interface LayoutLintIssue {
  code: LayoutLintCode;
  severity: 'warning' | 'error';
  confidence: 'high' | 'medium' | 'low';
  message: string;
  itemIds: string[];
  metrics?: Record<string, number>;
  suggestedOperations?: AgentOperation[];   // 只给建议，绝不自动修改
}
```

| 诊断码 | 严重度 | 说明 |
| --- | --- | --- |
| `NODE_OVERLAP` | error | 先用 AABB 粗筛，再对旋转节点做精确 SAT 相交检测；仅边界贴合（不超过容差）不算重叠 |
| `TEXT_OVERFLOW` | warning | 中英文混排宽度估算，置信度最高 `medium` |
| `EDGE_THROUGH_NODE` | error | 沿贝塞尔/折线路径采样，穿过非起终点前景节点 |
| `EDGE_LABEL_OVERLAP` | warning | 连线中点标签彼此遮挡 |
| `GROUP_MEMBER_OUTSIDE` | warning | 未折叠分组的显式成员超出分组边界 |
| `PORT_CROWDING` | warning | 同侧端口间距过密 |
| `ISOLATED_NODE` | warning | 无连线的孤立节点（形状/卡片等说明性图形默认豁免） |

误报排除：泳道 `core.card.swimlane` 与分组框作为背景不参与重叠/穿越/端口诊断；折叠分组的隐藏成员被排除；连线自身的起终点不参与穿越诊断。

`options` 可调 `codes`、`maxIssues`、`overlapTolerancePx`、`overlapSeparationPx`、`textOverflowTolerance`、`edgeSampleSpacingPx`、`edgeNodeMarginPx`、`edgeLabelTolerancePx`、`portMinSpacingPx`、`groupPaddingPx`、`ignoreIsolated`、`isolatedNodeExemptTypes`。`suggestedOperations` 均为合法 `AgentOperation[]`，可直接喂给 `applyOperations` 消除告警。

---

## 5. 内置通用节点与自定义节点参考

| 分组 | 节点类型 | 说明与关键 `customProps` |
| --- | --- | --- |
| 通用节点 | `core.input` / `core.process` / `core.condition` / `core.multiport` | 基础流程起止、处理、条件与动态多端口节点 |
| 通用节点 | `core.output` / `core.merge` | 输出/结束胶囊（`outputLabel`）与多分支汇合节点（`strategy`，支持动态增删输入端口） |
| 通用图形 | `core.shape.rect` / `ellipse` / `diamond` / `text` / `line` / `arrow` / `double_arrow` | 矩形、椭圆、菱形、纯文本与直线/箭头连接器 |
| 通用图形 | `core.shape.parallelogram` / `subprocess` / `document` | 数据 I/O 平行四边形、双竖线子流程、波浪底文档 |
| 通用图形 | `core.shape.callout` | 指向标注气泡（`tailDirection`: `bottom-left` \| `bottom-right` \| `top-left` \| `top-right` \| `left` \| `right`） |
| 结构与媒体 | `core.card.table` | ER 实体表格卡片（`rows`: `Array<{ id, name, type, pk? }>`） |
| 结构与媒体 | `core.card.swimlane` | 横/纵多泳道分区（`orientation`: `horizontal` \| `vertical`，`lanes`: `Array<{ id, title, color? }>`） |
| 结构与媒体 | `core.card.image` | 图片卡片（`src`、`alt`、`fit`: `contain` \| `cover`、`showCaption`；仅允许空、`http(s)://` 或安全 `data:image/*;base64,...`） |
| 结构与媒体 | `core.card.code` | 代码/公式卡片（`language`: `python` \| `typescript` \| `sql` \| `json` \| `bash` \| `text`、`code`、`showLineNumbers`） |
| 自定义节点 | `core.custom` | 自由定制外形（`shapeVariant`: `card` \| `pill` \| `rect` \| `diamond` \| `hexagon`）、`badge`、`iconName`、`accentColor`、`fillColor`、`strokeColor` 与动态端口 |

### `core.custom` 与结构卡片声明式建图示例

```json
{
  "name": "数据架构与自定义节点示例",
  "autoLayout": false,
  "nodes": [
    {
      "id": "lane_arch",
      "type": "core.card.swimlane",
      "title": "订单系统泳道",
      "position": { "x": 20, "y": 20 },
      "width": 680,
      "height": 340,
      "customProps": {
        "orientation": "horizontal",
        "lanes": [
          { "id": "l1", "title": "API 网关", "color": "#e0e7ff" },
          { "id": "l2", "title": "持久层", "color": "#dbeafe" }
        ]
      }
    },
    {
      "id": "gateway_custom",
      "type": "core.custom",
      "title": "Auth Gateway",
      "position": { "x": 160, "y": 80 },
      "customProps": {
        "shapeVariant": "hexagon",
        "badge": "EDGE",
        "iconName": "shield",
        "accentColor": "#4f46e5",
        "fillColor": "#ffffff",
        "strokeColor": "#4f46e5",
        "rateLimit": "1000 req/s"
      }
    },
    {
      "id": "orders_tbl",
      "type": "core.card.table",
      "title": "orders",
      "position": { "x": 420, "y": 195 },
      "customProps": {
        "rows": [
          { "id": "r1", "name": "order_id", "type": "uuid", "pk": true },
          { "id": "r2", "name": "amount", "type": "numeric", "pk": false }
        ]
      }
    }
  ],
  "edges": [
    { "id": "e_gw_tbl", "source": "gateway_custom", "target": "orders_tbl" }
  ]
}
```

---

## 6. 端到端闭环示例

```bash
# 1. 声明式成图（同时导出 SVG）
npm run agent -- build --spec diagram.json --out model.flow.json --svg model.svg

# 2. 摘要（含 fileHash）与布局体检
npm run agent -- inspect --in model.flow.json --detail compact
npm run agent -- lint --in model.flow.json --format text

# 3. 按哈希做并发安全的增量修改
npm run agent -- apply-ops --in model.flow.json --ops ops.json --expected-hash <fileHash> --lint

# 4. 矢量 / 位图渲染与校验
npm run agent -- render-svg --in model.flow.json --out model.svg
npm run agent -- render-png --in model.flow.json --out preview.png --scale 2 --bg '#f8fafc'
npm run agent -- validate --in model.flow.json
```

端到端行为由 `src/core/__tests__/cliClosedLoop.test.ts` 覆盖：中文/旋转/泳道/长代码/图片/故意重叠节点闭环、过期哈希 `HASH_CONFLICT`、双进程写入竞争、失败整批回滚、手工 PyTorch 代码保留、远程资源拦截、中文字体诊断、像素限额与浏览器构建隔离。
