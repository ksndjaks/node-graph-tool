import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useReactFlow, type ReactFlowInstance } from '@xyflow/react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  ArrowDownUp,
  ArrowLeftRight,
  Bot,
  BoxSelect,
  ChevronDown,
  Download,
  FileCode2,
  FilePlus2,
  LayoutGrid,
  Moon,
  MoreHorizontal,
  MoveHorizontal,
  MoveVertical,
  Puzzle,
  Redo2,
  Sparkles,
  SquareDashed,
  StickyNote,
  Sun,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { exportGraphToSvg } from '../agent';
import { CORE_TECHNICAL_PRESETS, type CorePresetDefinition } from '../presets';
import { extensionRegistry } from '../registry';
import { useFlowStore } from '../store';
import { serializeFlowProject } from '../store/persistence';
import { useThemeStore } from '../store/theme';
import type { AlignMode, ExtensionPreset, Point } from '../types';
import { AgentApiModal } from './AgentApiModal';
import { createPaletteItem, type PaletteItem } from './NodePalette';

export type NoticeTone = 'info' | 'success' | 'error';

export interface TopToolbarProps {
  onExport: () => void;
  onNotice: (message: string, tone?: NoticeTone) => void;
}

function ToolbarButton({
  label,
  onClick,
  disabled,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 motion-reduce:transition-none ${
        active
          ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
      }`}
    >
      {children}
    </button>
  );
}

function viewportCenterPosition(screenToFlowPosition: ReactFlowInstance['screenToFlowPosition']): Point {
  const canvas = document.querySelector<HTMLElement>('.react-flow');
  const rect = canvas?.getBoundingClientRect();
  const screenPoint = rect
    ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const point = screenToFlowPosition(screenPoint);
  return { x: point.x - 90, y: point.y - 60 };
}

export function downloadFlowProject(): void {
  const state = useFlowStore.getState();
  const project = state.exportProject();
  const json = serializeFlowProject(project);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeName = project.metadata.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'node-graph';
  anchor.href = url;
  anchor.download = `${safeName}.flow.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function downloadSvgProject(): void {
  const state = useFlowStore.getState();
  const { svg } = exportGraphToSvg({
    nodes: state.nodes,
    edges: state.edges,
    stickyNotes: state.stickyNotes,
    groups: state.groups,
    itemNotes: state.itemNotes,
    evaluation: state.evaluation,
  });
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeName = state.metadata.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'node-graph';
  anchor.href = url;
  anchor.download = `${safeName}.svg`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

const ALIGN_ACTIONS: Array<{ mode: AlignMode; label: string; icon: typeof AlignStartVertical }> = [
  { mode: 'left', label: '左对齐', icon: AlignStartVertical },
  { mode: 'center-x', label: '水平居中', icon: AlignCenterVertical },
  { mode: 'right', label: '右对齐', icon: AlignEndVertical },
  { mode: 'top', label: '顶对齐', icon: AlignStartHorizontal },
  { mode: 'center-y', label: '垂直居中', icon: AlignCenterHorizontal },
  { mode: 'bottom', label: '底对齐', icon: AlignEndHorizontal },
];

export function TopToolbar({ onExport, onNotice }: TopToolbarProps) {
  const { screenToFlowPosition } = useReactFlow();
  const metadata = useFlowStore((state) => state.metadata);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const canUndo = useFlowStore((state) => state.undoStack.length > 0);
  const canRedo = useFlowStore((state) => state.redoStack.length > 0);
  const selectedNodeCount = useFlowStore((state) => state.selection.nodeIds.length);
  const selectedStickyCount = useFlowStore((state) => state.selection.stickyIds.length);
  const theme = useThemeStore((state) => state.theme);
  const toggleTheme = useThemeStore((state) => state.toggleTheme);

  const [nameDraft, setNameDraft] = useState(metadata.name);
  const [layoutDirection, setLayoutDirection] = useState<'LR' | 'TB'>('LR');
  const [alignPanelOpen, setAlignPanelOpen] = useState(false);
  const [extensionPanelOpen, setExtensionPanelOpen] = useState(false);
  const [presetPanelOpen, setPresetPanelOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const alignMenuRef = useRef<HTMLDivElement>(null);
  const dropdownGroupRef = useRef<HTMLDivElement>(null);

  useEffect(() => setNameDraft(metadata.name), [metadata.name]);

  useEffect(() => {
    if (!extensionPanelOpen && !presetPanelOpen && !alignPanelOpen && !moreMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!dropdownGroupRef.current?.contains(target)) {
        setExtensionPanelOpen(false);
        setPresetPanelOpen(false);
        setMoreMenuOpen(false);
      }
      if (!alignMenuRef.current?.contains(target)) {
        setAlignPanelOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExtensionPanelOpen(false);
        setPresetPanelOpen(false);
        setAlignPanelOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [extensionPanelOpen, presetPanelOpen, alignPanelOpen, moreMenuOpen]);

  const commitProjectName = () => {
    const nextName = nameDraft.trim();
    if (nextName && nextName !== metadata.name) useFlowStore.getState().setMetadata({ name: nextName });
    if (!nextName) setNameDraft(metadata.name);
  };

  const handleExport = () => {
    onExport();
  };

  const handleExportSvg = () => {
    setMoreMenuOpen(false);
    try {
      downloadSvgProject();
      onNotice('已导出矢量 SVG', 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'SVG 导出失败', 'error');
    }
  };

  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const json = await file.text();
      const result = useFlowStore.getState().importProjectFromJson(json);
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已导入 ${file.name}`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '导入失败', 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const addItem = (item: PaletteItem) => {
    createPaletteItem(item, viewportCenterPosition(screenToFlowPosition));
  };

  const createGroupFromSelection = () => {
    const state = useFlowStore.getState();
    const groupId = state.createGroupFromSelection();
    onNotice(groupId ? '已将选中对象创建为分组' : '请先选择至少两个节点或便利贴', groupId ? 'success' : 'info');
  };

  const selectedTransformCount = selectedNodeCount + selectedStickyCount;

  const registeredExtensions = useMemo(
    () => extensionRegistry.list(),
    [extensionRevision],
  );
  const availablePresets = useMemo(
    () => registeredExtensions.flatMap((extension) => (extension.presets ?? []).map((preset) => ({
      extensionId: extension.id,
      extensionName: extension.name,
      preset,
    }))),
    [registeredExtensions],
  );
  const pureGenericMode = metadata.enabledExtensions.length === 0;

  const handleLoadPreset = (preset: ExtensionPreset) => {
    setPresetPanelOpen(false);
    try {
      const result = useFlowStore.getState().importProject(preset.create());
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已加载预设「${preset.name}」`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '加载预设失败', 'error');
    }
  };

  const handleLoadCorePreset = (preset: CorePresetDefinition) => {
    setPresetPanelOpen(false);
    try {
      const result = useFlowStore.getState().importProject(preset.create());
      if (!result.ok) {
        onNotice(result.error, 'error');
        return;
      }
      onNotice(`已加载技术图模板「${preset.name}」`, 'success');
    } catch (error) {
      onNotice(error instanceof Error ? error.message : '加载模板失败', 'error');
    }
  };

  return (
    <>
      <header className="relative z-20 flex h-13 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 shadow-sm transition-colors dark:border-slate-700/80 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-2 pr-1">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <BoxSelect size={17} strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <label htmlFor="project-name" className="sr-only">项目名称</label>
            <input
              id="project-name"
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              onBlur={commitProjectName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitProjectName();
                if (event.key === 'Escape') setNameDraft(metadata.name);
              }}
              className="w-36 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[13px] font-semibold text-slate-800 outline-none transition-colors hover:border-slate-200 focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/10 dark:text-slate-100 dark:hover:border-slate-700 dark:focus:border-indigo-500 dark:focus:bg-slate-800"
              aria-label="项目名称"
            />
          </div>
        </div>

        <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />

        <div className="flex items-center gap-0.5">
          <ToolbarButton label="新建项目" onClick={() => {
            if (!window.confirm('新建项目将清空当前画布。请确认已导出需要保留的内容。')) return;
            useFlowStore.getState().newProject();
            onNotice('已创建新项目', 'success');
          }}>
            <FilePlus2 size={14} />
            <span className="hidden sm:inline">新建</span>
          </ToolbarButton>
          <ToolbarButton label="导入 .flow.json" onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} />
            <span className="hidden sm:inline">导入</span>
          </ToolbarButton>
          <ToolbarButton label="导出 .flow.json（Ctrl/Cmd+S）" onClick={handleExport}>
            <Download size={14} />
            <span className="hidden sm:inline">导出</span>
          </ToolbarButton>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.flow.json,application/json"
            className="hidden"
            onChange={(event) => void handleImport(event.target.files?.[0])}
          />
        </div>

        <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />

        <div className="flex items-center gap-0.5">
          <ToolbarButton label="撤销（Ctrl/Cmd+Z）" onClick={() => useFlowStore.getState().undo()} disabled={!canUndo}>
            <Undo2 size={14} />
          </ToolbarButton>
          <ToolbarButton label="重做（Ctrl/Cmd+Shift+Z）" onClick={() => useFlowStore.getState().redo()} disabled={!canRedo}>
            <Redo2 size={14} />
          </ToolbarButton>
          <ToolbarButton
            label={`切换 Dagre 排版方向（当前：${layoutDirection === 'LR' ? '从左到右 LR' : '从上到下 TB'}）`}
            onClick={() => setLayoutDirection((current) => (current === 'LR' ? 'TB' : 'LR'))}
          >
            {layoutDirection === 'LR' ? <ArrowLeftRight size={13} /> : <ArrowDownUp size={13} />}
            <span className="text-[11px] font-semibold">{layoutDirection}</span>
          </ToolbarButton>
          <ToolbarButton label={`Dagre 一键排版（${layoutDirection}）`} onClick={() => {
            useFlowStore.getState().applyAutoLayout({ direction: layoutDirection });
            onNotice(`已按 Dagre (${layoutDirection}) 自动排版`, 'success');
          }}>
            <LayoutGrid size={14} />
            <span className="hidden xl:inline">排版</span>
          </ToolbarButton>

          <div ref={alignMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setAlignPanelOpen((open) => !open)}
              className={`flex h-8 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                alignPanelOpen
                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
              aria-expanded={alignPanelOpen}
              title="对齐、等距分布与等尺寸排版工具"
            >
              <AlignCenterVertical size={14} />
              <span className="hidden lg:inline">对齐</span>
              <ChevronDown size={11} />
            </button>

            {alignPanelOpen ? (
              <div className="absolute left-0 top-10 z-30 w-64 rounded-xl border border-slate-200 bg-white p-3 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-800 dark:shadow-black/40">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    对齐与分布（已选 {selectedTransformCount} 项）
                  </span>
                  <button
                    type="button"
                    onClick={() => setAlignPanelOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"
                    aria-label="关闭对齐面板"
                  >
                    <X size={12} />
                  </button>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-1">
                  {ALIGN_ACTIONS.map(({ mode, label, icon: Icon }) => (
                    <button
                      key={mode}
                      type="button"
                      disabled={selectedTransformCount < 2}
                      onClick={() => useFlowStore.getState().alignSelectedItems(mode)}
                      className="flex flex-col items-center gap-1 rounded-lg border border-slate-200/80 px-1.5 py-2 text-[11px] text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                      title={label}
                    >
                      <Icon size={14} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1 border-t border-slate-100 pt-2 dark:border-slate-700">
                  <button
                    type="button"
                    disabled={selectedTransformCount < 3}
                    onClick={() => useFlowStore.getState().distributeSelectedItems('x')}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-200/80 px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                    title="水平等距分布（需至少 3 项）"
                  >
                    <AlignHorizontalDistributeCenter size={13} />
                    水平等距
                  </button>
                  <button
                    type="button"
                    disabled={selectedTransformCount < 3}
                    onClick={() => useFlowStore.getState().distributeSelectedItems('y')}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-200/80 px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                    title="垂直等距分布（需至少 3 项）"
                  >
                    <AlignVerticalDistributeCenter size={13} />
                    垂直等距
                  </button>
                  <button
                    type="button"
                    disabled={selectedTransformCount < 2}
                    onClick={() => useFlowStore.getState().matchSelectedSize('width')}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-200/80 px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                    title="等宽（按首选项宽度）"
                  >
                    <MoveHorizontal size={13} />
                    等宽
                  </button>
                  <button
                    type="button"
                    disabled={selectedTransformCount < 2}
                    onClick={() => useFlowStore.getState().matchSelectedSize('height')}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-200/80 px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                    title="等高（按首选项高度）"
                  >
                    <MoveVertical size={13} />
                    等高
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />

        <div className="flex items-center gap-0.5">
          <ToolbarButton label="添加便利贴" onClick={() => addItem({ kind: 'sticky', label: '便利贴' })}>
            <StickyNote size={14} />
            <span className="hidden 2xl:inline">便利贴</span>
          </ToolbarButton>
          <ToolbarButton label="添加分组框" onClick={() => addItem({ kind: 'group', label: '分组框' })}>
            <SquareDashed size={14} />
            <span className="hidden 2xl:inline">分组</span>
          </ToolbarButton>
          <ToolbarButton
            label="框选成组"
            onClick={createGroupFromSelection}
            disabled={selectedTransformCount < 2}
          >
            <BoxSelect size={14} />
            <span className="hidden xl:inline">成组</span>
          </ToolbarButton>
        </div>

        <div ref={dropdownGroupRef} className="ml-auto flex items-center gap-2">
          <span className={`hidden rounded-full px-2.5 py-1 text-[11px] font-medium 2xl:inline-flex ${
            pureGenericMode
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
              : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
          }`}>
            {pureGenericMode ? '纯通用模式' : `已启用 ${metadata.enabledExtensions.length} 个扩展`}
          </span>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setPresetPanelOpen((open) => !open);
                setExtensionPanelOpen(false);
                setMoreMenuOpen(false);
              }}
              className={`flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${
                presetPanelOpen
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
              aria-expanded={presetPanelOpen}
            >
              <Sparkles size={14} />
              预设模板
              <ChevronDown size={12} className={presetPanelOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </button>

            {presetPanelOpen ? (
              <div className="absolute right-0 top-10 w-96 rounded-xl border border-slate-200 bg-white p-3 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-800 dark:shadow-black/40">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">预设模板</h3>
                  <button
                    type="button"
                    onClick={() => setPresetPanelOpen(false)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                    aria-label="关闭预设模板菜单"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] leading-4 text-slate-600 dark:bg-slate-900/70 dark:text-slate-300">
                  技术图模板只使用核心节点；深度学习模板会按需启用对应扩展。
                </div>
                <div className="mt-2 max-h-80 space-y-3 overflow-y-auto pr-0.5">
                  <section>
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      <span className="flex items-center gap-1.5"><LayoutGrid size={12} />技术图模板</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                        {CORE_TECHNICAL_PRESETS.length}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {CORE_TECHNICAL_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleLoadCorePreset(preset)}
                          className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200/80 px-2.5 py-2 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/50 dark:border-slate-700 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/50"
                        >
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                            <LayoutGrid size={13} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span className="truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">{preset.name}</span>
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                {preset.category}
                              </span>
                            </span>
                            <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-slate-400">{preset.description}</span>
                            <span className="mt-0.5 block text-[11px] leading-4 text-indigo-600 dark:text-indigo-300">推荐评分档：{preset.recommendedProfile}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                  <section>
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      <span className="flex items-center gap-1.5"><Puzzle size={12} />深度学习扩展</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                        {availablePresets.length}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {availablePresets.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
                          暂无可用扩展预设
                        </div>
                      ) : availablePresets.map(({ extensionId, extensionName, preset }) => (
                        <button
                          key={`${extensionId}:${preset.id}`}
                          type="button"
                          onClick={() => handleLoadPreset(preset)}
                          className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200/80 px-2.5 py-2 text-left transition-colors hover:border-indigo-200 hover:bg-indigo-50/50 dark:border-slate-700 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/50"
                        >
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                            <Sparkles size={13} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span className="truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">{preset.name}</span>
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                {extensionName}
                              </span>
                            </span>
                            {preset.description ? (
                              <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-slate-400">{preset.description}</span>
                            ) : null}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            ) : null}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setExtensionPanelOpen((open) => !open);
                setPresetPanelOpen(false);
                setMoreMenuOpen(false);
              }}
              className={`flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${
                extensionPanelOpen
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
              aria-expanded={extensionPanelOpen}
            >
              <Puzzle size={14} />
              扩展
              <ChevronDown size={12} className={extensionPanelOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </button>

            {extensionPanelOpen ? (
              <div className="absolute right-0 top-10 w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-800 dark:shadow-black/40">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">扩展管理</h3>
                  <button
                    type="button"
                    onClick={() => setExtensionPanelOpen(false)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                    aria-label="关闭扩展面板"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] leading-4 text-slate-600 dark:bg-slate-900/70 dark:text-slate-300">
                  核心始终保持纯通用编排能力；扩展开关只影响已注册模块的节点、校验与面板。
                </div>
                <div className="mt-2 space-y-1.5">
                  {registeredExtensions.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      暂无注册扩展
                    </div>
                  ) : registeredExtensions.map((extension) => {
                    const enabled = metadata.enabledExtensions.includes(extension.id);
                    return (
                      <label key={extension.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200/80 px-2.5 py-2 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/50">
                        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                          <Puzzle size={13} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] font-medium text-slate-800 dark:text-slate-100">{extension.name}</span>
                          <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{extension.description ?? extension.id}</span>
                        </span>
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(event) => {
                            const nextEnabled = event.target.checked;
                            useFlowStore.getState().toggleExtension(extension.id, nextEnabled);
                          }}
                          className="h-4 w-4 accent-indigo-600"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            data-testid="theme-toggle-button"
            title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-amber-300 dark:hover:bg-slate-700"
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setMoreMenuOpen((open) => !open);
                setPresetPanelOpen(false);
                setExtensionPanelOpen(false);
              }}
              className={`flex h-8 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                moreMenuOpen
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-950/70 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
              aria-expanded={moreMenuOpen}
              aria-label="更多操作"
              title="更多操作（导出 SVG、Agent API）"
            >
              <MoreHorizontal size={14} />
              <span className="hidden sm:inline">更多</span>
              <ChevronDown size={11} className={moreMenuOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </button>

            {moreMenuOpen ? (
              <div className="absolute right-0 top-10 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-800 dark:shadow-black/40">
                <button
                  type="button"
                  onClick={handleExportSvg}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-indigo-700 dark:text-slate-200 dark:hover:bg-slate-700/70 dark:hover:text-indigo-300"
                >
                  <FileCode2 size={14} className="shrink-0 text-slate-500 dark:text-slate-400" />
                  <span>导出 SVG</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setAgentModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-indigo-700 dark:text-slate-200 dark:hover:bg-slate-700/70 dark:hover:text-indigo-300"
                >
                  <Bot size={14} className="shrink-0 text-slate-500 dark:text-slate-400" />
                  <span>Agent API</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <AgentApiModal open={agentModalOpen} onClose={() => setAgentModalOpen(false)} onNotice={onNotice} />
    </>
  );
}
