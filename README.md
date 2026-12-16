# Node Graph Tool

本地优先（Local-First）的可扩展节点式编排与深度学习可视化工作台。以**通用 2D 节点画布、结构化图形库、三维一体批注系统与 `.flow.json` 持久化**为核心底座，将**深度学习算子建模、静态维度/FLOPs 推导、PyTorch 代码工作台与 3D 张量视口**作为独立插件接入，并开放面向 AI Agent 的运行时 SDK、无头 CLI、本地开发服 HTTP Bridge 与**标准 stdio MCP Server**，支持打包为不依赖本仓库源码的独立 `node-graph-cli` / `node-graph-mcp` 分发包。

## 核心特性

- **通用 2D 编排与 draw.io 风格图形库**
  - 内置 22 类核心节点：流程节点（输入、处理步骤、条件分支、汇合、多端口、输出胶囊）、通用图形（矩形、椭圆、菱形、平行四边形、子流程、文档、指向气泡、纯文本、直线、单/双向箭头）、结构与媒体卡片（ER 实体表格、横/纵向泳道、安全图片粘贴/上传、多语言代码卡）以及可保存复用的自定义节点。
  - 支持任意角度旋转（`Shift` 15° 吸附）、自定义四边端口方向、4 种连线线型与箭头样式、显式拖入/拖出分组、6 向对齐 / 等距分布 / 等宽等高、Dagre 自动排版（`LR`/`TB`）及原子事务 Undo/Redo。
- **三维一体批注与深浅主题**
  - 画布 Markdown 便利贴、可折叠区域分组框、节点/连线级 Markdown 批注角标与悬停预览。
  - 内置亮/暗双主题。
- **支持插件扩展**
  - 可以按照自己需求制作插件来扩展功能
  - 本项目已内置深度学习扩展
- **深度学习扩展**
  - 13 个注册表驱动算子（`Input`、`Conv2d`、`MaxPool2d`、`AvgPool2d`、`BatchNorm2d`、`LayerNorm`、`ReLU`、`GELU`、`Add`、`Concat`、`Flatten`、`Linear`、`MultiheadAttention`），支持实时张量 Shape 标签、Params/FLOPs 汇总与维度冲突标红降级。
  - 离线 Monaco PyTorch 代码工作台：自动生成可运行 `nn.Module` 与批注注释，支持非破坏性 `Auto / Manual` 状态机、Diff 对比、二次确认同步与导出 `.py`。
  - 单 WebGL 上下文 3D 张量视口：非线性缩放、3D 弧形跳连、2D/3D 双向选中居中聚焦与高清 PNG 导出。
  - 内置 3 个开箱即用预设：基础 CNN、ResNet 残差块、微型 Transformer Encoder。
- **技术图模板、质量评分与自动修复（V2.5）**
  - 内置 7 套纯核心技术图模板：微服务架构、数据库 ER、网络拓扑、CI/CD 流水线、LLM 推理、Agent 多角色协作、RAG 检索增强；独立工厂返回全新副本，节点使用稳定语义 ID，可直接局部修改。
  - 5 套 profile 的确定性绘图评分（A–F 等级、透明扣分表），以及满足「分数不降、错误不增、重叠深度不增、至少一项严格改善」四条单调门槛的自动修复规划；支持锁定节点/分组与原地哈希守卫写回。
  - `example/llama-decode-flow` 提供可编辑的 `.spec.json` 与 `.flow.json` 基准，语义与拓扑和原 SVG 一致。
- **文件持久化与 AI Agent 开放接口**
  - 统一 `.flow.json` 无损导出/导入（含视口、三类批注、扩展状态与人工代码快照）及 `localStorage` 自动草稿恢复。
  - 提供浏览器 `window.__NODE_GRAPH_AGENT__`、纯 Node 无头 CLI 与 `npm run dev` 回环鉴权 HTTP Bridge，支持声明式绘图、矢量 SVG / PNG 预览与代码导出。
- **标准 MCP Server 与独立分发（V2.4+）**
  - `node-graph-mcp` 提供 10 个 stdio MCP 工具（能力查询、浏览器会话、建图/模板加载、分级查询、增量修改、布局体检、质量评分、自动修复、导出与校验），业务错误以 `isError: true` + `structuredContent.code` 返回，stdout 专用于 JSON-RPC。
  - 每个文件操作使用隔离 Store 与工作区路径沙箱，长驻进程不会串扰上一个项目的扩展、求值、历史或手工代码。
  - `node-graph-cli` / `node-graph-mcp` 用 esbuild 打包为单文件 ESM（仅外部化 `@resvg/resvg-js`），可生成仅含两个 bin 与文档的精简分发包，不携带 Three/Monaco/React/Vite。

## 使用示例
<table>
  <td align="center">
    <img src="./example/simple.png" width="100%" alt="简单示例">
    <sub>操作界面</sub>
  </td>
</table>

