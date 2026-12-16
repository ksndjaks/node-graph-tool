---
name: node-graph-tool
description: 用 Node Graph Tool 的 stdio MCP Server 或无头 CLI 绘制、检查并导出节点式图（通用流程图、ER/泳道/代码卡片、PyTorch 模型图）：7 套技术图模板、声明式建图、分级查询、布局体检与质量评分、自动修复、哈希守卫的增量修改与 SVG/PNG/PyTorch 导出。
---

# Node Graph Tool

本地优先的节点图编排工具。你可以通过两种方式操作它：

- **MCP Server（stdio）**：客户端通过 `node-graph-mcp --workspace <dir>` 启动，提供 10 个工具（含 `score_layout` / `auto_fix_layout`），适合交互式 Agent；
- **无头 CLI**：`node-graph-cli <command>`，适合脚本、管道与 CI。

两者共用同一套 `.flow.json` 契约、布局体检引擎与原子文件写入（原始字节 SHA-256 + 独占锁 + 临时文件 + 原子 rename）。

## 何时用哪个工具

| 目标 | MCP 工具 | CLI 等价命令 |
| --- | --- | --- |
| 查节点类型 / 算子 / 预设 | `get_capabilities` | `capabilities` |
| 列出可用的浏览器标签页 | `list_browser_sessions` | —（需 `npm run dev`） |
| 从声明式 JSON 一步成图 | `build_diagram` | `build --spec` |
| 加载 7 套技术图模板 | `build_diagram`（传 `presetId`） | `build --preset` 或 `presets` |
| 查看图摘要与几何 | `inspect_graph` | `inspect` |
| 批量增量修改 | `apply_operations` | `apply-ops` |
| 布局体检 | `lint_layout` | `lint` |
| 绘图质量评分（A–F） | `score_layout` | `score [--min-score 88]` |
| 自动修复布局 | `auto_fix_layout`（默认 `dryRun: true`） | `auto-fix [--dry-run]` |
| 导出 SVG / PNG / `.flow.json` / PyTorch | `export_artifact` | `render-svg` / `render-png` / `export-py` |
| 校验项目结构 | `validate_file` | `validate` |

大多数工具支持 `mode: "file" | "browser"`（默认 `file`）。`file` 模式读写磁盘上的 `.flow.json`；`browser` 模式代理到正在运行的 `npm run dev` 标签页，需要显式 `sessionId`（多标签页时禁止隐式选择）。`png-3d` 仅在 `browser` 模式可用。

## 推荐闭环

1. **build_diagram** 生成初稿（`autoLayout` 默认开启；给出 `position` 时按给定坐标），或传 `presetId` 直接加载技术图模板；
2. **inspect_graph**（`detail: "compact"`）拿 `fileHash`、节点 bbox 与边拓扑；
3. **score_layout** 与 **lint_layout** 看评分等级与诊断（重叠、文本溢出、连线穿节点、标签遮挡、分组越界、端口拥挤、孤立节点）；
4. **auto_fix_layout** 先 `dryRun: true` 预演；满意后传 `dryRun: false` 落地（或按 `suggestedOperations` 手工 `apply_operations`，带上 `expectedHash`）；
5. 再 **score_layout** / **lint_layout** 验证修复收敛；
6. **export_artifact** 输出 SVG/PNG 或 PyTorch；
7. **validate_file** 做最后结构校验。

修改成功时工具只返回摘要、哈希、版本号与诊断计数，不会把完整项目重新塞回上下文——需要细节时再 `inspect_graph`。

`score_layout` / `auto_fix_layout` 的参数都是工具 Schema 的**顶层字段**：`profile`、`weights`、`includeOperations`、`includeDiagnostics`（`score_layout` 默认 `true` 返回完整明细，`auto_fix_layout` 默认 `false` 只回摘要；`score_layout` 传 `false` 可精简）、`maxIterations`（默认 `6`、上限 `20`）、`allowResize` / `allowPortReorientation` / `allowGroupExpansion`（默认 `true`）。不要写成 `options`、`scoreOptions` 或 `returnOperations`，否则不会生效。

## 增量修改与冲突恢复

