import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Handle, NodeResizer, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  ArrowRightFromLine,
  Box,
  Check,
  Circle,
  CircleDot,
  Code2,
  Columns3,
  Copy,
  Cpu,
  Database,
  Diamond,
  FileText,
  GitBranch,
  GitMerge,
  Globe,
  Grid3x3,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Minimize2,
  Minus,
  MoveHorizontal,
  MoveRight,
  Network,
  RotateCw,
  Rows3,
  Server,
  Settings2,
  Shapes,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  StretchHorizontal,
  Table2,
  Type,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { NoteBadgeTooltip } from '../annotations';
import { getPortWorldAnchor, normalizeRotation } from '../engine/geometry';
import { extensionRegistry, nodeRegistry } from '../registry';
import { useFlowStore } from '../store';
import { useThemeStore } from '../store/theme';
import type { CoreNode, CoreNodeData, FlowPort, PortSide } from '../types';

export interface GenericNodeData extends CoreNodeData {
  nodeId: string;
}

export type GenericFlowNode = Node<GenericNodeData, 'core.generic'>;

export type GenericNodeProps = NodeProps<GenericFlowNode>;

export interface CustomNodeIconOption {
  id: string;
  label: string;
  icon: LucideIcon;
}

export const CUSTOM_NODE_ICON_OPTIONS: CustomNodeIconOption[] = [
  { id: 'sparkles', label: '星标', icon: Sparkles },
  { id: 'box', label: '模块', icon: Box },
  { id: 'cpu', label: '计算', icon: Cpu },
  { id: 'database', label: '数据', icon: Database },
  { id: 'globe', label: '网络', icon: Globe },
  { id: 'server', label: '服务', icon: Server },
  { id: 'shield', label: '安全', icon: Shield },
  { id: 'zap', label: '触发', icon: Zap },
  { id: 'layers', label: '分层', icon: Layers },
  { id: 'code', label: '代码', icon: Code2 },
  { id: 'workflow', label: '流程', icon: Workflow },
  { id: 'message', label: '消息', icon: MessageSquare },
];

export const CUSTOM_NODE_STYLE_KEYS = new Set([
  'shapeVariant',
  'badge',
  'iconName',
  'accentColor',
  'fillColor',
  'strokeColor',
]);

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeImageSrc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  return SAFE_DATA_IMAGE_RE.test(trimmed);
}

const SHAPE_TYPES = new Set([
  'core.shape.rect',
  'core.shape.ellipse',
  'core.shape.diamond',
  'core.shape.text',
  'core.shape.line',
  'core.shape.arrow',
  'core.shape.double_arrow',
  'core.shape.parallelogram',
  'core.shape.subprocess',
  'core.shape.document',
  'core.shape.callout',
]);

const RESIZABLE_TYPES = new Set([
  ...SHAPE_TYPES,
  'core.output',
  'core.merge',
  'core.card.table',
  'core.card.swimlane',
  'core.card.image',
  'core.card.code',
  'core.custom',
]);

const ICON_BY_CUSTOM_NAME: Record<string, LucideIcon> = Object.fromEntries(
  CUSTOM_NODE_ICON_OPTIONS.map((option) => [option.id, option.icon]),
);

function resolveNodeIcon(iconKey: string | undefined, nodeType: string, customIconName?: string): LucideIcon {
  if (nodeType === 'core.custom' && customIconName && ICON_BY_CUSTOM_NAME[customIconName]) {
    return ICON_BY_CUSTOM_NAME[customIconName];
  }
  switch (iconKey) {
    case 'input':
      return Database;
    case 'output':
      return ArrowRightFromLine;
    case 'process':
      return Settings2;
    case 'condition':
      return GitBranch;
    case 'merge':
      return GitMerge;
    case 'multiport':
      return Network;
    case 'conv':
      return Grid3x3;
    case 'pool':
      return Minimize2;
    case 'norm':
      return SlidersHorizontal;
    case 'activation':
      return Zap;
    case 'residual':
      return GitMerge;
    case 'flatten':
      return StretchHorizontal;
    case 'linear':
      return Cpu;
    case 'attention':
      return Sparkles;
    case 'rect':
      return Square;
    case 'ellipse':
      return Circle;
    case 'diamond':
      return Diamond;
    case 'text':
      return Type;
    case 'line':
      return Minus;
    case 'arrow':
      return MoveRight;
    case 'double_arrow':
      return MoveHorizontal;
    case 'parallelogram':
      return Shapes;
    case 'subprocess':
      return Workflow;
    case 'document':
      return FileText;
    case 'callout':
      return MessageSquare;
    case 'table':
      return Table2;
    case 'swimlane':
      return Columns3;
    case 'image':
      return ImageIcon;
    case 'code':
      return Code2;
    case 'custom':
      return Sparkles;
    default:
      if (nodeType === 'core.condition') return GitBranch;
      if (nodeType === 'core.merge') return GitMerge;
      if (nodeType === 'core.output') return ArrowRightFromLine;
      if (nodeType === 'core.multiport') return Network;
      if (nodeType === 'core.process') return Settings2;
      if (nodeType === 'core.input') return Database;
      return CircleDot;
  }
}

function toRfPosition(side: PortSide): Position {
  if (side === 'right') return Position.Right;
  if (side === 'top') return Position.Top;
  if (side === 'bottom') return Position.Bottom;
  return Position.Left;
}

function portHandleStyle(side: PortSide, localPercent: number): CSSProperties {
  if (side === 'left') {
    return { left: 0, top: `${localPercent}%`, transform: 'translate(-50%, -50%)' };
  }
  if (side === 'right') {
    return { left: '100%', top: `${localPercent}%`, transform: 'translate(-50%, -50%)' };
  }
  if (side === 'top') {
    return { left: `${localPercent}%`, top: 0, transform: 'translate(-50%, -50%)' };
  }
  return { left: `${localPercent}%`, top: '100%', transform: 'translate(-50%, -50%)' };
}

function formatCustomValue(value: unknown): string {
  if (typeof value === 'string') return value.length > 24 ? `${value.slice(0, 24)}…` : value;
  if (value === undefined) return '—';
  try {
    const serialized = JSON.stringify(value);
    return serialized.length > 28 ? `${serialized.slice(0, 28)}…` : serialized;
  } catch {
    return String(value);
  }
}

function isLightHexColor(color: string): boolean | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(color.trim());
  if (!match) return null;
  const num = Number.parseInt(match[1], 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance >= 0.58;
}

