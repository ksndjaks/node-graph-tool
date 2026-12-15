import { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileImage,
  Play,
  Terminal,
  X,
} from 'lucide-react';
import { createAgentApi, type AgentOperation, type DiagramSpec, type NodeGraphAgentApi } from '../agent';
import { useFlowStore } from '../store';
import type { NoticeTone } from './TopToolbar';

export interface AgentApiModalProps {
  open: boolean;
  onClose: () => void;
  onNotice: (message: string, tone?: NoticeTone) => void;
}

type ExecutorMode = 'diagram' | 'operations';

const SAMPLE_DIAGRAM_JSON = JSON.stringify(
  {
    name: 'Agent 示例架构图',
    replaceExisting: true,
    autoLayout: false,
    nodes: [
      {
        id: 'client',
        type: 'core.shape.rect',
        title: 'Client App',
        position: { x: 80, y: 120 },
        width: 160,
        height: 84,
        customProps: { fillColor: '#eff6ff', strokeColor: '#2563eb', strokeWidth: 2 },
      },
      {
        id: 'gateway',
        type: 'core.shape.diamond',
        title: 'Auth?',
        position: { x: 340, y: 108 },
        width: 140,
        height: 108,
        rotation: 0,
        customProps: { fillColor: '#fef3c7', strokeColor: '#d97706', strokeWidth: 2 },
      },
      {
        id: 'service',
        type: 'core.shape.ellipse',
        title: 'API Service',
        position: { x: 580, y: 120 },
        width: 160,
        height: 84,
        customProps: { fillColor: '#ecfdf5', strokeColor: '#059669', strokeWidth: 2 },
      },
    ],
    edges: [
      {
        source: 'client',
        target: 'gateway',
        sourceHandle: 'out-right',
        targetHandle: 'in-left',
        label: 'HTTPS',
        pathStyle: 'bezier',
        arrowStyle: 'end',
      },
      {
        source: 'gateway',
        target: 'service',
        sourceHandle: 'out-right',
        targetHandle: 'in-left',
        label: 'Pass',
        pathStyle: 'smoothstep',
        arrowStyle: 'both',
        dashed: true,
      },
    ],
  },
  null,
  2,
);

const SAMPLE_OPERATIONS_JSON = JSON.stringify(
  [
    {
      op: 'addNode',
      node: {
        id: 'agent_note_node',
        type: 'core.shape.rect',
        position: { x: 240, y: 320 },
        width: 160,
        height: 80,
        rotation: 15,
        data: { title: 'Agent 新增节点', customProps: { fillColor: '#f5f3ff', strokeColor: '#7c3aed', strokeWidth: 2 } },
      },
    },
  ],
  null,
  2,
);

function getAgentApi(): NodeGraphAgentApi {
  if (typeof window !== 'undefined' && window.__NODE_GRAPH_AGENT__) {
    return window.__NODE_GRAPH_AGENT__;
  }
  return createAgentApi();
}

function triggerDownload(href: string, filename: string, revokeObjectUrl = false): void {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (revokeObjectUrl) URL.revokeObjectURL(href);
}

function sanitizeFilename(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'node-graph';
}

