import { useEffect, useMemo, useRef, useState } from 'react';
import { useReactFlow, type ReactFlowInstance } from '@xyflow/react';
import {
  Activity,
  ArrowDownToLine,
  ArrowRightFromLine,
  Boxes,
  ChevronDown,
  ChevronRight,
  Circle,
  Code2,
  Columns3,
  Cpu,
  Diamond,
  FileText,
  GitBranch,
  GitMerge,
  Grid2x2,
  GripVertical,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Minimize2,
  Minus,
  MoveHorizontal,
  MoveRight,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings2,
  Shapes,
  Sliders,
  Sparkles,
  Square,
  SquareDashed,
  StickyNote,
  Table2,
  Trash2,
  Type,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import {
  BUILT_IN_NODE_TYPES,
  extensionRegistry,
  nodeRegistry,
  useCustomTemplateStore,
  type CustomNodeTemplate,
} from '../registry';
import { useFlowStore } from '../store';
import type { NodeTypeDefinition, Point } from '../types';
import { createId, nowIso } from '../utils/id';
import { CUSTOM_NODE_ICON_OPTIONS } from './GenericNode';

export type PaletteItem =
  | {
      kind: 'node';
      type: string;
      label: string;
      description?: string;
      group?: string;
      accentColor?: string;
      iconKey?: string;
    }
  | {
      kind: 'custom-template';
      templateId: string;
      label: string;
      description?: string;
      accentColor?: string;
      iconKey?: string;
    }
  | { kind: 'sticky'; label: string; description?: string; accentColor?: string }
  | { kind: 'group'; label: string; description?: string; accentColor?: string };

export const PALETTE_DRAG_MIME = 'application/x-node-graph-tool';

const CUSTOM_ICON_BY_NAME: Record<string, LucideIcon> = Object.fromEntries(
  CUSTOM_NODE_ICON_OPTIONS.map((option) => [option.id, option.icon]),
);

const ICON_BY_KEY: Record<string, LucideIcon> = {
  input: ArrowDownToLine,
  output: ArrowRightFromLine,
  process: Settings2,
  condition: GitBranch,
  merge: GitMerge,
  multiport: Network,
  conv: Cpu,
  pool: Grid2x2,
  norm: Sliders,
  activation: Activity,
  residual: GitMerge,
  flatten: Minimize2,
  linear: Layers,
  attention: Sparkles,
  rect: Square,
  ellipse: Circle,
  diamond: Diamond,
  text: Type,
  line: Minus,
  arrow: MoveRight,
  double_arrow: MoveHorizontal,
  parallelogram: Shapes,
  subprocess: Workflow,
  document: FileText,
  callout: MessageSquare,
  table: Table2,
  swimlane: Columns3,
  image: ImageIcon,
  code: Code2,
  custom: Sparkles,
};

function resolvePaletteIcon(item: PaletteItem): LucideIcon {
  if (item.kind === 'sticky') return StickyNote;
  if (item.kind === 'group') return SquareDashed;
  if (item.kind === 'custom-template') {
    if (item.iconKey && CUSTOM_ICON_BY_NAME[item.iconKey]) return CUSTOM_ICON_BY_NAME[item.iconKey];
    return Sparkles;
  }
  if (item.iconKey && ICON_BY_KEY[item.iconKey]) return ICON_BY_KEY[item.iconKey];
  if (item.type === 'core.input') return ArrowDownToLine;
  if (item.type === 'core.output') return ArrowRightFromLine;
  if (item.type === 'core.process') return Settings2;
  if (item.type === 'core.condition') return GitBranch;
  if (item.type === 'core.merge') return GitMerge;
  if (item.type === 'core.multiport') return Network;
  if (item.type === 'core.shape.rect') return Square;
  if (item.type === 'core.shape.ellipse') return Circle;
  if (item.type === 'core.shape.diamond') return Diamond;
  if (item.type === 'core.shape.text') return Type;
  if (item.type === 'core.shape.line') return Minus;
  if (item.type === 'core.shape.arrow') return MoveRight;
  if (item.type === 'core.shape.double_arrow') return MoveHorizontal;
  if (item.type === 'core.shape.parallelogram') return Shapes;
  if (item.type === 'core.shape.subprocess') return Workflow;
  if (item.type === 'core.shape.document') return FileText;
  if (item.type === 'core.shape.callout') return MessageSquare;
  if (item.type === 'core.card.table') return Table2;
  if (item.type === 'core.card.swimlane') return Columns3;
  if (item.type === 'core.card.image') return ImageIcon;
  if (item.type === 'core.card.code') return Code2;
  if (item.type === 'core.custom') return Sparkles;
  return Boxes;
}

export function createPaletteItem(item: PaletteItem, position: Point): string {
  const state = useFlowStore.getState();

  if (item.kind === 'node') {
    const node = nodeRegistry.createNode(item.type, position, {
      id: createId('node').replace('node-', 'node_'),
    });
    state.addNode(node);
    state.selectItem('node', node.id);
    return node.id;
  }

  if (item.kind === 'custom-template') {
    const templateStore = useCustomTemplateStore.getState();
    const template = templateStore.templates.find((candidate) => candidate.id === item.templateId);
    if (!template) throw new Error('自定义模板不存在或已被删除');
    const node = templateStore.createNodeFromTemplate(template, position);
    state.addNode(node);
    state.selectItem('node', node.id);
    return node.id;
  }

  const timestamp = nowIso();
  if (item.kind === 'sticky') {
    const id = createId('sticky').replace('sticky-', 'sticky_');
    state.addStickyNote({
      id,
      x: position.x,
      y: position.y,
      width: 220,
      height: 160,
      content: '',
      color: '#FEF3C7',
      createdAt: timestamp,
      updatedAt: timestamp,
      zIndex: 10,
    });
    state.selectItem('sticky', id);
    return id;
  }

  const id = createId('group').replace('group-', 'group_');
  state.addGroup({
    id,
    x: position.x,
    y: position.y,
    width: 360,
    height: 240,
    title: '新建分组',
    description: '',
    color: '#DBEAFE',
    collapsed: false,
    memberNodeIds: [],
    memberStickyIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    zIndex: -10,
  });
  state.selectItem('group', id);
  return id;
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

function templateToPaletteItem(template: CustomNodeTemplate): PaletteItem {
  const props = template.data.customProps ?? {};
  const accentColor = typeof props.accentColor === 'string' && props.accentColor.trim()
    ? props.accentColor
    : '#4f46e5';
  const iconName = typeof props.iconName === 'string' && props.iconName.trim()
    ? props.iconName
    : 'sparkles';
  return {
    kind: 'custom-template',
    templateId: template.id,
    label: template.name,
    description: template.description ?? '自定义节点模板',
    accentColor,
    iconKey: iconName,
  };
}

export function NodePalette() {
  const { screenToFlowPosition } = useReactFlow();
  const enabledExtensions = useFlowStore((state) => state.metadata.enabledExtensions);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const customTemplates = useCustomTemplateStore((state) => state.templates);
  const removeTemplate = useCustomTemplateStore((state) => state.removeTemplate);
  const [query, setQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  // 收起态与右侧停靠区一致：默认展开 w-60，收起为 44px 窄条，状态保留在组件内。
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [focusSearchOnOpen, setFocusSearchOnOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!paletteOpen || !focusSearchOnOpen) return;
    searchInputRef.current?.focus();
    setFocusSearchOnOpen(false);
  }, [paletteOpen, focusSearchOnOpen]);

  const openPaletteWithSearch = () => {
    setPaletteOpen(true);
    setFocusSearchOnOpen(true);
  };

  const availableDefinitions = useMemo(() => {
    const byType = new Map<string, NodeTypeDefinition>();
    for (const definition of BUILT_IN_NODE_TYPES) byType.set(definition.type, definition);
    for (const extension of extensionRegistry.list()) {
      if (!enabledExtensions.includes(extension.id)) continue;
      for (const definition of extension.nodeTypes ?? []) byType.set(definition.type, definition);
    }
    return [...byType.values()];
  }, [enabledExtensions, extensionRevision]);

  const groupedNodes = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const groups = availableDefinitions.reduce<Record<string, PaletteItem[]>>((acc, definition) => {
      if (normalizedQuery) {
        const searchable = `${definition.label} ${definition.description ?? ''} ${definition.type}`.toLowerCase();
        if (!searchable.includes(normalizedQuery)) return acc;
      }
      const group = definition.group ?? '其他';
      (acc[group] ??= []).push({
        kind: 'node',
        type: definition.type,
        label: definition.label,
        description: definition.description,
        group: definition.group,
        accentColor: definition.accentColor,
        iconKey: definition.iconKey,
      });
      return acc;
    }, {});

    for (const template of customTemplates) {
      if (normalizedQuery) {
        const searchable = `${template.name} ${template.description ?? ''} core.custom`.toLowerCase();
        if (!searchable.includes(normalizedQuery)) continue;
      }
      (groups['自定义节点'] ??= []).push(templateToPaletteItem(template));
    }

    return groups;
  }, [availableDefinitions, customTemplates, query]);

  const isSearching = query.trim().length > 0;
  const totalCount = availableDefinitions.length + customTemplates.length;

  const addItem = (item: PaletteItem) => {
    createPaletteItem(item, viewportCenterPosition(screenToFlowPosition));
  };

  const toggleGroup = (group: string) => {
    setCollapsedGroups((current) => ({ ...current, [group]: !current[group] }));
  };

  const handleDragStart = (event: React.DragEvent<HTMLButtonElement>, item: PaletteItem) => {
    event.dataTransfer.setData(PALETTE_DRAG_MIME, JSON.stringify(item));
    event.dataTransfer.setData('application/reactflow', JSON.stringify(item));
    event.dataTransfer.effectAllowed = 'move';
  };

  const renderShapeTile = (item: PaletteItem) => {
    const Icon = resolvePaletteIcon(item);
    const accent = item.accentColor ?? '#4f46e5';
    const key = item.kind === 'node' ? `node:${item.type}` : `${item.kind}:${item.label}`;
    return (
      <button
        key={key}
        type="button"
        draggable
        onDragStart={(event) => handleDragStart(event, item)}
        onClick={() => addItem(item)}
        className="group flex flex-col items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-2 text-center shadow-sm transition-all hover:border-indigo-300 hover:bg-indigo-50/40 active:cursor-grabbing motion-reduce:transition-none dark:border-slate-700 dark:bg-slate-800/90 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-950/40"
        title={item.description ? `${item.label}：${item.description}` : `添加${item.label}`}
      >
        <span
          className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-100 text-slate-700 transition-colors group-hover:bg-indigo-50 group-hover:text-indigo-600 dark:bg-slate-700/80 dark:text-slate-200 dark:group-hover:bg-indigo-950 dark:group-hover:text-indigo-300"
          style={item.accentColor ? { color: accent } : undefined}
        >
          <Icon size={15} strokeWidth={1.8} />
        </span>
        <span className="w-full truncate text-[11px] font-medium text-slate-700 dark:text-slate-200">
          {item.label}
        </span>
      </button>
    );
  };

  const renderCompactRow = (item: PaletteItem) => {
    const Icon = resolvePaletteIcon(item);
    const accent = item.accentColor ?? '#6366f1';
    const key = item.kind === 'node'
      ? `node:${item.type}`
      : item.kind === 'custom-template'
        ? `tpl:${item.templateId}`
        : item.kind;

    const rowButton = (
      <button
        type="button"
        draggable
        onDragStart={(event) => handleDragStart(event, item)}
        onClick={() => addItem(item)}
        className="group relative flex h-9 min-w-0 flex-1 cursor-grab items-center gap-2 overflow-hidden rounded-lg border border-slate-200 bg-white pl-2.5 pr-2 text-left shadow-sm transition-all hover:border-indigo-300 hover:shadow-md active:cursor-grabbing motion-reduce:transition-none dark:border-slate-700 dark:bg-slate-800/90 dark:hover:border-indigo-500/60"
        title={item.description ? `${item.label}：${item.description}` : `添加${item.label}`}
      >
        <span
          className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full"
          style={{ backgroundColor: accent }}
          aria-hidden="true"
        />
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600 transition-colors group-hover:bg-indigo-50 group-hover:text-indigo-600 dark:bg-slate-700/80 dark:text-slate-200 dark:group-hover:bg-indigo-950 dark:group-hover:text-indigo-300"
          style={{ color: accent }}
        >
          <Icon size={13} strokeWidth={1.9} />
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700 dark:text-slate-200">
          {item.label}
        </span>
        {item.kind === 'custom-template' ? (
          <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
            模板
          </span>
        ) : (
          <GripVertical size={12} className="shrink-0 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 dark:text-slate-500" />
        )}
      </button>
    );

    if (item.kind !== 'custom-template') {
      return <div key={key}>{rowButton}</div>;
    }

    return (
      <div key={key} className="flex items-center gap-1">
        {rowButton}
        <button
          type="button"
          onClick={() => removeTemplate(item.templateId)}
          className="flex h-9 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-800/90 dark:text-slate-500 dark:hover:border-rose-800 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
          title={`删除模板「${item.label}」`}
          aria-label={`删除模板 ${item.label}`}
        >
          <Trash2 size={13} />
        </button>
      </div>
    );
  };

  const renderGroupSection = (group: string, items: PaletteItem[], asGrid = false) => {
    const isCollapsed = !isSearching && Boolean(collapsedGroups[group]);
    return (
      <section key={group}>
        <button
          type="button"
          onClick={() => toggleGroup(group)}
          className="mb-1.5 flex w-full items-center justify-between rounded-md px-1 py-1 text-left text-[11px] font-semibold tracking-wide text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          aria-expanded={!isCollapsed}
        >
          <span className="flex items-center gap-1 truncate">
            {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            <span className="truncate">{group}</span>
          </span>
          <span className="rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {items.length}
          </span>
        </button>
        {!isCollapsed ? (
          asGrid ? (
            <div className="grid grid-cols-3 gap-1.5">{items.map(renderShapeTile)}</div>
          ) : (
            <div className="space-y-1.5">{items.map(renderCompactRow)}</div>
          )
        ) : null}
      </section>
    );
  };

  return (
    <aside
      className={`flex min-h-0 shrink-0 flex-col border-r border-slate-200 bg-slate-50/90 transition-colors dark:border-slate-700/80 dark:bg-slate-900 ${
        paletteOpen ? 'w-60' : 'w-11'
      }`}
      aria-label="节点库"
    >
      {paletteOpen ? (
        <>
          <div className="border-b border-slate-200 px-3 py-3 dark:border-slate-700/80">
            <div className="flex items-center justify-between gap-1">
              <h2 className="text-xs font-semibold tracking-wide text-slate-700 dark:text-slate-200">节点库</h2>
              <div className="flex items-center gap-1">
                <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {totalCount}
                </span>
                <button
                  type="button"
                  onClick={() => setPaletteOpen(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  title="收起节点库"
                  aria-label="收起节点库"
                >
                  <PanelLeftClose size={14} />
                </button>
              </div>
            </div>
            <label className="mt-2.5 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 dark:border-slate-700 dark:bg-slate-800">
              <span className="sr-only">搜索节点</span>
              <Search size={13} className="text-slate-400" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索节点"
                className="w-full bg-transparent text-xs text-slate-700 outline-none placeholder:text-slate-400 dark:text-slate-200 dark:placeholder:text-slate-500"
                aria-label="搜索节点"
              />
            </label>
          </div>
    
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 py-3">
            {Object.entries(groupedNodes).map(([group, items]) => (
              renderGroupSection(group, items, group === '通用图形')
            ))}
    
            {Object.keys(groupedNodes).length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-white/60 px-3 py-6 text-center text-[11px] text-slate-500 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-400">
                没有匹配的节点
              </div>
            ) : null}
    
            {renderGroupSection('画布工具', [
              { kind: 'sticky', label: '便利贴', description: 'Markdown 批注与灵感', accentColor: '#f59e0b' },
              { kind: 'group', label: '分组框', description: '框选并组织节点', accentColor: '#3b82f6' },
            ])}
          </div>
    
          <div className="border-t border-slate-200 px-3 py-2.5 text-[11px] leading-4 text-slate-500 dark:border-slate-700/80 dark:text-slate-400">
            <div className="flex items-center gap-1.5"><Plus size={12} />点击添加，或拖入画布</div>
            <div className="mt-1 flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              {enabledExtensions.length === 0 ? '纯通用编排模式' : `已启用 ${enabledExtensions.length} 个扩展`}
            </div>
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center gap-1 py-2">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-300"
            title="展开节点库"
            aria-label="展开节点库"
          >
            <PanelLeftOpen size={15} />
          </button>
          <button
            type="button"
            onClick={openPaletteWithSearch}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-300"
            title="搜索节点"
            aria-label="展开节点库并聚焦搜索框"
          >
            <Search size={14} />
          </button>
          <span className="mt-2 text-[11px] font-medium tracking-[0.2em] text-slate-500 [writing-mode:vertical-rl] dark:text-slate-400">
            节点库
          </span>
          <span className="mt-auto pb-1 text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-300" title={`可用节点 ${totalCount} 个`}>
            {totalCount}
          </span>
        </div>
      )}
    </aside>
  );
}