<table>
  <tr>
    <td align="center">
      <img src="./example/llama-decode-flow.svg" width="100%" alt="svg导出示例(llama.cpp中decode阶段的流程解析)">
      <sub>svg导出示例(llama.cpp中decode阶段的流程解析)</sub>
    </td>
    <td align="center">
      <img src="./example/Template.png" width="100%" alt="内置的基础CNN分类网络模板示例">
      <sub>内置的基础CNN分类网络模板示例</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="./example/3D.png" width="100%" alt="神经网络3D视图">
      <sub>神经网络3D视图</sub>
    </td>
    <td align="center">
      <img src="./example/pytorch-code.png" width="100%" alt="根据节点图自动生成的pytorch网络模型代码">
      <sub>根据节点图自动生成pytorch网络模型代码</sub>
    </td>
  </tr>
</table>

## 快速开始

环境要求：Node.js 20+（推荐 Node 20/24）与 npm。

```bash
# 1、克隆本仓库
git clone https://github.com/ksndjaks/node-graph-tool.git
cd node-graph-tool

# 2. 安装依赖
npm install

# 3. 启动开发服务（默认 http://localhost:5173）
npm run dev
```

### 常用命令

```bash
# 生产构建（含 TypeScript 严格校验）
npm run build

# 预览生产构建产物（默认 http://localhost:4173）
npx vite preview

# 运行单元测试（Vitest）
npm test

# 仅执行类型检查
npm run typecheck

# 打包独立 CLI / MCP 分发包（生成 dist-cli/、dist-package/ 与 .tgz）
npm run build:cli
npm run pack:cli

# 本地启动 stdio MCP Server（需先执行 build:cli）
npm run mcp
```

## AI Agent CLI 示例

无需启动浏览器即可直接通过无头 CLI 查询能力、渲染矢量 SVG 或导出 PyTorch 代码：

```bash
# 查看支持的节点、算子、预设与操作协议
npm run agent -- capabilities

# 列出 7 套核心技术图模板
npm run agent -- presets

# 从技术图模板建图并评分
npm run agent -- build --preset preset-rag-pipeline --out rag.flow.json --svg rag.svg
npm run agent -- score --in rag.flow.json --profile flowchart --min-score 88

# 预演并实际修复布局（原地写回默认带哈希守卫）
npm run agent -- auto-fix --in rag.flow.json --dry-run
npm run agent -- auto-fix --in rag.flow.json

# 将内置 ResNet 预设渲染为矢量 SVG
npm run agent -- render-svg --preset preset-resnet-block --out preview.svg

# 导出内置 ResNet 预设的 PyTorch 脚本
npm run agent -- export-py --preset preset-resnet-block --out model.py
```

更多声明式绘图、批量事务与本地 HTTP Bridge 用法请参考 [docs/AGENT_API.md](docs/AGENT_API.md)。

## MCP Server（stdio）

打包后可执行 `node-graph-mcp --workspace <dir>` 启动标准 stdio MCP Server，`stdout` 专用于 JSON-RPC，日志全部走 `stderr`。MCP 客户端配置：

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

10 个工具：`get_capabilities`、`list_browser_sessions`、`build_diagram`、`inspect_graph`、`apply_operations`、`lint_layout`、`score_layout`、`auto_fix_layout`、`export_artifact`、`validate_file`。评分与修复工具的配置字段位于 Schema 顶层（`profile`、`weights`、`maxIterations` 默认 6 / 上限 20、`includeOperations`、`includeDiagnostics`、`allowResize` 等），不是嵌套的 `options` / `scoreOptions`。`file` / `browser` 双模式、错误码、PNG `image` 内容块、工作区沙箱与 `npx --package=...` 用法见 [docs/AGENT_API.md](docs/AGENT_API.md)。

## 目录结构

```text
├── src/
│   ├── core/                     # 纯通用编排核心（零外部领域依赖）
│   │   ├── agent/                # Agent SDK、无头 SVG 导出器与本地 HTTP Bridge
│   │   ├── annotations/          # 便利贴、分组框与节点/连线 Markdown 批注
│   │   ├── components/           # 2D 画布、节点/连线、节点库、工具栏与检查器
│   │   ├── engine/               # DAG 拓扑/成环检测、旋转与端口几何、Dagre 布局
│   │   ├── registry/             # 内置节点库、自定义模板与扩展注册表
│   │   ├── store/                # Zustand 单一数据源、事务历史、持久化与主题
│   │   └── types/                # Graph IR、.flow.json 协议与 FlowExtension 接口
│   └── extensions/
│       └── deep-learning/        # 深度学习插件（算子、推导引擎、PyTorch 生成、3D 视口、预设）
├── src/mcp/                      # 标准 stdio MCP Server（8 工具、错误协议与本地 Bridge 客户端）
├── scripts/
│   ├── agent-cli.ts              # 无头 CLI 业务实现（V2.3 全部命令）
│   ├── bin-cli.ts / bin-mcp.ts   # 可执行薄入口（无路径判断，符号链接与打包产物均可用）
│   └── build-cli.mjs             # esbuild 独立分发打包（dist-cli/ 与 dist-package/）
├── SKILL.md                      # Agent 技能说明（工具选型、闭环、冲突恢复）
└── docs/AGENT_API.md             # AI Agent 开放接口详细文档（SDK / Bridge / CLI / MCP）
```

## 技术栈

React 18 · TypeScript (strict) · Vite · Tailwind CSS · Zustand · `@xyflow/react` · `@dagrejs/dagre` · `@monaco-editor/react` · Three.js / `@react-three/fiber` / `@react-three/drei` · Vitest
