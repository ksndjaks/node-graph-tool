# Node Graph Tool — AI Agent 接口指南

本项目提供面向 AI Agent 的三层开放接口：**浏览器运行时 SDK**、**Vite 本地开发 Bridge（HTTP）** 与 **纯 Node 无头 CLI**，全部复用统一的 Store 原子事务（`runAtomicBatch`）与纯几何引擎（`geometry.ts`）。

---

## 1. 浏览器运行时 SDK（`window.__NODE_GRAPH_AGENT__`）

页面在草稿恢复与扩展注册完成后自动挂载 `window.__NODE_GRAPH_AGENT__`（由 `src/core/agent/agentApi.ts` 提供）：

| 方法 | 说明 |
| --- | --- |
| `getCapabilities()` | 返回所有已注册节点类型（含 6 类通用流程、11 类通用图形、4 类结构与媒体、`core.custom` 及深度学习算子，附带 `accentColor` / `iconKey` / `defaultCustomProps`）、扩展能力、预设列表及支持格式 |
| `getGraphSummary()` | 返回当前 `documentRevision`、节点/连线/便利贴/分组/批注快照、求值结果及 `codeWorkspace` |
| `buildDiagram(spec, { expectedRevision? })` | 声明式一步成图（支持自动 Dagre 排版、自动计算分组包围盒、旋转、四边端口、边线型与批注） |
| `applyOperations(ops, { expectedRevision? })` | 在单次原子事务中批量执行增删改、旋转、端口换边、显式分组、对齐/分布/等尺寸与排版 |
| `loadPreset(presetId)` | 加载指定扩展预设模板并自动启用所需扩展 |
| `importProject(projectOrJson)` | 导入 `.flow.json` 对象或 JSON 字符串 |
| `exportFlowJson()` | 导出完整 `.flow.json`（含 `schemaVersion: "1.0.0"`、`codeWorkspace` 与批注） |
| `exportSvg()` | 纯 JS 无头渲染完整矢量 SVG（复用 `geometry.ts` 法向量与路径算法） |
| `exportCode()` | 通过 `FlowExtension.agentCapabilities.exportCode` 导出扩展代码（如 PyTorch） |
| `capturePreviewPng({ target: 'canvas2d' \| 'viewport3d', width?, height?, scale? })` | 等待两帧渲染稳定后抓图；`canvas2d` 由 SVG 离屏栅格化，`viewport3d` 由已挂载单 WebGL 视口导出 |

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
- `GET /api/agent/capabilities?sessionId=...` — 获取能力描述
- `GET /api/agent/state?sessionId=...` — 获取当前图状态与求值快照
- `POST /api/agent/operations` — `{ sessionId?, requestId?, expectedRevision?, operations: AgentOperation[] }`
- `POST /api/agent/diagram` — `{ sessionId?, requestId?, expectedRevision?, spec: DiagramSpec }`
- `POST /api/agent/preset` — `{ sessionId?, requestId?, presetId: string }`
- `POST /api/agent/export` — `{ sessionId?, requestId?, format: 'flow-json' | 'svg' | 'png-2d' | 'png-3d' | 'code', width?, height?, scale? }`

### 统一错误码
`UNAUTHORIZED`、`FORBIDDEN_ORIGIN`、`METHOD_NOT_ALLOWED`、`INVALID_PAYLOAD`、`NO_READY_SESSION`、`AMBIGUOUS_SESSION`、`SESSION_NOT_FOUND`、`TRANSACTION_IN_PROGRESS`、`REVISION_CONFLICT`、`VIEWPORT_3D_UNAVAILABLE`、`EXECUTION_TIMEOUT`、`VALIDATION_ERROR`

---

## 3. 纯 Node 无头 CLI（`npm run agent`）

无需启动浏览器即可执行声明式成图、校验、SVG 渲染与 PyTorch 代码导出：

```bash
# 查看所有可用节点、算子与预设能力
npm run agent -- capabilities

# 基于声明式 JSON 一步成图并同时输出 .flow.json、.svg 与 .py
npm run agent -- build --spec diagram.json --out model.flow.json --svg model.svg --py model.py

# 直接从内置预设导出 SVG 与 PyTorch 脚本
npm run agent -- render-svg --preset preset-resnet-block --out resnet.svg
npm run agent -- export-py --preset preset-resnet-block --out resnet.py

# 校验已有 .flow.json 并运行扩展求值
npm run agent -- validate --in model.flow.json
```

---

## 4. 内置通用节点与自定义节点参考（V2.2）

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
