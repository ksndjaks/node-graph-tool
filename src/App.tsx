import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react';
import { FlowCanvas } from './core/components/FlowCanvas';
import { InspectorPanel } from './core/components/InspectorPanel';
import { NodePalette } from './core/components/NodePalette';
import { StatusBar } from './core/components/StatusBar';
import { TopToolbar, downloadFlowProject, type NoticeTone } from './core/components/TopToolbar';
import { runExtensionPipeline } from './core/engine/pipeline';
import { extensionRegistry } from './core/registry';
import { useFlowStore } from './core/store';
import { loadDraft } from './core/store/persistence';
import type { ExtensionPanelDefinition, ExtensionRenderContext } from './core/types';

interface ToastState {
  id: number;
  message: string;
  tone: NoticeTone;
}

interface RegisteredPanel {
  key: string;
  panel: ExtensionPanelDefinition;
}

function AdditionalPanel({
  panel,
  context,
  fillHeight = false,
  preserveMounted = false,
  open: controlledOpen,
  onToggle,
}: {
  panel: ExtensionPanelDefinition;
  context: ExtensionRenderContext;
  fillHeight?: boolean;
  preserveMounted?: boolean;
  open?: boolean;
  onToggle?: () => void;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(true);
  const open = controlledOpen ?? uncontrolledOpen;
  const handleToggle = onToggle ?? (() => setUncontrolledOpen((current) => !current));

  return (
    <section
      className={`overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-slate-700/80 dark:bg-slate-900 ${
        fillHeight && open ? 'flex min-h-0 flex-1 flex-col' : 'shrink-0'
      }`}
    >
      <button
        type="button"
        className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-400 dark:text-slate-200 dark:hover:bg-slate-800"
        aria-expanded={open}
        onClick={handleToggle}
      >
        <span className="truncate">{panel.title}</span>
        {open ? (
          <ChevronDown size={14} className="shrink-0 text-slate-400 dark:text-slate-400" />
        ) : (
          <ChevronRight size={14} className="shrink-0 text-slate-400 dark:text-slate-400" />
        )}
      </button>
      {open || preserveMounted ? (
        <div
          hidden={!open}
          aria-hidden={!open}
          className={`border-t border-slate-100 dark:border-slate-700/80 ${
            !open
              ? 'hidden'
              : fillHeight
                ? 'min-h-0 flex-1 overflow-hidden p-0'
                : 'max-h-56 overflow-auto px-3 py-2.5'
          }`}
        >
          {panel.render(context)}
        </div>
      ) : null}
    </section>
  );
}

const RIGHT_DOCK_DEFAULT_WIDTH = 360;
const RIGHT_DOCK_MIN_WIDTH = 280;

function clampRightDockWidth(width: number): number {
  const maxWidth = typeof window === 'undefined'
    ? 760
    : Math.max(RIGHT_DOCK_MIN_WIDTH, Math.floor(window.innerWidth * 0.52));
  return Math.min(maxWidth, Math.max(RIGHT_DOCK_MIN_WIDTH, width));
}

function RightUnifiedDock({
  rightPanels,
  context,
}: {
  rightPanels: RegisteredPanel[];
  context: ExtensionRenderContext;
}) {
  const [width, setWidth] = useState(() => clampRightDockWidth(RIGHT_DOCK_DEFAULT_WIDTH));
  const [dockOpen, setDockOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<string>('inspector');
  const dragCleanUpRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const handleWindowResize = () => {
      setWidth((current) => clampRightDockWidth(current));
    };
    window.addEventListener('resize', handleWindowResize);
    return () => {
      window.removeEventListener('resize', handleWindowResize);
      dragCleanUpRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'inspector') return;
    if (!rightPanels.some((entry) => entry.key === activeTab)) {
      setActiveTab('inspector');
    }
  }, [activeTab, rightPanels]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dockOpen) return;
    event.preventDefault();
    dragCleanUpRef.current?.();
    const startX = event.clientX;
    const startWidth = width;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ew-resize';

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaX = startX - moveEvent.clientX;
      setWidth(clampRightDockWidth(startWidth + deltaX));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      dragCleanUpRef.current = null;
    };

    dragCleanUpRef.current = cleanup;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const tabs = [
    { id: 'inspector', label: '检查器' },
    ...rightPanels.map(({ key, panel }) => ({ id: key, label: panel.title })),
  ];

  return (
    <aside
      className="flex min-h-0 shrink-0 flex-row border-l border-slate-200 bg-white transition-colors dark:border-slate-700/80 dark:bg-slate-900"
      style={{ width: dockOpen ? `${width}px` : '44px' }}
      aria-label="右侧停靠工作区"
    >
      {dockOpen ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧停靠区宽度"
          aria-valuemin={RIGHT_DOCK_MIN_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              setWidth((current) => clampRightDockWidth(current + 24));
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              setWidth((current) => clampRightDockWidth(current - 24));
            }
          }}
          className="group flex w-2 shrink-0 cursor-ew-resize items-center justify-center bg-slate-50 transition-colors hover:bg-indigo-50 dark:bg-slate-950/60 dark:hover:bg-indigo-950/60"
          title="左右拖拽调整右侧停靠区宽度"
        >
          <span className="h-10 w-0.5 rounded-full bg-slate-300 transition-colors group-hover:bg-indigo-400 dark:bg-slate-600" />
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {dockOpen ? (
          <div
            className="flex h-11 shrink-0 items-center gap-1 border-b border-slate-200 bg-slate-50/80 px-2 dark:border-slate-700/80 dark:bg-slate-950/50"
            role="tablist"
            aria-label="右侧停靠标签页"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id)}
                    className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-indigo-300 dark:ring-slate-700'
                        : 'text-slate-600 hover:bg-white/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setDockOpen(false)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              title="收起右侧停靠区"
              aria-label="收起右侧停靠区"
            >
              <PanelRightClose size={14} />
            </button>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center py-2">
            <button
              type="button"
              onClick={() => setDockOpen(true)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-300"
              title="展开右侧停靠区"
              aria-label="展开右侧停靠区"
            >
              <PanelRightOpen size={15} />
            </button>
            <div className="mt-3 flex flex-col items-center gap-2">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setDockOpen(true);
                  }}
                  title={tab.label}
                  className={`flex h-7 w-7 items-center justify-center rounded-md text-[11px] font-semibold transition-colors ${
                    activeTab === tab.id
                      ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                      : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  <ChevronLeft size={13} />
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          hidden={!dockOpen}
          aria-hidden={!dockOpen}
          className={dockOpen ? 'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : 'hidden'}
        >
          <div
            hidden={activeTab !== 'inspector'}
            aria-hidden={activeTab !== 'inspector'}
            className={
              activeTab === 'inspector'
                ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden [&>aside]:!w-full [&>aside]:xl:!w-full [&>aside]:!border-l-0 [&>aside]:min-w-0 [&>aside]:flex-1 [&>aside]:min-h-0 [&>aside]:h-full'
                : 'hidden'
            }
          >
            <InspectorPanel />
          </div>

          {rightPanels.map(({ key, panel }) => {
            const visible = dockOpen && activeTab === key;
            return (
              <div
                key={key}
                hidden={!visible}
                aria-hidden={!visible}
                className={visible ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : 'hidden'}
              >
                {panel.render(context)}
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

function LeftSideAdditionalPanels({
  panels,
  context,
}: {
  panels: RegisteredPanel[];
  context: ExtensionRenderContext;
}) {
  if (panels.length === 0) return null;

  return (
    <aside
      className="flex min-h-0 w-64 shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain border-r border-slate-200 bg-slate-50 p-2 dark:border-slate-700/80 dark:bg-slate-900"
      aria-label="左侧扩展面板"
    >
      {panels.map(({ key, panel }) => (
        <AdditionalPanel key={key} panel={panel} context={context} />
      ))}
    </aside>
  );
}

const BOTTOM_PANEL_DEFAULT_HEIGHT = 320;
const BOTTOM_PANEL_MIN_HEIGHT = 180;

function clampBottomPanelHeight(height: number): number {
  const maxHeight = typeof window === 'undefined'
    ? 600
    : Math.max(BOTTOM_PANEL_MIN_HEIGHT, Math.floor(window.innerHeight * 0.7));
  return Math.min(maxHeight, Math.max(BOTTOM_PANEL_MIN_HEIGHT, height));
}

function BottomAdditionalPanels({ panels, context }: { panels: RegisteredPanel[]; context: ExtensionRenderContext }) {
  const [height, setHeight] = useState(() => clampBottomPanelHeight(BOTTOM_PANEL_DEFAULT_HEIGHT));
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const dragCleanUpRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const handleWindowResize = () => {
      setHeight((current) => clampBottomPanelHeight(current));
    };
    window.addEventListener('resize', handleWindowResize);
    return () => {
      window.removeEventListener('resize', handleWindowResize);
      dragCleanUpRef.current?.();
    };
  }, []);

  if (panels.length === 0) return null;

  const anyOpen = panels.some(({ key }) => Boolean(expandedMap[key]));

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!anyOpen) return;
    event.preventDefault();
    dragCleanUpRef.current?.();
    const startY = event.clientY;
    const startHeight = height;
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ns-resize';

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY;
      setHeight(clampBottomPanelHeight(startHeight + deltaY));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      dragCleanUpRef.current = null;
    };

    dragCleanUpRef.current = cleanup;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  return (
    <div
      className="relative flex shrink-0 flex-col border-t border-slate-200 bg-slate-50 transition-colors dark:border-slate-700/80 dark:bg-slate-900"
      style={anyOpen ? { height: `${height}px` } : undefined}
      aria-label="底部扩展面板"
    >
      {anyOpen ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整底部扩展面板高度"
          aria-valuemin={BOTTOM_PANEL_MIN_HEIGHT}
          aria-valuenow={height}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setHeight((current) => clampBottomPanelHeight(current + 24));
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              setHeight((current) => clampBottomPanelHeight(current - 24));
            }
          }}
          className="group flex h-2.5 w-full shrink-0 cursor-ns-resize items-center justify-center transition-colors hover:bg-indigo-50 dark:hover:bg-indigo-950/60"
          title="上下拖拽调整底部工作台高度"
        >
          <span className="h-0.5 w-10 rounded-full bg-slate-300 transition-colors group-hover:bg-indigo-400 dark:bg-slate-600" />
        </div>
      ) : null}
      <div className={`flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 ${anyOpen ? 'pb-2' : 'py-1.5'}`}>
        {panels.map(({ key, panel }) => (
          <AdditionalPanel
            key={key}
            panel={panel}
            context={context}
            fillHeight
            preserveMounted
            open={Boolean(expandedMap[key])}
            onToggle={() => setExpandedMap((current) => ({ ...current, [key]: !current[key] }))}
          />
        ))}
      </div>
    </div>
  );
}

function Workspace() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const extensionData = useFlowStore((state) => state.extensionData);
  const enabledExtensions = useFlowStore((state) => state.metadata.enabledExtensions);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const evaluation = useFlowStore((state) => state.evaluation);

  const showToast = useCallback((message: string, tone: NoticeTone = 'info') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, tone });
    toastTimer.current = setTimeout(() => setToast(null), tone === 'error' ? 6000 : 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    const draft = loadDraft();
    showToast(draft ? '已恢复本地草稿' : '草稿自动保存已开启', draft ? 'success' : 'info');
  }, [showToast]);

  const enabledExtensionList = useMemo(
    () => extensionRegistry.list().filter((extension) => enabledExtensions.includes(extension.id)),
    [enabledExtensions, extensionRevision],
  );

  const extensionContext = useMemo<ExtensionRenderContext>(
    () => ({ extensionData, evaluation }),
    [extensionData, evaluation],
  );

  const panelGroups = useMemo(() => {
    const groups: Record<'left' | 'right' | 'bottom', RegisteredPanel[]> = {
      left: [],
      right: [],
      bottom: [],
    };
    for (const extension of enabledExtensionList) {
      for (const panel of extension.additionalPanels ?? []) {
        const position = panel.position ?? 'bottom';
        groups[position].push({ key: `${extension.id}:${panel.id}`, panel });
      }
    }
    for (const position of ['left', 'right', 'bottom'] as const) {
      groups[position].sort((a, b) => (a.panel.order ?? 0) - (b.panel.order ?? 0));
    }
    return groups;
  }, [enabledExtensionList]);

  useEffect(() => {
    let cancelled = false;
    if (enabledExtensionList.length === 0) {
      useFlowStore.getState().setEvaluation(undefined);
      return;
    }

    const graph = { nodes, edges };
    const data = extensionData;
    void runExtensionPipeline(graph, enabledExtensionList, data).then(
      (result) => {
        if (!cancelled) useFlowStore.getState().setEvaluation(result);
      },
      (error) => {
        if (cancelled) return;
        useFlowStore.getState().setEvaluation(undefined);
        showToast(error instanceof Error ? error.message : '扩展求值失败', 'error');
      },
    );

    return () => {
      cancelled = true;
    };
  }, [nodes, edges, extensionData, enabledExtensionList, showToast]);

  const handleExport = useCallback(() => {
    try {
      downloadFlowProject();
      showToast('项目已导出为 .flow.json', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出失败', 'error');
    }
  }, [showToast]);

  const ToastIcon = toast?.tone === 'success' ? CheckCircle2 : toast?.tone === 'error' ? AlertCircle : Info;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-100 font-sans text-slate-900 antialiased transition-colors dark:bg-slate-950 dark:text-slate-100">
      <TopToolbar onExport={handleExport} onNotice={showToast} />
      <div className="flex min-h-0 flex-1">
        <NodePalette />
        <LeftSideAdditionalPanels panels={panelGroups.left} context={extensionContext} />
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <FlowCanvas onExport={handleExport} onNotice={showToast} />
          </div>
          <BottomAdditionalPanels panels={panelGroups.bottom} context={extensionContext} />
        </main>
        <RightUnifiedDock rightPanels={panelGroups.right} context={extensionContext} />
      </div>
      <StatusBar />

      {toast ? (
        <div
          key={toast.id}
          role="status"
          className={`fixed bottom-12 right-4 z-50 flex max-w-[min(420px,calc(100vw-2rem))] items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs shadow-xl shadow-slate-900/10 ${
            toast.tone === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-200'
              : toast.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/90 dark:text-rose-200'
                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
          }`}
        >
          <ToastIcon size={16} className="mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap leading-5">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 rounded p-0.5 opacity-60 transition-opacity hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
            aria-label="关闭提示"
          >
            <X size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Workspace />
    </ReactFlowProvider>
  );
}
