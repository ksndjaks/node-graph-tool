import { useId, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { useFlowStore } from '../store/useFlowStore';
import { cx } from './cx';
import { MarkdownPreview } from './MarkdownPreview';

export interface NoteBadgeTooltipProps {
  itemId: string;
  position?: 'top-right' | 'inline';
  onClick?: () => void;
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function NoteBadgeTooltip({ itemId, position = 'top-right', onClick }: NoteBadgeTooltipProps) {
  const note = useFlowStore((state) => state.itemNotes[itemId]);
  const [open, setOpen] = useState(false);
  const tooltipId = useId();

  if (!note?.content.trim()) return null;

  const isInline = position === 'inline';
  const showTooltip = () => setOpen(true);
  const hideTooltip = () => setOpen(false);

  return (
    <div
      className={cx(
        'group/note-badge z-30',
        isInline ? 'relative mx-1 inline-flex align-middle' : 'absolute -right-2 -top-2',
      )}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
    >
      <button
        type="button"
        className={cx(
          'nodrag nopan relative flex cursor-pointer items-center justify-center rounded-full border border-white bg-indigo-600 text-white shadow-md transition dark:border-slate-900',
          'hover:scale-105 hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900',
          isInline ? 'h-5 w-5' : 'h-6 w-6',
          'after:absolute after:-inset-2 after:content-[""]',
        )}
        aria-label={`查看批注${note.author ? `，作者 ${note.author}` : ''}`}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={showTooltip}
        onBlur={hideTooltip}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setOpen(false);
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          onClick?.();
        }}
      >
        <MessageSquare className={isInline ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={2.2} />
      </button>

      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className={cx(
            'nodrag nopan absolute z-50 flex w-72 max-w-[min(18rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-left text-slate-800 shadow-xl shadow-slate-900/10 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:shadow-black/40',
            isInline ? 'bottom-full left-1/2 mb-2 -translate-x-1/2' : 'right-0 top-full mt-2',
          )}
        >
          <span className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-800/80">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">批注预览</span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">{formatUpdatedAt(note.updatedAt)}</span>
          </span>
          <div className="max-h-56 overflow-y-auto px-3 py-2.5 text-slate-700 dark:text-slate-200">
            <MarkdownPreview content={note.content} variant="compact" />
          </div>
          {note.author && (
            <span className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
              {note.author}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