- 先 `inspect_graph` 记下 `fileHash`，把它作为 `expectedHash` 传给 `apply_operations`；
- 若返回 `HASH_CONFLICT`：说明文件在读取后被修改。**重新 inspect，基于新内容重放你的操作**，不要去掉哈希重试；
- 任何一条操作失败都会整批回滚，并返回 `failedIndex`（失败操作下标）；
- 新建文件（`build_diagram` 的 `outPath`）默认拒绝覆盖已有文件（`FILE_EXISTS`）；需要覆盖时显式 `overwrite: true` 并提供匹配的 `expectedHash`；
- 所有路径都必须在 `--workspace` 指定的目录内，目录越界与符号链接逃逸会返回 `PATH_OUTSIDE_WORKSPACE`。

## 常用操作示例

`apply_operations` 的 `operations` 与 CLI `apply-ops` 的 ops 文件格式一致：

```json
[
  { "op": "addNode", "node": { "id": "ingest", "type": "core.process", "title": "Ingest", "position": { "x": 40, "y": 40 } } },
  { "op": "updateNodeData", "id": "ingest", "patch": { "title": "Ingest · 中文" } },
  { "op": "setItemRotation", "kind": "node", "id": "ingest", "rotation": 15 },
  { "op": "addEdge", "edge": { "id": "e1", "source": "ingest", "target": "out", "label": "数据" } }
]
```

常用节点类型：`core.input` / `core.process` / `core.condition` / `core.merge` / `core.output`、`core.shape.*`、`core.card.table` / `core.card.swimlane` / `core.card.image` / `core.card.code`、`core.custom`，以及 `dl.*` 深度学习算子。

## 导出

- `format: "svg"`：矢量图，适合文档；
- `format: "png"`：`scale` 默认 2、像素总量上限 16,777,216；中文字体自动探测系统字体，也可用 `fontFile` 指定；PNG 以 MCP `image` 内容块返回，不重复塞 Base64；
- `format: "pytorch"`：导出扩展生成的 `nn.Module`，手工代码（`codeWorkspace.syncMode: "manual"`）会被原样保留；
- `format: "flow-json"`：完整项目文件，用于版本管理或跨工具传递。

CLI 示例：

```bash
node-graph-cli presets
node-graph-cli build --preset preset-rag-pipeline --out rag.flow.json --svg rag.svg
node-graph-cli build --spec diagram.json --out model.flow.json --svg model.svg
node-graph-cli inspect --in model.flow.json --detail compact
node-graph-cli score --in rag.flow.json --profile flowchart --min-score 88
node-graph-cli auto-fix --in rag.flow.json --dry-run
node-graph-cli lint --in model.flow.json --fail-on error
node-graph-cli apply-ops --in model.flow.json --ops ops.json --expected-hash <fileHash> --lint
node-graph-cli render-png --in model.flow.json --out preview.png --scale 2
node-graph-cli export-py --in model.flow.json --out model.py
```

## 错误如何读

MCP 业务错误是 `isError: true` 的正常响应，`structuredContent` 里带机器可读字段：

```json
{ "ok": false, "code": "HASH_CONFLICT", "currentHash": "…", "retryable": true }
```

按 `code` 分支：`HASH_CONFLICT`（重新 inspect 后重试）、`FILE_EXISTS`（确认后带 `overwrite` 与 `expectedHash`）、`PATH_OUTSIDE_WORKSPACE`（改到工作区内）、`BRIDGE_UNAVAILABLE` / `NO_READY_SESSION`（检查 `npm run dev` 与标签页）、`VIEWPORT_3D_UNAVAILABLE`（浏览器模式与 3D 视口）。

## 客户端配置

```json
{
  "mcpServers": {
    "node-graph": {
      "command": "node-graph-mcp",
      "args": ["--workspace", "/absolute/path/to/project"]
    }
  }
}
```

用本地打包产物时：

```bash
npx --package=./node-graph-tool-0.1.0.tgz node-graph-cli capabilities
npx --package=./node-graph-tool-0.1.0.tgz node-graph-mcp --workspace .
```

完整参数、错误码与 Bridge 细节见 `docs/AGENT_API.md`。
