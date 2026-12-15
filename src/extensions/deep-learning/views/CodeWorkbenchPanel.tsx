import { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor, loader, type OnChange } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  GitCompare,
  Lock,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useFlowStore } from '../../../core/store';
import { useThemeStore } from '../../../core/store/theme';
import type { ExtensionRenderContext } from '../../../core/types/extension';
import {
  applyGeneratedCode,
  applyManualEdit,
  generatePyTorchCode,
  getActiveCode,
  hasGraphDiverged,
  resyncFromGraph,
} from '../codegen';

const monacoGlobal = globalThis as typeof globalThis & {
  MonacoEnvironment?: {
    getWorker: () => Worker;
  };
};

if (typeof window !== 'undefined' && typeof Worker !== 'undefined' && !monacoGlobal.MonacoEnvironment) {
  monacoGlobal.MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };
}

loader.config({ monaco });

type WorkbenchViewMode = 'editor' | 'diff';

function buildPythonFilename(projectName: string): string {
  const sanitized = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${sanitized || 'custom_model'}.py`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below when clipboard API is blocked.
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  document.body.removeChild(textarea);
  return copied;
}

export function CodeWorkbenchPanel({ evaluation }: ExtensionRenderContext) {
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const itemNotes = useFlowStore((state) => state.itemNotes);
  const storeEvaluation = useFlowStore((state) => state.evaluation);
  const codeWorkspace = useFlowStore((state) => state.codeWorkspace);
  const projectName = useFlowStore((state) => state.metadata.name);
  const theme = useThemeStore((state) => state.theme);
  const isDark = theme === 'dark';

  const [viewMode, setViewMode] = useState<WorkbenchViewMode>('editor');
  const [confirmResyncOpen, setConfirmResyncOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeEvaluation = evaluation ?? storeEvaluation;

  const codegenResult = useMemo(
    () =>
      generatePyTorchCode({
        nodes,
        edges,
        itemNotes,
        evaluation: activeEvaluation,
      }),
    [nodes, edges, itemNotes, activeEvaluation],
  );

  const latestGeneratedCodeRef = useRef(codegenResult.code);
  latestGeneratedCodeRef.current = codegenResult.code;

  useEffect(() => {
    const currentWorkspace = useFlowStore.getState().codeWorkspace;
    const nextWorkspace = applyGeneratedCode(currentWorkspace, codegenResult.code);
    if (
      currentWorkspace
      && currentWorkspace.syncMode === nextWorkspace.syncMode
      && currentWorkspace.manualCode === nextWorkspace.manualCode
      && currentWorkspace.lastGeneratedCode === nextWorkspace.lastGeneratedCode
    ) {
      return;
    }
    useFlowStore.getState().setCodeWorkspace(nextWorkspace);
  }, [codegenResult.code, codeWorkspace]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!confirmResyncOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setConfirmResyncOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmResyncOpen]);

  const syncMode = codeWorkspace?.syncMode ?? 'auto';
  const isManual = syncMode === 'manual';
  const baselineCode = codeWorkspace?.lastGeneratedCode ?? codegenResult.code;
  const activeCode = getActiveCode(codeWorkspace, codegenResult.code);
  const diverged = hasGraphDiverged(codeWorkspace);

  const expectedCodeRef = useRef(activeCode);
  expectedCodeRef.current = activeCode;

  const handleEditorChange: OnChange = (nextValue, event) => {
    if (nextValue === undefined) return;
    if (event?.isFlush) return;
    const currentWorkspace = useFlowStore.getState().codeWorkspace;
    const currentActive = getActiveCode(currentWorkspace, latestGeneratedCodeRef.current);
    if (nextValue === expectedCodeRef.current || nextValue === currentActive) {
      return;
    }
    expectedCodeRef.current = nextValue;
    useFlowStore.getState().setCodeWorkspace(
      applyManualEdit(currentWorkspace, nextValue, latestGeneratedCodeRef.current),
    );
  };

  const handleConfirmResync = () => {
    const nextWorkspace = resyncFromGraph(latestGeneratedCodeRef.current);
    expectedCodeRef.current = nextWorkspace.lastGeneratedCode;
    useFlowStore.getState().setCodeWorkspace(nextWorkspace);
    setConfirmResyncOpen(false);
    setViewMode('editor');
  };

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(activeCode);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadPy = () => {
    const blob = new Blob([activeCode], { type: 'text/x-python;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildPythonFilename(projectName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const diagnostics = [...codegenResult.errors, ...codegenResult.warnings];

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-white transition-colors dark:bg-slate-900" data-dl-code-sync={syncMode}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-1.5 dark:border-slate-700/80 dark:bg-slate-950/60">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {isManual ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/60 dark:text-amber-300"
              data-testid="dl-sync-badge"
            >
              <Lock size={11} />
              Manual（已手动修改）
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-700/60 dark:bg-emerald-950/60 dark:text-emerald-300"
              data-testid="dl-sync-badge"
            >
              <Sparkles size={11} />
              Auto · 自动跟随图更新
            </span>
          )}

          {isManual ? (
            <span className="text-[11px] text-amber-700 dark:text-amber-300">
              已暂停自动覆盖，图改动不再覆写当前代码
            </span>
          ) : (
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              class {codegenResult.className} · {codegenResult.outputCount} 输出
            </span>
          )}

          {isManual && diverged ? (
            <button
              type="button"
              onClick={() => setViewMode('diff')}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-700/60 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/70"
            >
              <GitCompare size={11} />
              图与代码存在差异，查看 Diff
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setViewMode('editor')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors ${
                viewMode === 'editor'
                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              <Code2 size={12} />
              代码编辑
            </button>
            <button
              type="button"
              onClick={() => setViewMode('diff')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors ${
                viewMode === 'diff'
                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              <GitCompare size={12} />
              Diff 对比
            </button>
          </div>

          <button
            type="button"
            onClick={() => setConfirmResyncOpen(true)}
            disabled={!isManual}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              isManual
                ? 'cursor-pointer border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-700/60 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-900/70'
                : 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-500'
            }`}
            title={isManual ? '放弃手动修改并用当前图代码重新同步' : '当前已处于 Auto 模式'}
          >
            <RefreshCw size={12} />
            从图重新同步
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {copied ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={12} />}
            {copied ? '已复制' : '复制代码'}
          </button>

          <button
            type="button"
            onClick={handleDownloadPy}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <Download size={12} />
            导出 .py
          </button>
        </div>
      </div>

      {diagnostics.length > 0 ? (
        <div
          className={`flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-[11px] leading-4 ${
            codegenResult.errors.length > 0
              ? 'border-rose-200 bg-rose-50/80 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/60 dark:text-rose-300'
              : 'border-amber-200 bg-amber-50/80 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300'
          }`}
        >
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1 truncate" title={diagnostics.join(' | ')}>
            {diagnostics.join(' · ')}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        {viewMode === 'diff' ? (
          <DiffEditor
            height="100%"
            language="python"
            theme={isDark ? 'vs-dark' : 'vs'}
            original={baselineCode}
            modified={activeCode}
            loading={<div className="flex h-full items-center justify-center text-xs text-slate-500 dark:text-slate-400">正在加载 Diff 对比视图…</div>}
            options={{
              readOnly: true,
              renderSideBySide: true,
              minimap: { enabled: false },
              fontSize: 12.5,
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        ) : (
          <Editor
            height="100%"
            language="python"
            theme={isDark ? 'vs-dark' : 'vs'}
            value={activeCode}
            onChange={handleEditorChange}
            loading={<div className="flex h-full items-center justify-center text-xs text-slate-500 dark:text-slate-400">正在加载 PyTorch 代码编辑器…</div>}
            options={{
              minimap: { enabled: false },
              fontSize: 12.5,
              tabSize: 4,
              insertSpaces: true,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              wordWrap: 'off',
            }}
          />
        )}
      </div>

      {confirmResyncOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dl-resync-dialog-title"
          onClick={() => setConfirmResyncOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-700 dark:bg-slate-800"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/70 dark:text-amber-300">
                <AlertTriangle size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <h4 id="dl-resync-dialog-title" className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  确认从图重新同步？
                </h4>
                <p className="mt-1 text-[11px] leading-5 text-slate-600 dark:text-slate-300">
                  此操作将使用当前计算图最新生成的 PyTorch 代码覆盖您的手动修改，并重新切回 <span className="font-semibold text-slate-800 dark:text-slate-100">Auto</span> 自动同步模式。
                </p>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmResyncOpen(false)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmResync}
                className="cursor-pointer rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-amber-700"
              >
                确认覆盖并同步
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