function readStringProp(props: Record<string, unknown>, keys: string[], fallback: string): string {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return fallback;
}

function readNumberProp(props: Record<string, unknown>, keys: string[], fallback: number): number {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return fallback;
}

function readBooleanProp(props: Record<string, unknown>, keys: string[], fallback: boolean): boolean {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === 'boolean') return value;
  }
  return fallback;
}

interface TableRowItem {
  id: string;
  name: string;
  type: string;
  pk?: boolean;
}

function readTableRows(props: Record<string, unknown>): TableRowItem[] {
  const raw = props.rows;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
    .map((row, index) => ({
      id: typeof row.id === 'string' && row.id ? row.id : `row_${index + 1}`,
      name: typeof row.name === 'string' ? row.name : `col_${index + 1}`,
      type: typeof row.type === 'string' ? row.type : 'string',
      pk: Boolean(row.pk),
    }));
}

interface SwimlaneItem {
  id: string;
  title: string;
  color?: string;
}

function readSwimlanes(props: Record<string, unknown>): { orientation: 'horizontal' | 'vertical'; lanes: SwimlaneItem[] } {
  const orientation = props.orientation === 'vertical' ? 'vertical' : 'horizontal';
  const raw = props.lanes;
  const lanes = Array.isArray(raw)
    ? raw
        .filter((lane): lane is Record<string, unknown> => Boolean(lane && typeof lane === 'object'))
        .map((lane, index) => ({
          id: typeof lane.id === 'string' && lane.id ? lane.id : `lane_${index + 1}`,
          title: typeof lane.title === 'string' && lane.title ? lane.title : `泳道 ${index + 1}`,
          color: typeof lane.color === 'string' ? lane.color : undefined,
        }))
    : [];
  return {
    orientation,
    lanes: lanes.length > 0
      ? lanes
      : [
          { id: 'lane_1', title: '阶段 1', color: '#e0e7ff' },
          { id: 'lane_2', title: '阶段 2', color: '#dcfce7' },
        ],
  };
}

type CalloutTailDirection = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'left' | 'right';

function readCalloutDirection(props: Record<string, unknown>): CalloutTailDirection {
  const raw = props.tailDirection;
  if (
    raw === 'bottom-left'
    || raw === 'bottom-right'
    || raw === 'top-left'
    || raw === 'top-right'
    || raw === 'left'
    || raw === 'right'
  ) {
    return raw;
  }
  return 'bottom-left';
}

function calloutPolygonPoints(direction: CalloutTailDirection): string {
  switch (direction) {
    case 'bottom-right':
      return '2,2 98,2 98,80 80,80 90,98 66,80 2,80';
    case 'top-left':
      return '2,20 20,20 10,2 34,20 98,20 98,98 2,98';
    case 'top-right':
      return '2,20 66,20 90,2 80,20 98,20 98,98 2,98';
    case 'left':
      return '20,2 98,2 98,98 20,98 20,62 2,50 20,38';
    case 'right':
      return '2,2 80,2 80,38 98,50 80,62 80,98 2,98';
    case 'bottom-left':
    default:
      return '2,2 98,2 98,80 34,80 10,98 20,80 2,80';
  }
}

function calloutContentPadding(direction: CalloutTailDirection): string {
  switch (direction) {
    case 'top-left':
    case 'top-right':
      return 'pt-4 pb-1 px-3';
    case 'left':
      return 'pl-5 pr-2.5';
    case 'right':
      return 'pl-2.5 pr-5';
    case 'bottom-left':
    case 'bottom-right':
    default:
      return 'pt-1 pb-4 px-3';
  }
}

interface ResolvedPortHandle {
  port: FlowPort;
  kind: 'input' | 'output';
  side: PortSide;
  rfPosition: Position;
  localPercent: number;
}

interface TitleEditorProps {
  title: string;
  editingTitle: boolean;
  titleDraft: string;
  setTitleDraft: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement>;
  commitTitle: () => void;
  setEditingTitle: (editing: boolean) => void;
  className?: string;
  inputClassName?: string;
  style?: CSSProperties;
}

function EditableNodeTitle({
  title,
  editingTitle,
  titleDraft,
  setTitleDraft,
  inputRef,
  commitTitle,
  setEditingTitle,
  className = 'nodrag block max-w-full truncate rounded px-0.5 py-0.5 text-left text-[13px] font-semibold leading-tight text-slate-800 hover:bg-slate-50 dark:text-slate-100 dark:hover:bg-slate-800',
  inputClassName = 'nodrag w-full rounded-md border border-indigo-300 bg-white px-1.5 py-0.5 text-xs font-semibold outline-none ring-2 ring-indigo-500/15 dark:border-indigo-500 dark:bg-slate-800 dark:text-slate-100',
  style,
}: TitleEditorProps) {
  if (editingTitle) {
    return (
      <input
        ref={inputRef}
        value={titleDraft}
        onChange={(event) => setTitleDraft(event.target.value)}
        onBlur={commitTitle}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') commitTitle();
          if (event.key === 'Escape') {
            setTitleDraft(title);
            setEditingTitle(false);
          }
        }}
        className={inputClassName}
        style={style}
        aria-label="节点标题"
      />
    );
  }
  return (
    <button
      type="button"
      onDoubleClick={(event) => {
        event.stopPropagation();
        setEditingTitle(true);
      }}
      className={className}
      style={style}
      title="双击编辑标题"
    >
      {title}
    </button>
  );
}

