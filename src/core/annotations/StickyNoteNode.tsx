import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { type Node, type NodeProps, NodeResizer } from '@xyflow/react';
import { Check, Pencil, RotateCw, StickyNote, Trash2, X } from 'lucide-react';
import { normalizeRotation } from '../engine/geometry';
import { useFlowStore } from '../store/useFlowStore';
import { useThemeStore } from '../store/theme';
import { nowIso } from '../utils/id';
import { AnnotationColorPicker } from './AnnotationColorPicker';
import { cx } from './cx';
import { getAnnotationThemeColors } from './colors';
import { MarkdownPreview } from './MarkdownPreview';

export type StickyNoteNodeData = {
  stickyId: string;
};

export type StickyNoteFlowNode = Node<StickyNoteNodeData, 'core.sticky'>;

export function StickyNoteNode({ data, selected }: NodeProps<StickyNoteFlowNode>) {
  const sticky = useFlowStore((state) => state.stickyNotes.find((item) => item.id === data.stickyId));
  const updateStickyNote = useFlowStore((state) => state.updateStickyNote);
  const removeStickyNotes = useFlowStore((state) => state.removeStickyNotes);
  const setItemRotation = useFlowStore((state) => state.setItemRotation);
  const beginTransaction = useFlowStore((state) => state.beginTransaction);
  const commitTransaction = useFlowStore((state) => state.commitTransaction);
  const cancelTransaction = useFlowStore((state) => state.cancelTransaction);
  const theme = useThemeStore((state) => state.theme);
  const isDark = theme === 'dark';

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(sticky?.content ?? '');
  const outerRef = useRef<HTMLDivElement>(null);
  const rotateCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setDraft(sticky?.content ?? '');
  }, [sticky?.content]);

  useEffect(() => () => {
    rotateCleanupRef.current?.();
  }, []);

  if (!sticky) return null;

  const palette = getAnnotationThemeColors(sticky.color, theme);
  const rotation = normalizeRotation(sticky.rotation);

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
      if (moveEvent.shiftKey) deg = Math.round(deg / 15) * 15;
      setItemRotation('sticky', sticky.id, normalizeRotation(Math.round(deg)));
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

  const saveContent = () => {
    const nextContent = draft.trim();
    if (nextContent !== sticky.content) {
      updateStickyNote(sticky.id, { content: nextContent, updatedAt: nowIso() });
    }
    setDraft(nextContent);
    setEditing(false);
  };

  const cancelEditing = () => {
    setDraft(sticky.content);
    setEditing(false);
  };

  return (
    <div ref={outerRef} className="group relative h-full w-full" data-sticky-id={sticky.id} data-sticky-rotation={rotation}>
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={120}
        lineStyle={{ borderColor: palette.border }}
        handleStyle={{ backgroundColor: palette.border, borderColor: isDark ? '#0f172a' : '#ffffff' }}
        onResizeStart={() => beginTransaction()}
        onResize={(_event, { x, y, width, height }) => {
          updateStickyNote(sticky.id, { x, y, width, height, updatedAt: nowIso() });
        }}
        onResizeEnd={() => commitTransaction()}
      />

      <div
        className={cx(
          'relative flex h-full w-full flex-col rounded-xl border shadow-sm transition-shadow',
          selected ? 'ring-2 ring-blue-400 ring-offset-2 dark:ring-offset-slate-900' : 'hover:shadow-md',
        )}
        style={{
          backgroundColor: palette.background,
          borderColor: palette.border,
          color: palette.text,
          transform: rotation !== 0 ? `rotate(${rotation}deg)` : undefined,
          transformOrigin: 'center center',
        }}
      >
        {selected ? (
          <div className="nokey pointer-events-auto absolute -top-8 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center">
            <button
              type="button"
              onPointerDown={handleRotationPointerDown}
              className="nodrag nopan nokey flex h-5 w-5 cursor-grab items-center justify-center rounded-full border border-blue-300 bg-white text-blue-600 shadow-sm transition-colors hover:bg-blue-50 active:cursor-grabbing dark:border-blue-500/70 dark:bg-slate-800 dark:text-blue-300 dark:hover:bg-slate-700"
              title={`拖拽旋转便利贴（当前 ${Math.round(rotation)}°，按住 Shift 15° 吸附）`}
              aria-label="旋转便利贴"
              data-testid="sticky-rotate-handle"
            >
              <RotateCw className="h-2.5 w-2.5" />
            </button>
            <div className="nokey h-3 w-px bg-blue-300 dark:bg-blue-500/70" aria-hidden="true" />
          </div>
        ) : null}

      <div
        className="pointer-events-auto absolute right-2 top-2 z-20 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        style={{ opacity: selected ? 1 : undefined }}
      >
        <AnnotationColorPicker
          value={sticky.color}
          onChange={(color) => updateStickyNote(sticky.id, { color, updatedAt: nowIso() })}
          buttonClassName="h-7 w-7 border-white/70 bg-white/80 dark:border-slate-600/80 dark:bg-slate-800/90"
        />
        <button
          type="button"
          className="nodrag nopan flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-white/70 bg-white/80 text-slate-600 shadow-sm transition hover:bg-white hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 dark:border-slate-600/80 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-rose-300"
          aria-label="删除便利贴"
          title="删除便利贴"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => removeStickyNotes([sticky.id])}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        className="rounded-t-xl border-b border-black/10 px-3 py-2 pr-24 dark:border-white/15"
        style={isDark ? { backgroundColor: palette.headerBackground } : undefined}
      >
        <div className="flex items-center gap-1.5">
          <StickyNote className="h-3.5 w-3.5 opacity-85" />
          <span className="text-[11px] font-semibold uppercase tracking-wide opacity-90">便利贴</span>
          {sticky.author && (
            <span
              className={cx('ml-auto truncate text-[11px]', !isDark && 'opacity-75')}
              style={isDark ? { color: palette.mutedText } : undefined}
            >
              {sticky.author}
            </span>
          )}
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="h-full overflow-y-auto px-3 py-2.5 pb-5">
          {editing ? (
            <textarea
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={saveContent}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault();
                  saveContent();
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelEditing();
                }
              }}
              className="nodrag nopan h-full min-h-[80px] w-full resize-none rounded-md border border-black/15 bg-white/75 p-2 text-[13px] leading-6 text-slate-800 outline-none placeholder:text-slate-500 focus:border-indigo-400 focus:bg-white/95 focus:ring-2 focus:ring-indigo-100 dark:border-white/20 dark:bg-slate-900/75 dark:text-slate-100 dark:placeholder:text-slate-400 dark:focus:border-indigo-400 dark:focus:bg-slate-900/95 dark:focus:ring-indigo-500/25"
              placeholder="输入 Markdown 内容…"
              aria-label="便利贴 Markdown 内容"
            />
          ) : (
            <div
              className="min-h-full cursor-text rounded-md py-0.5"
              onDoubleClick={() => setEditing(true)}
              title="双击编辑便利贴"
            >
              <MarkdownPreview content={sticky.content} emptyPlaceholder="双击记录一点想法…" />
            </div>
          )}
        </div>
        {!editing ? (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 h-6"
            style={{
              background: `linear-gradient(to bottom, transparent, ${palette.background})`,
            }}
            aria-hidden="true"
          />
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 rounded-b-xl border-t border-black/10 px-2.5 py-1.5 dark:border-white/15">
        <span
          className={cx('text-[11px]', !isDark && 'opacity-75')}
          style={isDark ? { color: palette.mutedText } : undefined}
        >
          Markdown · GFM
        </span>
        <div className="flex items-center gap-1">
          {editing && (
            <button
              type="button"
              className="nodrag nopan flex h-6 w-6 cursor-pointer items-center justify-center rounded opacity-80 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
              aria-label="取消编辑"
              title="取消编辑"
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancelEditing}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            className="nodrag nopan flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium opacity-85 transition hover:bg-black/5 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 dark:hover:bg-white/10"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => (editing ? saveContent() : setEditing(true))}
          >
            {editing ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3 w-3" />}
            {editing ? '完成' : '编辑'}
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}
