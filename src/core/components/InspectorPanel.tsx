import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  BookmarkPlus,
  BoxSelect,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Eye,
  FileText,
  GitBranch,
  Image as ImageIcon,
  Layers3,
  MessageSquareText,
  MoveHorizontal,
  MoveVertical,
  Palette,
  Plus,
  RotateCw,
  Save,
  SquareDashed,
  StickyNote,
  Trash2,
  Upload,
  UserMinus,
  X,
} from 'lucide-react';
import { ANNOTATION_COLOR_OPTIONS } from '../annotations/colors';
import { MarkdownPreview } from '../annotations/MarkdownPreview';
import { normalizeRotation } from '../engine/geometry';
import { extensionRegistry, nodeRegistry, useCustomTemplateStore } from '../registry';
import { useFlowStore } from '../store';
import type {
  AlignMode,
  CoreNode,
  EdgeArrowStyle,
  EdgePathStyle,
  FlowPort,
  PortSide,
} from '../types';
import { createId, nowIso } from '../utils/id';
import { CUSTOM_NODE_ICON_OPTIONS, CUSTOM_NODE_STYLE_KEYS, isSafeImageSrc } from './GenericNode';

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="border-b border-slate-200 px-4 py-3.5 last:border-b-0 dark:border-slate-800">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function TextField({
  label,
  value,
  onCommit,
  placeholder,
  multiline = false,
  rows = 3,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    if (draft !== value) onCommit(draft);
  };

  const sharedClass = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 outline-none transition-colors placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500';

  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
      {multiline ? (
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          rows={rows}
          placeholder={placeholder}
          className={`${sharedClass} resize-y leading-5`}
        />
      ) : (
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              setDraft(value);
            }
          }}
          placeholder={placeholder}
          className={sharedClass}
        />
      )}
    </label>
  );
}

function NumberField({
  label,
  value,
  onCommit,
  min,
  step = 1,
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  step?: number;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const next = Number(draft);
    if (!Number.isFinite(next) || (min !== undefined && next < min)) {
      setDraft(String(value));
      return;
    }
    if (next !== value) onCommit(next);
  };

  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
      <input
        type="number"
        value={draft}
        min={min}
        step={step}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            setDraft(String(value));
          }
        }}
        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs tabular-nums text-slate-800 outline-none transition-colors focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
      />
    </label>
  );
}