function ShapeVisual({
  node,
  width,
  height,
  selected,
  hasNodeError,
  theme,
  editingTitle,
  titleDraft,
  setTitleDraft,
  inputRef,
  commitTitle,
  setEditingTitle,
}: {
  node: CoreNode;
  width: number;
  height: number;
  selected: boolean;
  hasNodeError: boolean;
  theme: 'light' | 'dark';
  editingTitle: boolean;
  titleDraft: string;
  setTitleDraft: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement>;
  commitTitle: () => void;
  setEditingTitle: (editing: boolean) => void;
}) {
  const props = node.data.customProps ?? {};
  const isTextShape = node.type === 'core.shape.text';
  const isConnectorShape = node.type === 'core.shape.line'
    || node.type === 'core.shape.arrow'
    || node.type === 'core.shape.double_arrow';

  const rawFill = readStringProp(props, ['fillColor', 'fill', 'backgroundColor'], isTextShape ? 'transparent' : '#ffffff');
  const fillColor = rawFill;
  const rawStroke = readStringProp(props, ['strokeColor', 'stroke', 'borderColor'], isTextShape ? 'transparent' : '#334155');
  const strokeColor = hasNodeError
    ? '#ef4444'
    : (theme === 'dark' && isConnectorShape && rawStroke === '#334155' ? '#cbd5e1' : rawStroke);
  const strokeWidth = readNumberProp(props, ['strokeWidth'], isTextShape ? 0 : 2);
  const dashed = readBooleanProp(props, ['dashed'], false);
  const fontSize = Math.max(11, Math.min(48, readNumberProp(props, ['fontSize'], 14)));
  const rawTextColor = readStringProp(props, ['textColor', 'color'], '#0f172a');
  const textColor = theme === 'dark'
    && ((isTextShape && rawFill === 'transparent' && rawTextColor === '#0f172a')
      || (isConnectorShape && rawTextColor === '#334155'))
    ? '#f1f5f9'
    : rawTextColor;
  const dashArray = dashed ? '6 4' : undefined;
  const tailDirection = readCalloutDirection(props);

  const renderShapeBackdrop = () => {
    if (node.type === 'core.shape.rect') {
      const rx = readNumberProp(props, ['borderRadius', 'rx'], 8);
      return (
        <div
          className="absolute inset-0"
          style={{
            backgroundColor: fillColor,
            borderColor: strokeColor,
            borderWidth: `${strokeWidth}px`,
            borderStyle: dashed ? 'dashed' : 'solid',
            borderRadius: `${rx}px`,
          }}
        />
      );
    }

    if (node.type === 'core.shape.ellipse') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <ellipse
            cx="50"
            cy="50"
            rx="49"
            ry="49"
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      );
    }

    if (node.type === 'core.shape.diamond') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points="50,2 98,50 50,98 2,50"
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      );
    }

    if (node.type === 'core.shape.parallelogram') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points="16,2 98,2 84,98 2,98"
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      );
    }

    if (node.type === 'core.shape.subprocess') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <rect
            x="2"
            y="2"
            width="96"
            height="96"
            rx="4"
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
          <line x1="14" y1="2" x2="14" y2="98" stroke={strokeColor} strokeWidth={strokeWidth} vectorEffect="non-scaling-stroke" />
          <line x1="86" y1="2" x2="86" y2="98" stroke={strokeColor} strokeWidth={strokeWidth} vectorEffect="non-scaling-stroke" />
        </svg>
      );
    }

    if (node.type === 'core.shape.document') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <path
            d="M 2 2 L 98 2 L 98 82 Q 74 70 50 84 Q 26 98 2 86 Z"
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      );
    }

    if (node.type === 'core.shape.callout') {
      return (
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points={calloutPolygonPoints(tailDirection)}
            fill={fillColor}
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
            strokeDasharray={dashArray}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      );
    }

    if (isTextShape) {
      const hasBg = fillColor !== 'transparent' && fillColor !== 'none';
      const hasStroke = strokeColor !== 'transparent' && strokeColor !== 'none' && strokeWidth > 0;
      return (
        <div
          className={`absolute inset-0 rounded-md transition-colors ${
            !hasStroke && selected ? 'ring-1 ring-dashed ring-indigo-400' : !hasStroke ? 'group-hover:ring-1 group-hover:ring-dashed group-hover:ring-slate-300 dark:group-hover:ring-slate-600' : ''
          }`}
          style={{
            backgroundColor: hasBg ? fillColor : 'transparent',
            borderColor: hasStroke ? strokeColor : undefined,
            borderWidth: hasStroke ? `${strokeWidth}px` : undefined,
            borderStyle: hasStroke ? (dashed ? 'dashed' : 'solid') : undefined,
          }}
        />
      );
    }

    const cy = Math.max(12, height / 2);
    const arrowSize = Math.max(8, strokeWidth * 3.5);
    const hasStart = node.type === 'core.shape.double_arrow';
    const hasEnd = node.type === 'core.shape.arrow' || node.type === 'core.shape.double_arrow';
    const x1 = hasStart ? arrowSize * 0.85 : 0;
    const x2 = hasEnd ? Math.max(x1 + 4, width - arrowSize * 0.85) : width;

    return (
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        viewBox={`0 0 ${Math.max(1, width)} ${Math.max(1, height)}`}
        preserveAspectRatio="none"
      >
        <line
          x1={x1}
          y1={cy}
          x2={x2}
          y2={cy}
          stroke={strokeColor}
          strokeWidth={Math.max(1, strokeWidth)}
          strokeLinecap="round"
          strokeDasharray={dashArray}
        />
        {hasEnd ? (
          <polygon
            points={`${width},${cy} ${width - arrowSize},${cy - arrowSize * 0.45} ${width - arrowSize},${cy + arrowSize * 0.45}`}
            fill={strokeColor}
          />
        ) : null}
        {hasStart ? (
          <polygon
            points={`0,${cy} ${arrowSize},${cy - arrowSize * 0.45} ${arrowSize},${cy + arrowSize * 0.45}`}
            fill={strokeColor}
          />
        ) : null}
      </svg>
    );
  };

  const innerPaddingClass = node.type === 'core.shape.callout'
    ? calloutContentPadding(tailDirection)
    : node.type === 'core.shape.subprocess'
      ? 'px-6'
      : node.type === 'core.shape.document'
        ? 'px-3 pb-3'
        : node.type === 'core.shape.parallelogram'
          ? 'px-5'
          : 'px-3';

  return (
    <div
      className={`relative flex h-full w-full items-center justify-center ${
        selected ? 'rounded-lg ring-2 ring-indigo-500/35 ring-offset-1 dark:ring-offset-slate-950' : ''
      } ${hasNodeError && isConnectorShape ? 'rounded-lg ring-2 ring-rose-500/35' : ''}`}
      onDoubleClick={(event) => {
        event.stopPropagation();
        setEditingTitle(true);
      }}
      title="双击编辑文本"
    >
      {renderShapeBackdrop()}
      <div
        className={`relative z-10 flex max-w-full items-center justify-center text-center ${innerPaddingClass} ${
          isConnectorShape ? '-translate-y-4' : ''
        }`}
      >
        {editingTitle ? (
          <input
            ref={inputRef}
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') commitTitle();
              if (event.key === 'Escape') {
                setTitleDraft(node.data.title);
                setEditingTitle(false);
              }
            }}
            className="nodrag nopan w-full min-w-[72px] rounded border border-indigo-400 bg-white/95 px-1.5 py-0.5 text-center font-semibold outline-none ring-2 ring-indigo-500/15"
            style={{ fontSize: `${fontSize}px`, color: textColor }}
            aria-label="图形文本"
          />
        ) : node.data.title.trim().length > 0 ? (
          <span
            className="select-none whitespace-pre-wrap break-words font-semibold leading-snug"
            style={{ fontSize: `${fontSize}px`, color: textColor }}
          >
            {node.data.title}
          </span>
        ) : isConnectorShape ? null : (
          <span className="select-none text-[11px] text-slate-500 dark:text-slate-400">双击输入文本</span>
        )}
      </div>
    </div>
  );
}