export function AgentApiModal({ open, onClose, onNotice }: AgentApiModalProps) {
  const documentRevision = useFlowStore((state) => state.documentRevision);
  const projectName = useFlowStore((state) => state.metadata.name);
  const [mode, setMode] = useState<ExecutorMode>('diagram');
  const [payloadDraft, setPayloadDraft] = useState(SAMPLE_DIAGRAM_JSON);
  const [resultText, setResultText] = useState('');
  const [copiedToken, setCopiedToken] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const bridge = typeof window !== 'undefined' ? window.__NODE_GRAPH_AGENT_BRIDGE__ : undefined;
  const baseName = sanitizeFilename(projectName);

  const handleModeSwitch = (nextMode: ExecutorMode) => {
    setMode(nextMode);
    setPayloadDraft(nextMode === 'diagram' ? SAMPLE_DIAGRAM_JSON : SAMPLE_OPERATIONS_JSON);
    setResultText('');
  };

  const handleExecuteJson = () => {
    try {
      const parsed = JSON.parse(payloadDraft) as unknown;
      const api = getAgentApi();
      const response = mode === 'diagram'
        ? api.buildDiagram(parsed as DiagramSpec)
        : api.applyOperations(
          Array.isArray(parsed)
            ? (parsed as AgentOperation[])
            : ((parsed as { operations?: AgentOperation[] })?.operations ?? []),
        );
      setResultText(JSON.stringify(response, null, 2));
      if (response.ok) {
        onNotice('Agent JSON 指令执行成功', 'success');
      } else {
        onNotice(response.error, 'error');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'JSON 解析失败';
      setResultText(JSON.stringify({ ok: false, code: 'INVALID_PAYLOAD', error: message }, null, 2));
      onNotice(message, 'error');
    }
  };

  const handleQueryCapabilities = () => {
    const response = getAgentApi().getCapabilities();
    setResultText(JSON.stringify(response, null, 2));
  };

  const handleQueryState = () => {
    const response = getAgentApi().getGraphSummary();
    setResultText(JSON.stringify(response, null, 2));
  };

  const handleExportJson = () => {
    const { json } = getAgentApi().exportFlowJson();
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    triggerDownload(url, `${baseName}.flow.json`, true);
    onNotice('已导出 .flow.json', 'success');
  };

  const handleExportSvg = () => {
    const { svg } = getAgentApi().exportSvg();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    triggerDownload(url, `${baseName}.svg`, true);
    onNotice('已导出矢量 SVG', 'success');
  };

  const handleExportPng = async (target: 'canvas2d' | 'viewport3d') => {
    setBusy(true);
    try {
      const result = await getAgentApi().capturePreviewPng({ target });
      setResultText(JSON.stringify({ ...result, dataUrl: result.ok ? '<dataUrl omitted>' : undefined }, null, 2));
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      triggerDownload(result.dataUrl, `${baseName}-${target === 'canvas2d' ? '2d' : '3d'}.png`);
      onNotice(`已导出 ${target === 'canvas2d' ? '2D' : '3D'} PNG`, 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCode = async () => {
    setBusy(true);
    try {
      const result = await getAgentApi().exportCode();
      setResultText(JSON.stringify(result, null, 2));
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      const ext = result.language === 'python' ? 'py' : 'txt';
      const url = URL.createObjectURL(new Blob([result.code], { type: 'text/plain;charset=utf-8' }));
      triggerDownload(url, `${baseName}.${ext}`, true);
      onNotice('已导出代码文件', 'success');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyToken = async () => {
    if (!bridge?.token || typeof navigator === 'undefined' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(bridge.token);
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px] dark:bg-slate-950/70"
      role="dialog"
      aria-modal="true"
      aria-labelledby="agent-api-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-700">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
              <Bot size={17} />
            </span>
            <div>
              <h3 id="agent-api-modal-title" className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                AI Agent API 与预览导出台
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                window.__NODE_GRAPH_AGENT__ · documentRevision #{documentRevision}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="关闭 Agent API 面板"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-[11px] dark:border-slate-700 dark:bg-slate-800/70">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                  <Terminal size={13} className="text-indigo-500 dark:text-indigo-400" />
                  本机 Dev Bridge 状态
                </span>
                {bridge ? (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    已就绪 ({bridge.basePath})
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                    静态 / 无 Bridge 模式
                  </span>
                )}
              </div>
              {bridge ? (
                <div className="mt-2 space-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900">
                    <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                      X-Agent-Token: {bridge.token.slice(0, 12)}…
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyToken()}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      {copiedToken ? <Check size={11} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={11} />}
                      {copiedToken ? '已复制' : '复制令牌'}
                    </button>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">
                    本机脚本可读取 <code className="rounded bg-slate-200/70 px-1 text-slate-800 dark:bg-slate-700 dark:text-slate-100">.agent-bridge.json</code> 调用 <code className="rounded bg-slate-200/70 px-1 text-slate-800 dark:bg-slate-700 dark:text-slate-100">GET /api/agent/sessions</code> 或 <code className="rounded bg-slate-200/70 px-1 text-slate-800 dark:bg-slate-700 dark:text-slate-100">POST /api/agent/diagram</code>。
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-[11px] leading-4 text-slate-600 dark:text-slate-300">
                  在 <code className="rounded bg-slate-200/70 px-1 text-slate-800 dark:bg-slate-700 dark:text-slate-100">npm run dev</code> 下自动启用本地 HTTP Bridge；无头环境也可运行 <code className="rounded bg-slate-200/70 px-1 text-slate-800 dark:bg-slate-700 dark:text-slate-100">npm run agent -- --help</code>。
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-[11px] dark:border-slate-700 dark:bg-slate-800/70">
              <div className="font-semibold text-slate-700 dark:text-slate-200">一键导出与预览抓取</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download size={12} />.flow.json
                </button>
                <button
                  type="button"
                  onClick={handleExportSvg}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FileCode2 size={12} />矢量 SVG
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleExportPng('canvas2d')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FileImage size={12} />2D PNG
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleExportPng('viewport3d')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FileImage size={12} />3D PNG
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleExportCode()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Code2 size={12} />扩展代码
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('diagram')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mode === 'diagram'
                      ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-900 dark:text-indigo-300'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  声明式成图 (buildDiagram)
                </button>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('operations')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    mode === 'operations'
                      ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-900 dark:text-indigo-300'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  增量批处理 (applyOperations)
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleQueryCapabilities}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  查询能力
                </button>
                <button
                  type="button"
                  onClick={handleQueryState}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  查询当前状态
                </button>
                <button
                  type="button"
                  onClick={handleExecuteJson}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  <Play size={11} />
                  执行 JSON
                </button>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <textarea
                value={payloadDraft}
                onChange={(event) => setPayloadDraft(event.target.value)}
                rows={13}
                spellCheck={false}
                className="w-full rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-5 text-slate-100 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700"
                aria-label="Agent JSON 请求体"
              />
              <pre className="max-h-[296px] overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-5 text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
                {resultText || '// 执行结果或能力/状态输出将显示在此处'}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