function ColorSwatches({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div>
      <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">配色</span>
      <div className="flex flex-wrap gap-2">
        {ANNOTATION_COLOR_OPTIONS.map((option) => {
          const active = value.toLowerCase() === option.background.toLowerCase();
          return (
            <button
              key={option.id}
              type="button"
              title={option.label}
              aria-label={option.label}
              aria-pressed={active}
              onClick={() => onChange(option.background)}
              className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 motion-reduce:transition-none dark:focus-visible:ring-offset-slate-900 ${
                active ? 'border-indigo-500 ring-2 ring-indigo-500/20' : 'border-white dark:border-slate-700'
              }`}
              style={{ backgroundColor: option.background, boxShadow: `0 0 0 1px ${option.border}55` }}
            />
          );
        })}
      </div>
    </div>
  );
}

function DeleteButton({ label, onDelete }: { label: string; onDelete: () => void }) {
  return (
    <button
      type="button"
      onClick={onDelete}
      className="flex w-full items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:ring-offset-2 motion-reduce:transition-none dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-950/80"
    >
      <Trash2 size={13} />
      {label}
    </button>
  );
}

function ItemNoteEditor({ itemId }: { itemId: string }) {
  const note = useFlowStore((state) => state.itemNotes[itemId]);
  const setItemNote = useFlowStore((state) => state.setItemNote);
  const [mode, setMode] = useState<'edit' | 'preview'>(note?.content ? 'preview' : 'edit');
  const [content, setContent] = useState(note?.content ?? '');
  const [author, setAuthor] = useState(note?.author ?? '');
  const [exportAsCodeComment, setExportAsCodeComment] = useState(note?.exportAsCodeComment ?? false);

  useEffect(() => {
    setContent(note?.content ?? '');
    setAuthor(note?.author ?? '');
    setExportAsCodeComment(note?.exportAsCodeComment ?? false);
    setMode(note?.content ? 'preview' : 'edit');
    // Reset only when switching items; external note updates should not erase an active draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  const dirty = content !== (note?.content ?? '')
    || author !== (note?.author ?? '')
    || exportAsCodeComment !== (note?.exportAsCodeComment ?? false);

  const save = () => {
    const nextContent = content.trim();
    setItemNote(itemId, nextContent
      ? {
          content: nextContent,
          author: author.trim() || undefined,
          updatedAt: nowIso(),
          exportAsCodeComment,
        }
      : null);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
        <button
          type="button"
          onClick={() => setMode('edit')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors motion-reduce:transition-none ${
            mode === 'edit'
              ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100'
              : 'text-slate-600 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <FileText size={12} />编辑
        </button>
        <button
          type="button"
          onClick={() => setMode('preview')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors motion-reduce:transition-none ${
            mode === 'preview'
              ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100'
              : 'text-slate-600 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <Eye size={12} />预览
        </button>
      </div>

      {mode === 'edit' ? (
        <textarea
          value={content}
          onChange={(event) => setContent(event.target.value)}
          rows={5}
          placeholder="记录节点或连线的说明，支持 Markdown…"
          className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs leading-5 text-slate-800 outline-none transition-colors placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
        />
      ) : (
        <div className="min-h-28 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/60">
          <MarkdownPreview content={content} variant="compact" emptyPlaceholder="暂无批注内容" />
        </div>
      )}

      <label className="block">
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">作者</span>
        <input
          value={author}
          onChange={(event) => setAuthor(event.target.value)}
          placeholder="可选"
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 outline-none transition-colors placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
        />
      </label>

      <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
        <input
          type="checkbox"
          checked={exportAsCodeComment}
          onChange={(event) => setExportAsCodeComment(event.target.checked)}
          className="mt-0.5 h-3.5 w-3.5 accent-indigo-600"
        />
        <span className="text-[11px] leading-4 text-slate-600 dark:text-slate-300">导出为代码注释</span>
      </label>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={!dirty && !note}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
        >
          <Save size={12} />保存批注
        </button>
        {note ? (
          <button
            type="button"
            onClick={() => {
              setContent('');
              setAuthor('');
              setExportAsCodeComment(false);
              setItemNote(itemId, null);
            }}
            className="flex items-center justify-center rounded-lg border border-slate-200 px-2.5 py-2 text-slate-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-rose-800 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
            aria-label="删除批注"
            title="删除批注"
          >
            <Trash2 size={13} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

type CustomPropRow = { rowId: string; key: string; value: string };

function stringifyCustomValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseCustomValue(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function CustomPropsEditor({
  value,
  onChange,
  hiddenKeys,
}: {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  hiddenKeys?: Set<string>;
}) {
  const rowCounter = useRef(0);
  const makeRow = (key = '', rawValue = ''): CustomPropRow => ({
    rowId: `prop-${++rowCounter.current}`,
    key,
    value: rawValue,
  });
  const visibleEntries = (source: Record<string, unknown>) =>
    Object.entries(source).filter(([key]) => !hiddenKeys?.has(key));

  const [rows, setRows] = useState<CustomPropRow[]>(() =>
    visibleEntries(value).map(([key, raw]) => makeRow(key, stringifyCustomValue(raw))),
  );

  useEffect(() => {
    setRows((current) => {
      const remaining = [...current];
      const nextRows = visibleEntries(value).map(([key, raw]) => {
        const matchIndex = remaining.findIndex((row) => row.key === key);
        const matched = matchIndex >= 0 ? remaining.splice(matchIndex, 1)[0] : undefined;
        return matched
          ? { ...matched, key, value: stringifyCustomValue(raw) }
          : makeRow(key, stringifyCustomValue(raw));
      });

      // Keep row identity stable when an external update renames or replaces a key.
      // This prevents a blur-triggered commit from remounting the next focused input.
      const matchedIds = new Set(current.filter((row) => nextRows.some((next) => next.rowId === row.rowId)).map((row) => row.rowId));
      for (const row of nextRows) {
        if (matchedIds.has(row.rowId)) continue;
        const fallback = remaining.shift();
        if (!fallback) break;
        matchedIds.add(fallback.rowId);
        row.rowId = fallback.rowId;
      }
      return nextRows;
    });
    // Rows are local drafts; rebuild only when the external custom-props value changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const commit = (nextRows: CustomPropRow[]) => {
    const next: Record<string, unknown> = {};
    if (hiddenKeys) {
      for (const [key, raw] of Object.entries(value)) {
        if (hiddenKeys.has(key)) next[key] = raw;
      }
    }
    for (const row of nextRows) {
      const key = row.key.trim();
      if (key && !hiddenKeys?.has(key)) next[key] = parseCustomValue(row.value);
    }
    onChange(next);
  };

  const updateRow = (rowId: string, patch: Partial<CustomPropRow>) => {
    setRows((current) => current.map((row) => row.rowId === rowId ? { ...row, ...patch } : row));
  };

  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={row.rowId} className="flex items-center gap-1.5">
          <input
            value={row.key}
            onChange={(event) => updateRow(row.rowId, { key: event.target.value })}
            onBlur={() => commit(rows)}
            placeholder="键"
            aria-label={`自定义属性 ${index + 1} 键`}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            value={row.value}
            onChange={(event) => updateRow(row.rowId, { value: event.target.value })}
            onBlur={() => commit(rows)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            placeholder="值"
            aria-label={`自定义属性 ${index + 1} 值`}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => {
              const next = rows.filter((candidate) => candidate.rowId !== row.rowId);
              setRows(next);
              commit(next);
            }}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
            aria-label={`删除自定义属性 ${row.key || index + 1}`}
            title="删除属性"
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => setRows((current) => [...current, makeRow()])}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-slate-800"
      >
        <Plus size={12} />添加属性
      </button>
      <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">值支持文本、数字、布尔值或 JSON；失焦后保存。</p>
    </div>
  );
}

function PortsEditor({
  title,
  ports,
  onChange,
}: {
  title: string;
  ports: FlowPort[];
  onChange: (ports: FlowPort[]) => void;
}) {
  const prefix = title === '输入端口' ? 'in' : 'out';
  const addPort = () => {
    let index = ports.length + 1;
    while (ports.some((port) => port.id === `${prefix}-${index}`)) index += 1;
    onChange([...ports, { id: `${prefix}-${index}`, label: `${title === '输入端口' ? '输入' : '输出'} ${index}` }]);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">{title}</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">{ports.length}</span>
      </div>
      {ports.map((port) => (
        <div key={port.id} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-800/70">
          <span className="w-12 shrink-0 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400" title={port.id}>{port.id}</span>
          <input
            value={port.label ?? ''}
            onChange={(event) => onChange(ports.map((candidate) => candidate.id === port.id ? { ...candidate, label: event.target.value } : candidate))}
            placeholder="端口标签"
            aria-label={`${title} ${port.id} 标签`}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => onChange(ports.filter((candidate) => candidate.id !== port.id))}
            className="rounded p-1 text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
            aria-label={`删除${title} ${port.id}`}
            title="删除端口"
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addPort}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-slate-800"
      >
        <Plus size={12} />添加{title === '输入端口' ? '输入' : '输出'}端口
      </button>
    </div>
  );
}

function RotationEditor({
  rotation,
  onChange,
}: {
  rotation?: number;
  onChange: (nextRotation: number) => void;
}) {
  const current = normalizeRotation(rotation);
  return (
    <div className="space-y-2">
      <NumberField
        label="旋转角度 (°)"
        value={Math.round(current * 100) / 100}
        onCommit={(next) => onChange(normalizeRotation(next))}
      />
      <div className="grid grid-cols-4 gap-1.5">
        {[0, 90, 180, 270].map((angle) => {
          const active = Math.abs(current - angle) < 0.01;
          return (
            <button
              key={angle}
              type="button"
              onClick={() => onChange(angle)}
              className={`flex items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                active
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              <RotateCw size={10} />
              {angle}°
            </button>
          );
        })}
      </div>
    </div>
  );
}

const PORT_SIDE_LABELS: Record<PortSide, string> = {
  left: '左',
  right: '右',
  top: '上',
  bottom: '下',
};

function MiniPortSideDiagram({
  portName,
  currentSide,
  onSelect,
}: {
  portName: string;
  currentSide: PortSide;
  onSelect: (side: PortSide) => void;
}) {
  const sideBtnClass = (side: PortSide) => {
    const active = currentSide === side;
    return active
      ? 'bg-indigo-600 ring-2 ring-indigo-500/30 dark:bg-indigo-400'
      : 'bg-slate-300 hover:bg-indigo-400 dark:bg-slate-600 dark:hover:bg-indigo-400';
  };

  return (
    <div className="relative flex h-11 w-16 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white shadow-inner dark:border-slate-600 dark:bg-slate-900">
      <button
        type="button"
        onClick={() => onSelect('top')}
        aria-pressed={currentSide === 'top'}
        aria-label={`${portName} 放在上边`}
        title="放在上边 (top)"
        className={`absolute left-2.5 right-2.5 top-0 h-2 -translate-y-1/2 cursor-pointer rounded-full transition-colors ${sideBtnClass('top')}`}
      />
      <button
        type="button"
        onClick={() => onSelect('right')}
        aria-pressed={currentSide === 'right'}
        aria-label={`${portName} 放在右边`}
        title="放在右边 (right)"
        className={`absolute bottom-2 top-2 right-0 w-2 translate-x-1/2 cursor-pointer rounded-full transition-colors ${sideBtnClass('right')}`}
      />
      <button
        type="button"
        onClick={() => onSelect('bottom')}
        aria-pressed={currentSide === 'bottom'}
        aria-label={`${portName} 放在下边`}
        title="放在下边 (bottom)"
        className={`absolute bottom-0 left-2.5 right-2.5 h-2 translate-y-1/2 cursor-pointer rounded-full transition-colors ${sideBtnClass('bottom')}`}
      />
      <button
        type="button"
        onClick={() => onSelect('left')}
        aria-pressed={currentSide === 'left'}
        aria-label={`${portName} 放在左边`}
        title="放在左边 (left)"
        className={`absolute bottom-2 left-0 top-2 w-2 -translate-x-1/2 cursor-pointer rounded-full transition-colors ${sideBtnClass('left')}`}
      />
      <span className="select-none text-[11px] font-semibold text-slate-600 dark:text-slate-300">
        {PORT_SIDE_LABELS[currentSide]}
      </span>
    </div>
  );
}