function PortBadgesList({
  ports,
  errorPortIds,
  prefix = '',
}: {
  ports: ResolvedPortHandle[];
  errorPortIds: Set<string>;
  prefix?: string;
}) {
  if (ports.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-1.5 border-slate-100/80 px-3 py-1 dark:border-slate-800">
      {ports.map(({ port, kind }) => (
        <span
          key={`${kind}:${port.id}`}
          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
            errorPortIds.has(port.id)
              ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300'
              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
          }`}
        >
          {prefix ? `${prefix} ` : ''}{port.label ?? port.id}
        </span>
      ))}
    </div>
  );
}

function TableCardBody({
  node,
  accentColor,
  hasNote,
  titleEditor,
}: {
  node: CoreNode;
  accentColor: string;
  hasNote: boolean;
  titleEditor: TitleEditorProps;
}) {
  const rows = readTableRows(node.data.customProps ?? {});
  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl">
      <div
        className={`flex items-center gap-2 border-b border-slate-200 bg-slate-50/90 py-2 pl-3.5 dark:border-slate-700/80 dark:bg-slate-800/80 ${
          hasNote ? 'pr-7' : 'pr-3'
        }`}
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
          style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
        >
          <Table2 size={14} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <EditableNodeTitle {...titleEditor} />
        </div>
        <span className="shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-600 dark:bg-slate-700 dark:text-slate-300">
          {rows.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
        {rows.length === 0 ? (
          <div className="px-3 py-3 text-center text-[11px] text-slate-500 dark:text-slate-400">
            暂无字段，请在检查器添加
          </div>
        ) : (
          rows.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-1.5">
                {row.pk ? (
                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-900/50 dark:text-amber-300">
                    PK
                  </span>
                ) : (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
                )}
                <span className="truncate font-mono text-xs font-medium text-slate-800 dark:text-slate-100">
                  {row.name}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {row.type}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function SwimlaneCardBody({
  node,
  accentColor,
  hasNote,
  titleEditor,
}: {
  node: CoreNode;
  accentColor: string;
  hasNote: boolean;
  titleEditor: TitleEditorProps;
}) {
  const { orientation, lanes } = readSwimlanes(node.data.customProps ?? {});
  const OrientationIcon = orientation === 'vertical' ? Columns3 : Rows3;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-white/75 backdrop-blur-[2px] dark:bg-slate-900/75">
      <div
        className={`flex items-center gap-2 border-b border-slate-200 bg-slate-100/85 py-2 pl-3.5 dark:border-slate-700/80 dark:bg-slate-800/85 ${
          hasNote ? 'pr-7' : 'pr-3'
        }`}
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
          style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
        >
          <OrientationIcon size={14} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <EditableNodeTitle {...titleEditor} />
        </div>
        <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
          {lanes.length} 泳道
        </span>
      </div>

      <div
        className={`flex min-h-0 flex-1 ${
          orientation === 'vertical'
            ? 'flex-row divide-x divide-slate-200 dark:divide-slate-700/80'
            : 'flex-col divide-y divide-slate-200 dark:divide-slate-700/80'
        }`}
      >
        {lanes.map((lane) => {
          const laneAccent = lane.color && /^#[0-9a-fA-F]{6}$/.test(lane.color) ? lane.color : '#cbd5e1';
          return (
            <div
              key={lane.id}
              className={`flex min-h-0 min-w-0 flex-1 ${orientation === 'vertical' ? 'flex-col' : 'flex-row'}`}
            >
              <div
                className={`flex shrink-0 items-center justify-center px-2 py-1.5 text-center ${
                  orientation === 'vertical'
                    ? 'border-b border-slate-200/80 dark:border-slate-700/80'
                    : 'w-24 border-r border-slate-200/80 dark:border-slate-700/80'
                }`}
                style={{ backgroundColor: `${laneAccent}33` }}
              >
                <span className="truncate text-xs font-semibold text-slate-700 dark:text-slate-100" title={lane.title}>
                  {lane.title}
                </span>
              </div>
              <div className="min-h-0 flex-1 bg-white/35 dark:bg-slate-950/25" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ImageCardBody({
  node,
  accentColor,
  hasNote,
  titleEditor,
}: {
  node: CoreNode;
  accentColor: string;
  hasNote: boolean;
  titleEditor: TitleEditorProps;
}) {
  const props = node.data.customProps ?? {};
  const rawSrc = props.src;
  const safeSrc = isSafeImageSrc(rawSrc) ? rawSrc.trim() : null;
  const alt = readStringProp(props, ['alt'], node.data.title || '图片');
  const fit = props.fit === 'cover' ? 'cover' : 'contain';
  const showCaption = readBooleanProp(props, ['showCaption'], true);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const hasUnsafeSrc = typeof rawSrc === 'string' && rawSrc.trim().length > 0 && !safeSrc;
  const loadFailed = Boolean(safeSrc && failedSrc === safeSrc);

  useEffect(() => {
    setFailedSrc(null);
  }, [safeSrc]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl">
      {showCaption ? (
        <div
          className={`flex items-center gap-2 border-b border-slate-100 py-1.5 pl-3.5 dark:border-slate-800 ${
            hasNote ? 'pr-7' : 'pr-3'
          }`}
        >
          <span
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded"
            style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
          >
            <ImageIcon size={12} strokeWidth={2} />
          </span>
          <div className="min-w-0 flex-1">
            <EditableNodeTitle {...titleEditor} />
          </div>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-slate-50 p-2 dark:bg-slate-950/60">
        {safeSrc && !loadFailed ? (
          <img
            src={safeSrc}
            alt={alt}
            onError={() => setFailedSrc(safeSrc)}
            className="h-full w-full select-none rounded-md"
            style={{ objectFit: fit }}
            draggable={false}
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 px-3 text-center text-slate-500 dark:text-slate-400">
            <ImageIcon size={22} strokeWidth={1.6} className="text-slate-400 dark:text-slate-500" />
            <span className="text-[11px] leading-4">
              {hasUnsafeSrc
                ? '已拦截不安全图片地址'
                : loadFailed
                  ? '图片加载失败'
                  : '选中后按 Ctrl+V 粘贴或上传图片'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function CodeCardBody({
  node,
  accentColor,
  hasNote,
  titleEditor,
}: {
  node: CoreNode;
  accentColor: string;
  hasNote: boolean;
  titleEditor: TitleEditorProps;
}) {
  const props = node.data.customProps ?? {};
  const language = readStringProp(props, ['language'], 'python');
  const code = typeof props.code === 'string' ? props.code : '';
  const showLineNumbers = readBooleanProp(props, ['showLineNumbers'], true);
  const [copied, setCopied] = useState(false);
  const lines = code ? code.split('\n') : [''];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl">
      <div
        className={`flex items-center gap-2 border-b border-slate-200 bg-slate-50/90 py-1.5 pl-3.5 dark:border-slate-700/80 dark:bg-slate-800/90 ${
          hasNote ? 'pr-7' : 'pr-2.5'
        }`}
      >
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded"
          style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
        >
          <Code2 size={12} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <EditableNodeTitle {...titleEditor} />
        </div>
        <span className="shrink-0 rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase text-slate-700 dark:bg-slate-700 dark:text-slate-200">
          {language}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="nodrag nopan inline-flex h-6 items-center gap-1 rounded border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-700"
          title="复制代码"
          aria-label="复制代码"
        >
          {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-slate-50/60 px-2.5 py-2 font-mono text-xs leading-5 text-slate-800 dark:bg-slate-950/90 dark:text-slate-100">
        {lines.map((line, index) => (
          <div key={index} className="flex gap-2.5 whitespace-pre">
            {showLineNumbers ? (
              <span className="w-5 shrink-0 select-none text-right text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                {index + 1}
              </span>
            ) : null}
            <span className="min-w-0 flex-1">{line || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function customBadgeStyle(isDarkSurface: boolean, accentColor: string): CSSProperties {
  return isDarkSurface
    ? {
        backgroundColor: '#1e293b',
        color: '#f8fafc',
        borderColor: accentColor,
        borderWidth: '1px',
        borderStyle: 'solid',
      }
    : {
        backgroundColor: `${accentColor}18`,
        color: '#0f172a',
        borderColor: `${accentColor}66`,
        borderWidth: '1px',
        borderStyle: 'solid',
      };
}

function CustomNodeBody({
  node,
  definitionAccent,
  NodeIcon,
  selected,
  hasNodeError,
  hasNote,
  theme,
  titleEditor,
  leftPorts,
  rightPorts,
  topPorts,
  bottomPorts,
  errorPortIds,
}: {
  node: CoreNode;
  definitionAccent: string;
  NodeIcon: LucideIcon;
  selected: boolean;
  hasNodeError: boolean;
  hasNote: boolean;
  theme: 'light' | 'dark';
  titleEditor: TitleEditorProps;
  leftPorts: ResolvedPortHandle[];
  rightPorts: ResolvedPortHandle[];
  topPorts: ResolvedPortHandle[];
  bottomPorts: ResolvedPortHandle[];
  errorPortIds: Set<string>;
}) {
  const props = node.data.customProps ?? {};
  const shapeVariant = readStringProp(props, ['shapeVariant'], 'card');
  const badge = typeof props.badge === 'string' ? props.badge.trim() : '';
  const accentColor = readStringProp(props, ['accentColor'], definitionAccent);
  const rawFill = readStringProp(props, ['fillColor'], '');
  const isDefaultWhiteFill = rawFill.toLowerCase() === '#ffffff';
  const effectiveCardFill = theme === 'dark' && isDefaultWhiteFill ? '' : rawFill;
  const fillLightness = effectiveCardFill ? isLightHexColor(effectiveCardFill) : null;
  const strokeColor = hasNodeError
    ? '#ef4444'
    : readStringProp(props, ['strokeColor'], '');
  const userEntries = Object.entries(props)
    .filter(([key]) => !CUSTOM_NODE_STYLE_KEYS.has(key))
    .slice(0, 3);

  if (shapeVariant === 'diamond' || shapeVariant === 'hexagon') {
    const polygonPoints = shapeVariant === 'diamond'
      ? '50,2 98,50 50,98 2,50'
      : '18,2 82,2 98,50 82,98 18,98 2,50';
    const effectiveFill = theme === 'dark' && (!rawFill || isDefaultWhiteFill) ? '#0f172a' : (rawFill || '#ffffff');
    const effectiveStroke = strokeColor || accentColor;
    const polygonLight = isLightHexColor(effectiveFill);
    const polygonTitleClass = polygonLight === false
      ? 'nodrag max-w-full truncate rounded px-1 text-center text-[13px] font-semibold leading-tight text-slate-100 hover:bg-slate-800/70'
      : 'nodrag max-w-full truncate rounded px-1 text-center text-[13px] font-semibold leading-tight text-slate-800 hover:bg-slate-100/70';

    return (
      <div
        className={`relative flex h-full w-full items-center justify-center ${
          selected ? 'rounded-xl ring-2 ring-indigo-500/35 ring-offset-1 dark:ring-offset-slate-950' : ''
        }`}
      >
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points={polygonPoints}
            fill={effectiveFill}
            stroke={effectiveStroke}
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="relative z-10 flex max-w-[78%] flex-col items-center justify-center gap-1 px-2 text-center">
          <span
            className="flex h-6 w-6 items-center justify-center rounded-md"
            style={{ backgroundColor: `${accentColor}1f`, color: accentColor }}
          >
            <NodeIcon size={14} strokeWidth={2} />
          </span>
          <EditableNodeTitle
            {...titleEditor}
            className={polygonTitleClass}
          />
          {badge ? (
            <span
              className="max-w-full truncate rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={customBadgeStyle(polygonLight === false, accentColor)}
            >
              {badge}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  const isPill = shapeVariant === 'pill';
  const radiusClass = isPill ? 'rounded-full' : shapeVariant === 'rect' ? 'rounded-md' : 'rounded-xl';
  const titleOverrideClass = fillLightness === true
    ? 'nodrag block max-w-full truncate rounded px-0.5 py-0.5 text-left text-[13px] font-semibold leading-tight text-slate-900 hover:bg-black/5'
    : fillLightness === false
      ? 'nodrag block max-w-full truncate rounded px-0.5 py-0.5 text-left text-[13px] font-semibold leading-tight text-slate-100 hover:bg-white/10'
      : undefined;

  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden ${radiusClass} border bg-white text-slate-900 shadow-[0_6px_20px_rgba(15,23,42,0.08)] dark:bg-slate-900 dark:text-slate-100 dark:shadow-[0_8px_24px_rgba(2,6,23,0.45)] ${
        hasNodeError
          ? 'border-rose-500 ring-2 ring-rose-500/20'
          : selected
            ? 'border-indigo-500 ring-2 ring-indigo-500/25'
            : 'border-slate-200 dark:border-slate-700'
      }`}
      style={{
        ...(effectiveCardFill ? { backgroundColor: effectiveCardFill } : {}),
        ...(strokeColor ? { borderColor: strokeColor } : {}),
      }}
    >
      {!isPill ? (
        <span
          className="pointer-events-none absolute inset-y-0 left-0 w-[3.5px]"
          style={{ backgroundColor: hasNodeError ? '#ef4444' : accentColor }}
          aria-hidden="true"
        />
      ) : null}

      <div
        className={`flex items-center gap-2 ${isPill ? 'flex-1 justify-center px-4 py-2' : `border-b border-slate-100 py-2 pl-3.5 dark:border-slate-800 ${hasNote ? 'pr-7' : 'pr-3'}`}`}
      >
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center ${isPill ? 'rounded-full' : 'rounded-md'}`}
          style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
        >
          <NodeIcon size={14} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <EditableNodeTitle {...titleEditor} className={titleOverrideClass} />
        </div>
        {badge ? (
          <span
            className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
            style={customBadgeStyle(fillLightness !== null ? !fillLightness : theme === 'dark', accentColor)}
          >
            {badge}
          </span>
        ) : null}
      </div>

      {!isPill ? (
        <>
          {topPorts.length > 0 ? <div className="border-b border-slate-100/80 dark:border-slate-800"><PortBadgesList ports={topPorts} errorPortIds={errorPortIds} prefix="↑" /></div> : null}
          {leftPorts.length > 0 || rightPorts.length > 0 ? (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                {leftPorts.map(({ port, kind }) => (
                  <span key={`${kind}:${port.id}`} className="truncate text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {port.label ?? port.id}
                  </span>
                ))}
              </div>
              <div className="flex min-w-0 flex-1 flex-col items-end gap-0.5">
                {rightPorts.map(({ port, kind }) => (
                  <span key={`${kind}:${port.id}`} className="truncate text-right text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    {port.label ?? port.id}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {bottomPorts.length > 0 ? <div className="border-t border-slate-100/80 dark:border-slate-800"><PortBadgesList ports={bottomPorts} errorPortIds={errorPortIds} prefix="↓" /></div> : null}
          {userEntries.length > 0 ? (
            <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 pl-3.5 dark:border-slate-800 dark:bg-slate-800/40">
              {userEntries.map(([key, value]) => (
                <span
                  key={key}
                  className="max-w-[130px] truncate rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                  title={`${key}: ${formatCustomValue(value)}`}
                >
                  <span className="font-medium text-slate-500 dark:text-slate-400">{key}</span>
                  <span className="mx-1 text-slate-400 dark:text-slate-500">=</span>
                  {formatCustomValue(value)}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function GenericNode({ id, data, selected }: GenericNodeProps) {
  const node = useFlowStore((state) => state.nodes.find((item) => item.id === data.nodeId));
  const extensionData = useFlowStore((state) => state.extensionData);
  const evaluation = useFlowStore((state) => state.evaluation);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const hasNote = useFlowStore((state) => Boolean(state.itemNotes[data.nodeId]?.content?.trim()));
  const theme = useThemeStore((state) => state.theme);
  const updateNode = useFlowStore((state) => state.updateNode);
  const updateNodeData = useFlowStore((state) => state.updateNodeData);
  const setItemRotation = useFlowStore((state) => state.setItemRotation);
  const beginTransaction = useFlowStore((state) => state.beginTransaction);
  const commitTransaction = useFlowStore((state) => state.commitTransaction);
  const cancelTransaction = useFlowStore((state) => state.cancelTransaction);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(data.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const outerRef = useRef<HTMLDivElement>(null);
  const rotateCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!editingTitle) setTitleDraft(data.title);
  }, [data.title, editingTitle]);

  useEffect(() => {
    if (editingTitle) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => () => {
    rotateCleanupRef.current?.();
  }, []);

  const definition = useMemo(() => (node ? nodeRegistry.get(node.type) : undefined), [node?.type, extensionRevision]);
  const inputs = node?.data.inputs ?? definition?.inputs ?? [];
  const outputs = node?.data.outputs ?? definition?.outputs ?? [];
  const customEntries = Object.entries(node?.data.customProps ?? {}).slice(0, 2);

  const extensionBadges = useMemo(() => {
    if (!node) return [];
    return extensionRegistry
      .getEnabled()
      .map((extension) => extension.renderNodeBadge?.({ node, evaluation, extensionData }))
      .filter((badge): badge is NonNullable<typeof badge> => badge !== null && badge !== undefined && badge !== false);
  }, [node, extensionData, evaluation, extensionRevision]);

  const nodeErrors = useMemo(
    () => (evaluation?.errors ?? []).filter((error) => error.nodeId === data.nodeId),
    [evaluation?.errors, data.nodeId],
  );
  const hasNodeError = nodeErrors.length > 0;
  const errorPortIds = useMemo(() => {
    const ids = new Set<string>();
    for (const error of nodeErrors) {
      const portId = error.details?.portId;
      if (typeof portId === 'string' && portId.length > 0) ids.add(portId);
    }
    return ids;
  }, [nodeErrors]);

  const resolvedHandles = useMemo<ResolvedPortHandle[]>(() => {
    if (!node) return [];
    const list: ResolvedPortHandle[] = [];
    for (const port of inputs) {
      const anchor = getPortWorldAnchor(node, port, 'input', inputs);
      list.push({
        port,
        kind: 'input',
        side: port.position ?? 'left',
        rfPosition: toRfPosition(anchor.rfPosition),
        localPercent: anchor.localPercent,
      });
    }
    for (const port of outputs) {
      const anchor = getPortWorldAnchor(node, port, 'output', outputs);
      list.push({
        port,
        kind: 'output',
        side: port.position ?? 'right',
        rfPosition: toRfPosition(anchor.rfPosition),
        localPercent: anchor.localPercent,
      });
    }
    return list;
  }, [node, inputs, outputs]);

  if (!node) return null;

  const isShapeNode = SHAPE_TYPES.has(node.type);
  const isCustomNode = node.type === 'core.custom';
  const isOutputNode = node.type === 'core.output';
  const isCardNode = node.type === 'core.card.table'
    || node.type === 'core.card.swimlane'
    || node.type === 'core.card.image'
    || node.type === 'core.card.code';
  const isResizable = RESIZABLE_TYPES.has(node.type);
  const customVariant = isCustomNode ? readStringProp(node.data.customProps ?? {}, ['shapeVariant'], 'card') : null;
  const usesFullBorderCard = !isShapeNode && !isCustomNode && !isOutputNode;
  const rotation = normalizeRotation(node.rotation);
  const width = node.width ?? definition?.defaultSize?.width ?? 180;
  const height = node.height ?? definition?.defaultSize?.height ?? 110;
  const accentColor = definition?.accentColor ?? '#6366f1';
  const customIconName = typeof node.data.customProps?.iconName === 'string' ? node.data.customProps.iconName : undefined;
  const NodeIcon = resolveNodeIcon(definition?.iconKey, node.type, customIconName);

  const commitTitle = () => {
    const nextTitle = titleDraft;
    if (isShapeNode) {
      if (nextTitle !== node.data.title) updateNodeData(node.id, { title: nextTitle });
    } else {
      const trimmed = nextTitle.trim();
      if (trimmed && trimmed !== node.data.title) updateNodeData(node.id, { title: trimmed });
    }
    setEditingTitle(false);
  };

  const handleRotationPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const rect = outerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    rotateCleanupRef.current?.();
    beginTransaction();

    const handlePointerMove = (moveEvent: PointerEvent) => {
      let deg = (Math.atan2(moveEvent.clientY - cy, moveEvent.clientX - cx) * 180) / Math.PI + 90;
      if (moveEvent.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      }
      setItemRotation('node', node.id, normalizeRotation(Math.round(deg)));
    };

    const cleanup = (commit: boolean) => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyDown);
      rotateCleanupRef.current = null;
      if (commit) commitTransaction();
      else cancelTransaction();
    };

    const handlePointerUp = () => cleanup(true);
    const handlePointerCancel = () => cleanup(false);
    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cleanup(false);
      }
    };

    rotateCleanupRef.current = () => cleanup(false);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyDown);
  };

  const leftPorts = resolvedHandles.filter((item) => item.side === 'left');
  const rightPorts = resolvedHandles.filter((item) => item.side === 'right');
  const topPorts = resolvedHandles.filter((item) => item.side === 'top');
  const bottomPorts = resolvedHandles.filter((item) => item.side === 'bottom');
  const hasExtensionBody = extensionBadges.length > 0;
  const showCompactPortsRow = !hasExtensionBody
    || leftPorts.length > 1
    || rightPorts.length > 1
    || leftPorts.some((item) => item.port.id !== 'in')
    || rightPorts.some((item) => item.port.id !== 'out');

  const titleEditor: TitleEditorProps = {
    title: node.data.title,
    editingTitle,
    titleDraft,
    setTitleDraft,
    inputRef,
    commitTitle,
    setEditingTitle,
  };

  const minWidth = node.type === 'core.card.swimlane' ? 220 : isCardNode ? 160 : 60;
  const minHeight = node.type === 'core.card.swimlane' ? 140 : isCardNode ? 90 : 28;
  const hideHandlesUntilHover = isShapeNode || (isCustomNode && (customVariant === 'diamond' || customVariant === 'hexagon'));

  return (
    <div
      ref={outerRef}
      className="group relative h-full w-full overflow-visible"
      data-node-id={id}
      data-node-error={hasNodeError ? 'true' : undefined}
      data-node-rotation={rotation}
    >
      {isResizable ? (
        <NodeResizer
          isVisible={selected}
          minWidth={minWidth}
          minHeight={minHeight}
          lineStyle={{ borderColor: '#6366f1' }}
          handleStyle={{ backgroundColor: '#6366f1', borderColor: '#ffffff', width: 8, height: 8 }}
          onResizeStart={() => beginTransaction()}
          onResize={(_event, params) => {
            updateNode(node.id, {
              position: { x: params.x, y: params.y },
              width: Math.round(params.width),
              height: Math.round(params.height),
            });
          }}
          onResizeEnd={() => commitTransaction()}
        />
      ) : null}

      <div
        className={`relative flex h-full w-full flex-col overflow-visible ${
          usesFullBorderCard
            ? `rounded-xl border ${
                node.type === 'core.card.swimlane'
                  ? 'bg-transparent'
                  : 'bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100'
              } shadow-[0_6px_20px_rgba(15,23,42,0.08)] transition-colors motion-reduce:transition-none dark:shadow-[0_8px_24px_rgba(2,6,23,0.45)] ${
                hasNodeError
                  ? selected
                    ? 'border-rose-500 ring-2 ring-rose-500/25'
                    : 'border-rose-400 ring-2 ring-rose-500/15 dark:border-rose-600'
                  : selected
                    ? 'border-indigo-500 ring-2 ring-indigo-500/25'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600'
              }`
            : ''
        }`}
        style={{
          transform: rotation !== 0 ? `rotate(${rotation}deg)` : undefined,
          transformOrigin: 'center center',
        }}
      >
        {usesFullBorderCard && node.type !== 'core.card.swimlane' ? (
          <span
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-[3.5px] rounded-l-xl"
            style={{ backgroundColor: hasNodeError ? '#ef4444' : accentColor }}
            aria-hidden="true"
          />
        ) : null}

        {selected ? (
          <div className="nokey pointer-events-auto absolute -top-9 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center">
            <button
              type="button"
              onPointerDown={handleRotationPointerDown}
              className="nodrag nopan nokey flex h-5 w-5 cursor-grab items-center justify-center rounded-full border border-indigo-300 bg-white text-indigo-600 shadow-sm transition-colors hover:bg-indigo-50 active:cursor-grabbing dark:border-indigo-500/60 dark:bg-slate-800 dark:text-indigo-300 dark:hover:bg-slate-700"
              title={`拖拽旋转（当前 ${Math.round(rotation)}°，按住 Shift 15° 吸附）`}
              aria-label="旋转节点"
              data-testid="node-rotate-handle"
            >
              <RotateCw size={11} />
            </button>
            <div className="nokey h-3.5 w-px bg-indigo-300 dark:bg-indigo-500/60" aria-hidden="true" />
          </div>
        ) : null}

        <NoteBadgeTooltip itemId={node.id} position="top-right" />

        {resolvedHandles.map(({ port, kind, side, rfPosition, localPercent }) => {
          const hasPortError = errorPortIds.has(port.id);
          const isInput = kind === 'input';
          return (
            <Handle
              key={`${kind}:${port.id}`}
              id={port.id}
              type={isInput ? 'target' : 'source'}
              position={rfPosition}
              style={portHandleStyle(side, localPercent)}
              title={`${port.label ?? port.id} (${side})`}
              className={`!z-20 !h-2.5 !w-2.5 !border-2 !border-white shadow-sm transition-all dark:!border-slate-900 ${
                hasPortError
                  ? '!bg-rose-500 ring-2 ring-rose-500/30 hover:!bg-rose-600'
                  : hideHandlesUntilHover
                    ? `${selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} !bg-indigo-500 hover:!scale-125`
                    : '!bg-slate-400 hover:!bg-indigo-500 dark:!bg-slate-500'
              }`}
              data-port-id={port.id}
              data-port-side={side}
              data-port-error={hasPortError ? 'true' : undefined}
            />
          );
        })}

        {isShapeNode ? (
          <ShapeVisual
            node={node}
            width={width}
            height={height}
            selected={selected}
            hasNodeError={hasNodeError}
            theme={theme}
            editingTitle={editingTitle}
            titleDraft={titleDraft}
            setTitleDraft={setTitleDraft}
            inputRef={inputRef}
            commitTitle={commitTitle}
            setEditingTitle={setEditingTitle}
          />
        ) : isOutputNode ? (
          <div
            className={`flex h-full w-full items-center justify-center gap-2.5 rounded-full border bg-white px-4 py-2 text-slate-900 shadow-[0_6px_20px_rgba(15,23,42,0.08)] dark:bg-slate-900 dark:text-slate-100 dark:shadow-[0_8px_24px_rgba(2,6,23,0.45)] ${
              hasNodeError
                ? 'border-rose-500 ring-2 ring-rose-500/20'
                : selected
                  ? 'border-indigo-500 ring-2 ring-indigo-500/25'
                  : 'border-rose-200 dark:border-rose-800/70'
            } ${hasNote ? 'pr-7' : ''}`}
          >
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
              style={{ backgroundColor: `${accentColor}1f`, color: accentColor }}
            >
              <NodeIcon size={14} strokeWidth={2} />
            </span>
            <div className="min-w-0 flex-1">
              <EditableNodeTitle {...titleEditor} />
              {node.data.description ? (
                <p className="line-clamp-1 px-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {node.data.description}
                </p>
              ) : null}
            </div>
            <span className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
              END
            </span>
          </div>
        ) : node.type === 'core.card.table' ? (
          <TableCardBody node={node} accentColor={accentColor} hasNote={hasNote} titleEditor={titleEditor} />
        ) : node.type === 'core.card.swimlane' ? (
          <SwimlaneCardBody node={node} accentColor={accentColor} hasNote={hasNote} titleEditor={titleEditor} />
        ) : node.type === 'core.card.image' ? (
          <ImageCardBody node={node} accentColor={accentColor} hasNote={hasNote} titleEditor={titleEditor} />
        ) : node.type === 'core.card.code' ? (
          <CodeCardBody node={node} accentColor={accentColor} hasNote={hasNote} titleEditor={titleEditor} />
        ) : isCustomNode ? (
          <CustomNodeBody
            node={node}
            definitionAccent={accentColor}
            NodeIcon={NodeIcon}
            selected={selected}
            hasNodeError={hasNodeError}
            hasNote={hasNote}
            theme={theme}
            titleEditor={titleEditor}
            leftPorts={leftPorts}
            rightPorts={rightPorts}
            topPorts={topPorts}
            bottomPorts={bottomPorts}
            errorPortIds={errorPortIds}
          />
        ) : (
          <>
            <div
              className={`flex items-center gap-2 border-b border-slate-100 py-2 pl-3.5 dark:border-slate-800 ${
                hasNote ? 'pr-6' : 'pr-3'
              }`}
            >
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                style={{
                  backgroundColor: `${accentColor}1a`,
                  color: accentColor,
                }}
              >
                <NodeIcon size={14} strokeWidth={2} />
              </span>
              <div className="min-w-0 flex-1">
                <EditableNodeTitle {...titleEditor} />
                {node.data.description && !hasExtensionBody ? (
                  <p className="mt-0.5 line-clamp-1 px-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {node.data.description}
                  </p>
                ) : null}
              </div>
            </div>

            {topPorts.length > 0 ? (
              <div className="border-b border-slate-100/80 dark:border-slate-800">
                <PortBadgesList ports={topPorts} errorPortIds={errorPortIds} prefix="↑" />
              </div>
            ) : null}

            {showCompactPortsRow && (leftPorts.length > 0 || rightPorts.length > 0) ? (
              <div className="flex items-center justify-between gap-2 px-3 py-1.5">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {leftPorts.map(({ port, kind }) => (
                    <span
                      key={`${kind}:${port.id}`}
                      className={`truncate text-[11px] font-medium ${
                        errorPortIds.has(port.id)
                          ? 'font-semibold text-rose-600 dark:text-rose-300'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {port.label ?? port.id}
                    </span>
                  ))}
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-end gap-0.5">
                  {rightPorts.map(({ port, kind }) => (
                    <span
                      key={`${kind}:${port.id}`}
                      className={`truncate text-right text-[11px] font-medium ${
                        errorPortIds.has(port.id)
                          ? 'font-semibold text-rose-600 dark:text-rose-300'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {port.label ?? port.id}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {bottomPorts.length > 0 ? (
              <div className="border-t border-slate-100/80 dark:border-slate-800">
                <PortBadgesList ports={bottomPorts} errorPortIds={errorPortIds} prefix="↓" />
              </div>
            ) : null}

            {hasExtensionBody ? (
              <div className="flex flex-1 flex-col justify-center gap-1.5 px-3 py-2 pl-3.5">
                {extensionBadges.map((badge, index) => (
                  <div key={index} className="min-w-0 w-full">
                    {badge}
                  </div>
                ))}
              </div>
            ) : customEntries.length > 0 ? (
              <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 pl-3.5 dark:border-slate-800 dark:bg-slate-800/40">
                {customEntries.map(([key, value]) => (
                  <span
                    key={key}
                    className="max-w-[130px] truncate rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                    title={`${key}: ${formatCustomValue(value)}`}
                  >
                    <span className="font-medium text-slate-500 dark:text-slate-400">{key}</span>
                    <span className="mx-1 text-slate-400 dark:text-slate-500">=</span>
                    {formatCustomValue(value)}
                  </span>
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