function PortPositionsEditor({
  nodeId,
  inputs,
  outputs,
}: {
  nodeId: string;
  inputs: FlowPort[];
  outputs: FlowPort[];
}) {
  const rows: Array<{ kind: 'input' | 'output'; port: FlowPort }> = [
    ...inputs.map((port) => ({ kind: 'input' as const, port })),
    ...outputs.map((port) => ({ kind: 'output' as const, port })),
  ];
  if (rows.length === 0) return null;

  return (
    <div className="space-y-2.5">
      {rows.map(({ kind, port }) => {
        const currentSide: PortSide = port.position ?? (kind === 'input' ? 'left' : 'right');
        const portName = port.label ?? port.id;
        return (
          <div
            key={`${kind}:${port.id}`}
            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/60"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">{portName}</div>
              <div className="mt-1 flex items-center gap-1.5">
                <span className="rounded bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                  {kind === 'input' ? '输入' : '输出'}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  方向：{PORT_SIDE_LABELS[currentSide]}
                </span>
              </div>
            </div>
            <MiniPortSideDiagram
              portName={portName}
              currentSide={currentSide}
              onSelect={(side) => useFlowStore.getState().setNodePortPosition(nodeId, kind, port.id, side, port.offset)}
            />
          </div>
        );
      })}
    </div>
  );
}

function ShapeStyleEditor({ node }: { node: CoreNode }) {
  const props = node.data.customProps ?? {};
  const isConnector = node.type === 'core.shape.line'
    || node.type === 'core.shape.arrow'
    || node.type === 'core.shape.double_arrow';
  const fillColor = typeof props.fillColor === 'string'
    ? props.fillColor
    : (node.type === 'core.shape.text' ? 'transparent' : '#ffffff');
  const strokeColor = typeof props.strokeColor === 'string'
    ? props.strokeColor
    : (node.type === 'core.shape.text' ? 'transparent' : '#334155');
  const strokeWidth = typeof props.strokeWidth === 'number'
    ? props.strokeWidth
    : (node.type === 'core.shape.text' ? 0 : 2);
  const dashed = Boolean(props.dashed);
  const fontSize = typeof props.fontSize === 'number' ? props.fontSize : 14;
  const textColor = typeof props.textColor === 'string' ? props.textColor : '#0f172a';

  const patchProps = (patch: Record<string, unknown>) => {
    const latest = useFlowStore.getState().nodes.find((candidate) => candidate.id === node.id);
    const currentProps = latest?.data.customProps ?? props;
    useFlowStore.getState().updateNodeData(node.id, {
      customProps: { ...currentProps, ...patch },
    });
  };

  return (
    <div className="space-y-3">
      {!isConnector ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">填充颜色</span>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              value={/^#[0-9a-fA-F]{6}$/.test(fillColor) ? fillColor : '#ffffff'}
              onChange={(event) => patchProps({ fillColor: event.target.value })}
              className="h-6 w-8 cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
              aria-label="填充颜色"
            />
            <button
              type="button"
              onClick={() => patchProps({ fillColor: 'transparent' })}
              className={`rounded border px-2 py-0.5 text-[11px] ${
                fillColor === 'transparent'
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              透明
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">线条/边框色</span>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(strokeColor) ? strokeColor : '#334155'}
            onChange={(event) => patchProps({ strokeColor: event.target.value, ...(strokeWidth === 0 ? { strokeWidth: 2 } : {}) })}
            className="h-6 w-8 cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
            aria-label="描边颜色"
          />
          <button
            type="button"
            onClick={() => patchProps({ strokeColor: 'transparent', strokeWidth: 0 })}
            className={`rounded border px-2 py-0.5 text-[11px] ${
              strokeColor === 'transparent' || strokeWidth === 0
                ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            无边框
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <NumberField
          label="线宽"
          value={strokeWidth}
          min={0}
          step={0.5}
          onCommit={(next) => patchProps({ strokeWidth: next })}
        />
        <NumberField
          label="字号"
          value={fontSize}
          min={11}
          step={1}
          onCommit={(next) => patchProps({ fontSize: next })}
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">文字颜色</span>
        <input
          type="color"
          value={/^#[0-9a-fA-F]{6}$/.test(textColor) ? textColor : '#0f172a'}
          onChange={(event) => patchProps({ textColor: event.target.value })}
          className="h-6 w-8 cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
          aria-label="文字颜色"
        />
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
        <span>虚线描边</span>
        <input
          type="checkbox"
          checked={dashed}
          onChange={(event) => patchProps({ dashed: event.target.checked })}
          className="h-4 w-4 accent-indigo-600"
        />
      </label>

      {node.type === 'core.shape.callout' ? (
        <div>
          <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">气泡尾尖方向</span>
          <div className="grid grid-cols-3 gap-1">
            {([
              { value: 'top-left', label: '左上' },
              { value: 'top-right', label: '右上' },
              { value: 'left', label: '左侧' },
              { value: 'bottom-left', label: '左下' },
              { value: 'bottom-right', label: '右下' },
              { value: 'right', label: '右侧' },
            ] as const).map((option) => {
              const active = (props.tailDirection ?? 'bottom-left') === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => patchProps({ tailDirection: option.value })}
                  className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function patchNodeCustomProps(nodeId: string, patch: Record<string, unknown>) {
  const latest = useFlowStore.getState().nodes.find((candidate) => candidate.id === nodeId);
  if (!latest) return;
  useFlowStore.getState().updateNodeData(nodeId, {
    customProps: { ...(latest.data.customProps ?? {}), ...patch },
  });
}

interface TableRowDraft {
  id: string;
  name: string;
  type: string;
  pk: boolean;
}

function TableCardEditor({ node }: { node: CoreNode }) {
  const rawRows = Array.isArray(node.data.customProps?.rows) ? node.data.customProps.rows : [];
  const rows: TableRowDraft[] = rawRows
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
    .map((row, index) => ({
      id: typeof row.id === 'string' && row.id ? row.id : `row_${index + 1}`,
      name: typeof row.name === 'string' ? row.name : '',
      type: typeof row.type === 'string' ? row.type : 'string',
      pk: Boolean(row.pk),
    }));

  const commitRows = (nextRows: TableRowDraft[]) => {
    patchNodeCustomProps(node.id, { rows: nextRows });
  };

  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={row.id} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-1.5 dark:border-slate-700 dark:bg-slate-800/60">
          <button
            type="button"
            onClick={() => commitRows(rows.map((item) => item.id === row.id ? { ...item, pk: !item.pk } : item))}
            aria-pressed={row.pk}
            title="设为主键 (PK)"
            className={`shrink-0 rounded px-1.5 py-1 text-[11px] font-bold transition-colors ${
              row.pk
                ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-900/60 dark:text-amber-200 dark:ring-amber-700'
                : 'bg-white text-slate-400 ring-1 ring-slate-200 hover:text-slate-700 dark:bg-slate-900 dark:text-slate-500 dark:ring-slate-700'
            }`}
          >
            PK
          </button>
          <input
            value={row.name}
            onChange={(event) => commitRows(rows.map((item) => item.id === row.id ? { ...item, name: event.target.value } : item))}
            placeholder={`字段 ${index + 1}`}
            aria-label={`字段 ${index + 1} 名称`}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <input
            value={row.type}
            onChange={(event) => commitRows(rows.map((item) => item.id === row.id ? { ...item, type: event.target.value } : item))}
            placeholder="类型"
            aria-label={`字段 ${index + 1} 类型`}
            className="w-20 shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-700 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          />
          <button
            type="button"
            onClick={() => commitRows(rows.filter((item) => item.id !== row.id))}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
            aria-label={`删除字段 ${row.name || index + 1}`}
            title="删除字段"
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => commitRows([
          ...rows,
          { id: createId('row').replace('row-', 'row_'), name: `field_${rows.length + 1}`, type: 'varchar', pk: false },
        ])}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-slate-800"
      >
        <Plus size={12} />添加字段
      </button>
    </div>
  );
}

interface SwimlaneDraft {
  id: string;
  title: string;
  color: string;
}

const LANE_COLOR_SWATCHES = ['#e0e7ff', '#dbeafe', '#dcfce7', '#fef3c7', '#fce7f3'];

function SwimlaneCardEditor({ node }: { node: CoreNode }) {
  const props = node.data.customProps ?? {};
  const orientation = props.orientation === 'vertical' ? 'vertical' : 'horizontal';
  const rawLanes = Array.isArray(props.lanes) ? props.lanes : [];
  const lanes: SwimlaneDraft[] = rawLanes
    .filter((lane): lane is Record<string, unknown> => Boolean(lane && typeof lane === 'object'))
    .map((lane, index) => ({
      id: typeof lane.id === 'string' && lane.id ? lane.id : `lane_${index + 1}`,
      title: typeof lane.title === 'string' ? lane.title : `泳道 ${index + 1}`,
      color: typeof lane.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(lane.color) ? lane.color : '#e0e7ff',
    }));

  const commitLanes = (nextLanes: SwimlaneDraft[]) => {
    patchNodeCustomProps(node.id, { lanes: nextLanes });
  };

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">泳道方向</span>
        <div className="grid grid-cols-2 gap-1.5">
          {([
            { value: 'horizontal', label: '横向泳道' },
            { value: 'vertical', label: '纵向泳道' },
          ] as const).map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => patchNodeCustomProps(node.id, { orientation: option.value })}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                orientation === option.value
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">泳道分区 ({lanes.length})</span>
        {lanes.map((lane, index) => (
          <div key={lane.id} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-1.5 dark:border-slate-700 dark:bg-slate-800/60">
            <input
              type="color"
              value={lane.color}
              onChange={(event) => commitLanes(lanes.map((item) => item.id === lane.id ? { ...item, color: event.target.value } : item))}
              className="h-7 w-7 shrink-0 cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900"
              aria-label={`泳道 ${index + 1} 颜色`}
            />
            <input
              value={lane.title}
              onChange={(event) => commitLanes(lanes.map((item) => item.id === lane.id ? { ...item, title: event.target.value } : item))}
              placeholder={`泳道 ${index + 1}`}
              aria-label={`泳道 ${index + 1} 名称`}
              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={lanes.length <= 1}
              onClick={() => commitLanes(lanes.filter((item) => item.id !== lane.id))}
              className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
              aria-label={`删除泳道 ${lane.title || index + 1}`}
              title="删除泳道"
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => commitLanes([
            ...lanes,
            {
              id: createId('lane').replace('lane-', 'lane_'),
              title: `泳道 ${lanes.length + 1}`,
              color: LANE_COLOR_SWATCHES[lanes.length % LANE_COLOR_SWATCHES.length],
            },
          ])}
          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-slate-800"
        >
          <Plus size={12} />添加泳道
        </button>
      </div>
    </div>
  );
}

function ImageCardEditor({ node }: { node: CoreNode }) {
  const props = node.data.customProps ?? {};
  const src = typeof props.src === 'string' ? props.src : '';
  const alt = typeof props.alt === 'string' ? props.alt : '';
  const fit = props.fit === 'cover' ? 'cover' : 'contain';
  const showCaption = typeof props.showCaption === 'boolean' ? props.showCaption : true;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [statusMessage, setStatusMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|gif|webp|svg+xml)$/i.test(file.type)) {
      setStatusMessage({ tone: 'error', text: '仅支持 PNG / JPG / GIF / WebP / SVG 图片' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setStatusMessage({ tone: 'error', text: '图片大小不能超过 2MB' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!isSafeImageSrc(dataUrl)) {
        setStatusMessage({ tone: 'error', text: '图片数据安全校验未通过' });
        return;
      }
      patchNodeCustomProps(node.id, { src: dataUrl });
      setStatusMessage({ tone: 'success', text: `已上传 ${file.name}` });
    };
    reader.onerror = () => {
      setStatusMessage({ tone: 'error', text: '读取本地图片失败' });
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500"
        >
          <Upload size={13} />上传本地图片
        </button>
        {src ? (
          <button
            type="button"
            onClick={() => {
              patchNodeCustomProps(node.id, { src: '' });
              setStatusMessage(null);
            }}
            className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
          >
            清空
          </button>
        ) : null}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
          className="hidden"
          onChange={(event) => {
            handleFileChange(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>

      <TextField
        label="图片 URL 或 Base64 Data URL"
        value={src}
        placeholder="https://... 或粘贴图片"
        onCommit={(nextSrc) => {
          const trimmed = nextSrc.trim();
          if (trimmed && !isSafeImageSrc(trimmed)) {
            setStatusMessage({ tone: 'error', text: '拒绝不安全地址：仅允许 http(s):// 或安全图片 Data URL' });
            return;
          }
          setStatusMessage(null);
          patchNodeCustomProps(node.id, { src: trimmed });
        }}
      />

      {statusMessage ? (
        <p
          className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${
            statusMessage.tone === 'error'
              ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
              : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
          }`}
        >
          <ImageIcon size={12} className="shrink-0" />
          <span>{statusMessage.text}</span>
        </p>
      ) : null}

      <TextField
        label="替代文本 (alt)"
        value={alt}
        placeholder="图片说明"
        onCommit={(nextAlt) => patchNodeCustomProps(node.id, { alt: nextAlt })}
      />

      <div>
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">填充模式</span>
        <div className="grid grid-cols-2 gap-1.5">
          {([
            { value: 'contain', label: '完整适应 (contain)' },
            { value: 'cover', label: '填满裁剪 (cover)' },
          ] as const).map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => patchNodeCustomProps(node.id, { fit: option.value })}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                fit === option.value
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
        <span>显示标题栏</span>
        <input
          type="checkbox"
          checked={showCaption}
          onChange={(event) => patchNodeCustomProps(node.id, { showCaption: event.target.checked })}
          className="h-4 w-4 accent-indigo-600"
        />
      </label>
    </div>
  );
}

const CODE_LANGUAGES = [
  { value: 'python', label: 'Python' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'sql', label: 'SQL' },
  { value: 'json', label: 'JSON' },
  { value: 'bash', label: 'Bash' },
  { value: 'text', label: '纯文本 / 公式' },
] as const;

function CodeCardEditor({ node }: { node: CoreNode }) {
  const props = node.data.customProps ?? {};
  const language = typeof props.language === 'string' ? props.language : 'python';
  const code = typeof props.code === 'string' ? props.code : '';
  const showLineNumbers = typeof props.showLineNumbers === 'boolean' ? props.showLineNumbers : true;
  const [draft, setDraft] = useState(code);

  useEffect(() => setDraft(code), [code, node.id]);

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">语言</span>
        <select
          value={language}
          onChange={(event) => patchNodeCustomProps(node.id, { language: event.target.value })}
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          {CODE_LANGUAGES.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">代码内容</span>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft !== code) patchNodeCustomProps(node.id, { code: draft });
          }}
          rows={7}
          spellCheck={false}
          placeholder="输入代码、SQL 或公式…"
          className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs leading-5 text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
      </label>

      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
        <span>显示行号</span>
        <input
          type="checkbox"
          checked={showLineNumbers}
          onChange={(event) => patchNodeCustomProps(node.id, { showLineNumbers: event.target.checked })}
          className="h-4 w-4 accent-indigo-600"
        />
      </label>
    </div>
  );
}

const CUSTOM_SHAPE_VARIANTS = [
  { value: 'card', label: '卡片' },
  { value: 'pill', label: '胶囊' },
  { value: 'rect', label: '矩形' },
  { value: 'diamond', label: '菱形' },
  { value: 'hexagon', label: '六边形' },
] as const;

function CustomNodeEditor({ node }: { node: CoreNode }) {
  const props = node.data.customProps ?? {};
  const shapeVariant = typeof props.shapeVariant === 'string' ? props.shapeVariant : 'card';
  const badge = typeof props.badge === 'string' ? props.badge : '';
  const iconName = typeof props.iconName === 'string' ? props.iconName : 'sparkles';
  const accentColor = typeof props.accentColor === 'string' ? props.accentColor : '#4f46e5';
  const fillColor = typeof props.fillColor === 'string' ? props.fillColor : '#ffffff';
  const strokeColor = typeof props.strokeColor === 'string' ? props.strokeColor : '#4f46e5';

  const [templateName, setTemplateName] = useState(node.data.title || '自定义模板');
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setTemplateName(node.data.title || '自定义模板');
    setSavedNotice(false);
  }, [node.id]);

  const handleSaveTemplate = () => {
    const latest = useFlowStore.getState().nodes.find((candidate) => candidate.id === node.id) ?? node;
    useCustomTemplateStore.getState().saveTemplateFromNode(latest, templateName);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  };

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">外形样式</span>
        <div className="grid grid-cols-3 gap-1">
          {CUSTOM_SHAPE_VARIANTS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => patchNodeCustomProps(node.id, { shapeVariant: option.value })}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                shapeVariant === option.value
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <TextField
        label="徽章标签"
        value={badge}
        placeholder="例如：API / Service / Custom"
        onCommit={(nextBadge) => patchNodeCustomProps(node.id, { badge: nextBadge.trim() })}
      />

      <div>
        <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">内置图标 (12)</span>
        <div className="grid grid-cols-4 gap-1.5">
          {CUSTOM_NODE_ICON_OPTIONS.map(({ id, label, icon: Icon }) => {
            const active = iconName === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => patchNodeCustomProps(node.id, { iconName: id })}
                title={label}
                aria-label={`图标 ${label}`}
                aria-pressed={active}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[11px] transition-colors ${
                  active
                    ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                <Icon size={14} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">强调色</span>
          <input
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : '#4f46e5'}
            onChange={(event) => patchNodeCustomProps(node.id, { accentColor: event.target.value })}
            className="h-8 w-full cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
            aria-label="自定义节点强调色"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">填充色</span>
          <input
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(fillColor) ? fillColor : '#ffffff'}
            onChange={(event) => patchNodeCustomProps(node.id, { fillColor: event.target.value })}
            className="h-8 w-full cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
            aria-label="自定义节点填充色"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">边框色</span>
          <input
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(strokeColor) ? strokeColor : '#4f46e5'}
            onChange={(event) => patchNodeCustomProps(node.id, { strokeColor: event.target.value })}
            className="h-8 w-full cursor-pointer rounded border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800"
            aria-label="自定义节点边框色"
          />
        </label>
      </div>

      <div className="space-y-2 rounded-lg border border-indigo-200/80 bg-indigo-50/50 p-2.5 dark:border-indigo-900/70 dark:bg-indigo-950/30">
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">模板名称</span>
          <input
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
            placeholder="输入模板名称"
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </label>
        <button
          type="button"
          onClick={handleSaveTemplate}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
        >
          {savedNotice ? <Check size={13} /> : <BookmarkPlus size={13} />}
          {savedNotice ? '已保存至节点库' : '保存为自定义模板'}
        </button>
      </div>
    </div>
  );
}

const QUICK_ALIGN_OPTIONS: Array<{ mode: AlignMode; label: string; icon: typeof AlignStartVertical }> = [
  { mode: 'left', label: '左对齐', icon: AlignStartVertical },
  { mode: 'center-x', label: '水平居中', icon: AlignCenterVertical },
  { mode: 'right', label: '右对齐', icon: AlignEndVertical },
  { mode: 'top', label: '顶对齐', icon: AlignStartHorizontal },
  { mode: 'center-y', label: '垂直居中', icon: AlignCenterHorizontal },
  { mode: 'bottom', label: '底对齐', icon: AlignEndHorizontal },
];

function QuickAlignSection({ count }: { count: number }) {
  if (count < 2) return null;
  return (
    <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">对齐与分布</div>
      <div className="grid grid-cols-3 gap-1">
        {QUICK_ALIGN_OPTIONS.map(({ mode, label, icon: Icon }) => (
          <button
            key={mode}
            type="button"
            onClick={() => useFlowStore.getState().alignSelectedItems(mode)}
            className="flex flex-col items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-1 py-1.5 text-[11px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-slate-700"
            title={label}
          >
            <Icon size={13} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={count < 3}
          onClick={() => useFlowStore.getState().distributeSelectedItems('x')}
          className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <AlignHorizontalDistributeCenter size={12} />水平等距
        </button>
        <button
          type="button"
          disabled={count < 3}
          onClick={() => useFlowStore.getState().distributeSelectedItems('y')}
          className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <AlignVerticalDistributeCenter size={12} />垂直等距
        </button>
        <button
          type="button"
          onClick={() => useFlowStore.getState().matchSelectedSize('width')}
          className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <MoveHorizontal size={12} />等宽
        </button>
        <button
          type="button"
          onClick={() => useFlowStore.getState().matchSelectedSize('height')}
          className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <MoveVertical size={12} />等高
        </button>
      </div>
    </div>
  );
}

function NodeInspector({ nodeId }: { nodeId: string }) {
  const node = useFlowStore((state) => state.nodes.find((candidate) => candidate.id === nodeId));
  const enabledExtensions = useFlowStore((state) => state.metadata.enabledExtensions);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const extensionData = useFlowStore((state) => state.extensionData);
  const evaluation = useFlowStore((state) => state.evaluation);
  const definition = useMemo(() => (node ? nodeRegistry.get(node.type) : undefined), [node?.type, extensionRevision]);
  const enabledExtensionObjects = useMemo(
    () => extensionRegistry.list().filter((extension) => enabledExtensions.includes(extension.id)),
    [enabledExtensions, extensionRevision],
  );
  const inspectorPanels = useMemo(
    () => enabledExtensionObjects.flatMap((extension) => extension.inspectorPanels ?? []),
    [enabledExtensionObjects],
  );
  const extensionManagesNodeInspector = useMemo(
    () => Boolean(
      node && enabledExtensionObjects.some(
        (extension) => (extension.inspectorPanels?.length ?? 0) > 0
          && (extension.nodeTypes ?? []).some((nodeType) => nodeType.type === node.type),
      ),
    ),
    [enabledExtensionObjects, node?.type],
  );

  if (!node) return null;

  const updateNodeData = useFlowStore.getState().updateNodeData;
  const inputs = node.data.inputs ?? definition?.inputs ?? [];
  const outputs = node.data.outputs ?? definition?.outputs ?? [];
  const isShapeNode = node.type.startsWith('core.shape.');
  const isTableNode = node.type === 'core.card.table';
  const isSwimlaneNode = node.type === 'core.card.swimlane';
  const isImageNode = node.type === 'core.card.image';
  const isCodeNode = node.type === 'core.card.code';
  const isCustomNode = node.type === 'core.custom';
  const hasDedicatedStructuredEditor = isTableNode || isSwimlaneNode || isImageNode || isCodeNode;
  const showGeometryFields = isShapeNode
    || hasDedicatedStructuredEditor
    || isCustomNode
    || node.type === 'core.output'
    || node.type === 'core.merge';
  const accentColor = definition?.accentColor ?? '#6366f1';

  return (
    <>
      <Section title="节点">
        <div className="mb-3 flex items-center gap-2.5 rounded-lg bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
            style={{ backgroundColor: `${accentColor}1a`, color: accentColor }}
          >
            <Layers3 size={14} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{definition?.label ?? node.type}</div>
            <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{node.type}</div>
          </div>
        </div>
        <div className="space-y-3">
          <TextField label="标题" value={node.data.title} onCommit={(title) => updateNodeData(node.id, { title })} />
          <TextField label="描述" value={node.data.description ?? ''} onCommit={(description) => updateNodeData(node.id, { description })} multiline rows={2} placeholder="可选" />
        </div>
      </Section>

      {isTableNode ? (
        <Section title="实体字段">
          <TableCardEditor node={node} />
        </Section>
      ) : null}

      {isSwimlaneNode ? (
        <Section title="泳道配置">
          <SwimlaneCardEditor node={node} />
        </Section>
      ) : null}

      {isImageNode ? (
        <Section title="图片设置">
          <ImageCardEditor node={node} />
        </Section>
      ) : null}

      {isCodeNode ? (
        <Section title="代码片段">
          <CodeCardEditor node={node} />
        </Section>
      ) : null}

      {isCustomNode ? (
        <Section title="自定义外观与模板">
          <CustomNodeEditor node={node} />
        </Section>
      ) : null}

      {inspectorPanels.length > 0 && extensionManagesNodeInspector ? (
        <Section title="扩展参数与推导">
          <div className="space-y-4">
            {inspectorPanels.map((panel) => (
              <div key={panel.id}>
                <div className="mb-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">{panel.title}</div>
                {panel.render({ node, extensionData, evaluation })}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="旋转与尺寸">
        <div className="space-y-3">
          <RotationEditor
            rotation={node.rotation}
            onChange={(nextRotation) => useFlowStore.getState().setItemRotation('node', node.id, nextRotation)}
          />
          {showGeometryFields ? (
            <GeometryFields
              x={node.position.x}
              y={node.position.y}
              width={node.width ?? definition?.defaultSize?.width ?? 160}
              height={node.height ?? definition?.defaultSize?.height ?? 96}
              minSize={28}
              onCommit={(patch) => {
                useFlowStore.getState().updateNode(node.id, {
                  ...(patch.x !== undefined || patch.y !== undefined
                    ? { position: { x: patch.x ?? node.position.x, y: patch.y ?? node.position.y } }
                    : {}),
                  ...(patch.width !== undefined ? { width: patch.width } : {}),
                  ...(patch.height !== undefined ? { height: patch.height } : {}),
                });
              }}
            />
          ) : null}
        </div>
      </Section>

      {isShapeNode ? (
        <Section title="图形样式">
          <ShapeStyleEditor node={node} />
        </Section>
      ) : null}

      {inputs.length > 0 || outputs.length > 0 ? (
        <Section title="端口方向">
          <PortPositionsEditor nodeId={node.id} inputs={inputs} outputs={outputs} />
        </Section>
      ) : null}

      {!extensionManagesNodeInspector && !hasDedicatedStructuredEditor ? (
        <Section title="自定义属性">
          <CustomPropsEditor
            key={node.id}
            value={node.data.customProps ?? {}}
            hiddenKeys={isCustomNode ? CUSTOM_NODE_STYLE_KEYS : undefined}
            onChange={(customProps) => updateNodeData(node.id, { customProps })}
          />
        </Section>
      ) : null}

      {definition?.supportsDynamicPorts ? (
        <Section title="动态端口">
          <div className="space-y-4">
            <PortsEditor title="输入端口" ports={inputs} onChange={(next) => updateNodeData(node.id, { inputs: next })} />
            <PortsEditor title="输出端口" ports={outputs} onChange={(next) => updateNodeData(node.id, { outputs: next })} />
          </div>
        </Section>
      ) : null}

      {inspectorPanels.length > 0 && !extensionManagesNodeInspector ? (
        <Section title="扩展面板">
          <div className="space-y-4">
            {inspectorPanels.map((panel) => (
              <div key={panel.id}>
                <div className="mb-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">{panel.title}</div>
                {panel.render({ node, extensionData, evaluation })}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Markdown 批注">
        <ItemNoteEditor itemId={node.id} />
      </Section>

      <div className="px-4 py-3.5">
        <DeleteButton label="删除节点" onDelete={() => useFlowStore.getState().removeNodes([node.id])} />
      </div>
    </>
  );
}

function EdgeInspector({ edgeId }: { edgeId: string }) {
  const edge = useFlowStore((state) => state.edges.find((candidate) => candidate.id === edgeId));
  const source = useFlowStore((state) => state.nodes.find((candidate) => candidate.id === edge?.source));
  const target = useFlowStore((state) => state.nodes.find((candidate) => candidate.id === edge?.target));

  if (!edge) return null;

  const pathStyle: EdgePathStyle = edge.pathStyle ?? 'bezier';
  const arrowStyle: EdgeArrowStyle = edge.arrowStyle ?? 'end';
  const strokeColor = edge.strokeColor ?? '#94a3b8';
  const strokeWidth = edge.strokeWidth ?? 1.75;
  const updateEdge = (patch: Parameters<ReturnType<typeof useFlowStore.getState>['updateEdge']>[1]) => {
    useFlowStore.getState().updateEdge(edge.id, patch);
  };

  return (
    <>
      <Section title="连线">
        <div className="mb-3 flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300"><GitBranch size={14} /></span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">{source?.data.title ?? edge.source}</div>
            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">→ {target?.data.title ?? edge.target}</div>
          </div>
        </div>
        <TextField label="标签" value={edge.label ?? ''} onCommit={(label) => updateEdge({ label })} placeholder="可选" />
      </Section>

      <Section title="线型与箭头">
        <div className="space-y-3">
          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">连线路径</span>
            <div className="grid grid-cols-2 gap-1">
              {([
                { value: 'bezier', label: '曲线' },
                { value: 'straight', label: '直线' },
                { value: 'step', label: '折线' },
                { value: 'smoothstep', label: '圆角折线' },
              ] as const).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => updateEdge({ pathStyle: option.value })}
                  className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    pathStyle === option.value
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">箭头方向</span>
            <div className="grid grid-cols-4 gap-1">
              {([
                { value: 'end', label: '终点' },
                { value: 'none', label: '无' },
                { value: 'start', label: '起点' },
                { value: 'both', label: '双向' },
              ] as const).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => updateEdge({ arrowStyle: option.value })}
                  className={`rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                    arrowStyle === option.value
                      ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-500/20 dark:text-indigo-300'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col justify-between">
              <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">线条颜色</span>
              <input
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(strokeColor) ? strokeColor : '#94a3b8'}
                onChange={(event) => updateEdge({ strokeColor: event.target.value })}
                className="h-9 w-full cursor-pointer rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-800"
                aria-label="连线颜色"
              />
            </div>
            <NumberField
              label="线宽"
              value={strokeWidth}
              min={0.5}
              step={0.5}
              onCommit={(next) => updateEdge({ strokeWidth: next })}
            />
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
            <span>虚线样式</span>
            <input
              type="checkbox"
              checked={Boolean(edge.dashed)}
              onChange={(event) => updateEdge({ dashed: event.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>
        </div>
      </Section>

      <Section title="端点">
        <div className="space-y-2 text-[11px]">
          <div className="rounded-lg border border-slate-200 px-2.5 py-2 dark:border-slate-700">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">起点</div>
            <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-100">{source?.data.title ?? edge.source}</div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{edge.sourceHandle ?? edge.source}</div>
          </div>
          <div className="rounded-lg border border-slate-200 px-2.5 py-2 dark:border-slate-700">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">终点</div>
            <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-100">{target?.data.title ?? edge.target}</div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{edge.targetHandle ?? edge.target}</div>
          </div>
        </div>
      </Section>

      <Section title="Markdown 批注">
        <ItemNoteEditor itemId={edge.id} />
      </Section>

      <div className="px-4 py-3.5">
        <DeleteButton label="删除连线" onDelete={() => useFlowStore.getState().removeEdges([edge.id])} />
      </div>
    </>
  );
}

function GeometryFields({
  x,
  y,
  width,
  height,
  onCommit,
  minSize = 80,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  onCommit: (patch: { x?: number; y?: number; width?: number; height?: number }) => void;
  minSize?: number;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <NumberField label="X" value={x} onCommit={(next) => onCommit({ x: next })} />
      <NumberField label="Y" value={y} onCommit={(next) => onCommit({ y: next })} />
      <NumberField label="宽度" value={width} min={minSize} onCommit={(next) => onCommit({ width: next })} />
      <NumberField label="高度" value={height} min={minSize} onCommit={(next) => onCommit({ height: next })} />
    </div>
  );
}

function StickyInspector({ stickyId }: { stickyId: string }) {
  const sticky = useFlowStore((state) => state.stickyNotes.find((candidate) => candidate.id === stickyId));
  if (!sticky) return null;

  return (
    <>
      <Section title="便利贴">
        <TextField
          label="内容（Markdown）"
          value={sticky.content}
          onCommit={(content) => useFlowStore.getState().updateStickyNote(sticky.id, { content })}
          multiline
          rows={7}
          placeholder="记录灵感或说明…"
        />
      </Section>
      <Section title="外观与尺寸">
        <div className="space-y-3">
          <ColorSwatches value={sticky.color} onChange={(color) => useFlowStore.getState().updateStickyNote(sticky.id, { color })} />
          <RotationEditor
            rotation={sticky.rotation}
            onChange={(nextRotation) => useFlowStore.getState().setItemRotation('sticky', sticky.id, nextRotation)}
          />
          <GeometryFields
            x={sticky.x}
            y={sticky.y}
            width={sticky.width}
            height={sticky.height}
            minSize={120}
            onCommit={(patch) => useFlowStore.getState().updateStickyNote(sticky.id, patch)}
          />
        </div>
      </Section>
      <div className="px-4 py-3.5">
        <DeleteButton label="删除便利贴" onDelete={() => useFlowStore.getState().removeStickyNotes([sticky.id])} />
      </div>
    </>
  );
}

function GroupInspector({ groupId }: { groupId: string }) {
  const group = useFlowStore((state) => state.groups.find((candidate) => candidate.id === groupId));
  const nodes = useFlowStore((state) => state.nodes);
  const stickyNotes = useFlowStore((state) => state.stickyNotes);
  if (!group) return null;

  const memberNodes = group.memberNodeIds
    .map((id) => nodes.find((node) => node.id === id))
    .filter((node): node is NonNullable<typeof node> => Boolean(node));
  const memberStickies = group.memberStickyIds
    .map((id) => stickyNotes.find((sticky) => sticky.id === id))
    .filter((sticky): sticky is NonNullable<typeof sticky> => Boolean(sticky));

  return (
    <>
      <Section title="分组">
        <div className="space-y-3">
          <TextField label="标题" value={group.title} onCommit={(title) => useFlowStore.getState().updateGroup(group.id, { title })} />
          <TextField label="描述" value={group.description ?? ''} onCommit={(description) => useFlowStore.getState().updateGroup(group.id, { description })} multiline rows={3} placeholder="可选" />
          <button
            type="button"
            onClick={() => useFlowStore.getState().toggleGroupCollapse(group.id)}
            className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <span>{group.collapsed ? '已折叠' : '已展开'}</span>
            <span className="flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-300">
              {group.collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              {group.collapsed ? '展开' : '折叠'}
            </span>
          </button>
        </div>
      </Section>

      <Section title="显式成员">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">节点</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{memberNodes.length}</div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">便利贴</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{memberStickies.length}</div>
          </div>
        </div>
        {memberNodes.length === 0 && memberStickies.length === 0 ? (
          <p className="mt-2.5 text-[11px] leading-4 text-slate-500 dark:text-slate-400">
            当前为空分组；将节点或便利贴拖入分组框松手即可加入。
          </p>
        ) : (
          <div className="mt-2.5 space-y-1.5">
            {memberNodes.map((node) => (
              <div key={node.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-slate-100">{node.data.title || node.id}</span>
                <button
                  type="button"
                  onClick={() => useFlowStore.getState().setItemGroupMembership('node', node.id, null)}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/60"
                  title="移出分组"
                >
                  <UserMinus size={11} />移出分组
                </button>
              </div>
            ))}
            {memberStickies.map((sticky) => (
              <div key={sticky.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-slate-100">{sticky.content || sticky.id}</span>
                <button
                  type="button"
                  onClick={() => useFlowStore.getState().setItemGroupMembership('sticky', sticky.id, null)}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/60"
                  title="移出分组"
                >
                  <UserMinus size={11} />移出分组
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="外观与尺寸">
        <div className="space-y-3">
          <ColorSwatches value={group.color} onChange={(color) => useFlowStore.getState().updateGroup(group.id, { color })} />
          <GeometryFields
            x={group.x}
            y={group.y}
            width={group.width}
            height={group.height}
            minSize={160}
            onCommit={(patch) => useFlowStore.getState().updateGroup(group.id, patch)}
          />
        </div>
      </Section>

      <div className="px-4 py-3.5">
        <DeleteButton label="删除分组" onDelete={() => useFlowStore.getState().removeGroups([group.id])} />
      </div>
    </>
  );
}

function ProjectInspector() {
  const metadata = useFlowStore((state) => state.metadata);
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const stickyNotes = useFlowStore((state) => state.stickyNotes);
  const groups = useFlowStore((state) => state.groups);
  const selection = useFlowStore((state) => state.selection);
  const selectedCount = selection.nodeIds.length + selection.edgeIds.length + selection.stickyIds.length + selection.groupIds.length;

  return (
    <>
      <Section title="项目">
        <div className="space-y-3">
          <TextField label="名称" value={metadata.name} onCommit={(name) => useFlowStore.getState().setMetadata({ name })} />
          <TextField label="描述" value={metadata.description ?? ''} onCommit={(description) => useFlowStore.getState().setMetadata({ description })} multiline rows={4} placeholder="可选" />
        </div>
      </Section>
      <Section title="统计">
        <div className="grid grid-cols-2 gap-2">
          {[
            { label: '节点', value: nodes.length, icon: Layers3 },
            { label: '连线', value: edges.length, icon: GitBranch },
            { label: '便利贴', value: stickyNotes.length, icon: StickyNote },
            { label: '分组', value: groups.length, icon: SquareDashed },
          ].map(({ label, value, icon: Icon }) => (
            <div key={label} className="flex items-center gap-2.5 rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-800/60">
              <Icon size={15} className="text-slate-500 dark:text-slate-400" />
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
                <div className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{value}</div>
              </div>
            </div>
          ))}
        </div>
      </Section>
      {selectedCount >= 2 ? (
        <Section title="多选操作">
          <button
            type="button"
            onClick={() => useFlowStore.getState().createGroupFromSelection()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
          >
            <BoxSelect size={13} />框选成组
          </button>
        </Section>
      ) : null}
      <Section title="使用提示">
        <div className="space-y-2 text-[11px] leading-5 text-slate-600 dark:text-slate-300">
          <p className="flex gap-2"><MessageSquareText size={13} className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" />选中节点或连线后，可添加 Markdown 批注。</p>
          <p className="flex gap-2"><Code2 size={13} className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" />自定义属性支持 JSON 值，并会随项目导出。</p>
          <p className="flex gap-2"><Palette size={13} className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" />便利贴与分组支持 6 种预设配色。</p>
        </div>
      </Section>
    </>
  );
}

function MultiSelectInspector() {
  const selection = useFlowStore((state) => state.selection);
  const nodeCount = selection.nodeIds.length;
  const stickyCount = selection.stickyIds.length;
  const edgeCount = selection.edgeIds.length;
  const groupCount = selection.groupIds.length;
  const total = nodeCount + stickyCount + edgeCount + groupCount;

  return (
    <Section title="多选">
      <div className="rounded-lg bg-indigo-50 px-3 py-3 text-xs text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200">
        已选择 <span className="font-semibold tabular-nums">{total}</span> 项
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
        <div className="rounded-lg bg-slate-50 px-2.5 py-2 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">节点 <span className="float-right font-semibold tabular-nums">{nodeCount}</span></div>
        <div className="rounded-lg bg-slate-50 px-2.5 py-2 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">连线 <span className="float-right font-semibold tabular-nums">{edgeCount}</span></div>
        <div className="rounded-lg bg-slate-50 px-2.5 py-2 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">便利贴 <span className="float-right font-semibold tabular-nums">{stickyCount}</span></div>
        <div className="rounded-lg bg-slate-50 px-2.5 py-2 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">分组 <span className="float-right font-semibold tabular-nums">{groupCount}</span></div>
      </div>
      {nodeCount + stickyCount >= 2 ? (
        <button
          type="button"
          onClick={() => useFlowStore.getState().createGroupFromSelection()}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
        >
          <BoxSelect size={13} />框选成组
        </button>
      ) : null}
      <QuickAlignSection count={nodeCount + stickyCount} />
      <button
        type="button"
        onClick={() => useFlowStore.getState().deleteSelection()}
        className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-100 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-950/80"
      >
        <Trash2 size={13} />删除所选对象
      </button>
    </Section>
  );
}

export function InspectorPanel() {
  const selection = useFlowStore((state) => state.selection);
  const primary = selection.primary;
  const selectedCount = selection.nodeIds.length
    + selection.edgeIds.length
    + selection.stickyIds.length
    + selection.groupIds.length;
  const selectedTransformCount = selection.nodeIds.length + selection.stickyIds.length;

  return (
    <aside className="flex h-full min-h-0 w-72 shrink-0 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 xl:w-80" aria-label="属性检查器">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">检查器</h2>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300">{selectedCount}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {primary && selectedTransformCount >= 2 ? (
          <Section title={`多选排版 (${selectedTransformCount})`}>
            <QuickAlignSection count={selectedTransformCount} />
          </Section>
        ) : null}
        {primary?.kind === 'node' ? <NodeInspector nodeId={primary.id} />
          : primary?.kind === 'edge' ? <EdgeInspector edgeId={primary.id} />
            : primary?.kind === 'sticky' ? <StickyInspector stickyId={primary.id} />
              : primary?.kind === 'group' ? <GroupInspector groupId={primary.id} />
                : selectedCount > 0 ? <MultiSelectInspector />
                  : <ProjectInspector />}
      </div>
    </aside>
  );
}
