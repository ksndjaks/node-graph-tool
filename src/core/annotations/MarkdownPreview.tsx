import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cx } from './cx';

export type MarkdownPreviewVariant = 'compact' | 'regular';

export interface MarkdownPreviewProps {
  content: string;
  variant?: MarkdownPreviewVariant;
  className?: string;
  emptyPlaceholder?: string;
}

const sharedMarkdownClasses = [
  'text-slate-700 dark:text-slate-200',
  '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  '[&_h1]:font-semibold [&_h1]:text-slate-900 dark:[&_h1]:text-slate-100',
  '[&_h2]:font-semibold [&_h2]:text-slate-900 dark:[&_h2]:text-slate-100',
  '[&_h3]:font-semibold [&_h3]:text-slate-900 dark:[&_h3]:text-slate-100',
  '[&_h4]:font-semibold [&_h4]:text-slate-900 dark:[&_h4]:text-slate-100',
  '[&_strong]:font-semibold [&_strong]:text-slate-900 dark:[&_strong]:text-slate-50',
  '[&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4',
  '[&_li::marker]:text-slate-500 dark:[&_li::marker]:text-slate-400',
  '[&_code]:rounded [&_code]:bg-slate-900/10 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-slate-900 dark:[&_code]:bg-slate-100/15 dark:[&_code]:text-slate-100',
  '[&_pre]:overflow-x-auto [&_pre]:border [&_pre]:border-slate-700/80 [&_pre]:bg-slate-900 [&_pre]:text-slate-100 dark:[&_pre]:border-slate-700 dark:[&_pre]:bg-slate-950',
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-slate-100 dark:[&_pre_code]:bg-transparent dark:[&_pre_code]:text-slate-100',
  '[&_table]:border-collapse',
  '[&_th]:border [&_th]:border-slate-200 [&_th]:bg-slate-100/70 [&_th]:font-semibold [&_th]:text-slate-900 dark:[&_th]:border-slate-700 dark:[&_th]:bg-slate-800/80 dark:[&_th]:text-slate-100',
  '[&_td]:border [&_td]:border-slate-200 dark:[&_td]:border-slate-700 dark:[&_td]:text-slate-200',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-slate-300 [&_blockquote]:text-slate-600 dark:[&_blockquote]:border-indigo-400 dark:[&_blockquote]:text-slate-300',
  '[&_hr]:my-2 [&_hr]:border-slate-200 dark:[&_hr]:border-slate-700',
].join(' ');

const variantClasses: Record<MarkdownPreviewVariant, string> = {
  compact: [
    'text-xs leading-5',
    '[&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_li]:my-0.5',
    '[&_h1]:mb-1.5 [&_h1]:mt-2 [&_h1]:text-sm',
    '[&_h2]:mb-1.5 [&_h2]:mt-2 [&_h2]:text-sm',
    '[&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:text-xs',
    '[&_h4]:mb-1 [&_h4]:mt-1.5 [&_h4]:text-xs',
    '[&_pre]:my-2 [&_pre]:rounded-md [&_pre]:p-2 [&_pre_code]:text-[11px]',
    '[&_table]:my-2 [&_th]:px-1.5 [&_th]:py-1 [&_td]:px-1.5 [&_td]:py-1',
    '[&_blockquote]:my-2 [&_blockquote]:pl-2',
    sharedMarkdownClasses,
  ].join(' '),
  regular: [
    'text-[13px] leading-6',
    '[&_p]:my-2 [&_ul]:my-2 [&_ol]:my-2 [&_li]:my-1',
    '[&_h1]:mb-2 [&_h1]:mt-3 [&_h1]:text-lg',
    '[&_h2]:mb-2 [&_h2]:mt-3 [&_h2]:text-base',
    '[&_h3]:mb-1.5 [&_h3]:mt-3 [&_h3]:text-sm',
    '[&_h4]:mb-1 [&_h4]:mt-2 [&_h4]:text-[13px]',
    '[&_pre]:my-3 [&_pre]:rounded-lg [&_pre]:p-3 [&_pre_code]:text-xs',
    '[&_table]:my-3 [&_table]:w-full [&_th]:px-2 [&_th]:py-1.5 [&_td]:px-2 [&_td]:py-1.5',
    '[&_blockquote]:my-3 [&_blockquote]:pl-3',
    sharedMarkdownClasses,
  ].join(' '),
};

/** Renders untrusted Markdown without enabling raw HTML. */
export const MarkdownPreview = memo(function MarkdownPreview({
  content,
  variant = 'regular',
  className,
  emptyPlaceholder = '暂无内容',
}: MarkdownPreviewProps) {
  if (!content.trim()) {
    return (
      <div className={cx('text-xs italic text-slate-500 dark:text-slate-400', className)}>
        {emptyPlaceholder}
      </div>
    );
  }

  return (
    <div className={cx('break-words', variantClasses[variant], className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ node: _node, ...props }) => (
            <a
              {...props}
              className="font-medium text-indigo-600 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-700 dark:text-indigo-300 dark:decoration-indigo-400/60 dark:hover:text-indigo-200"
              target="_blank"
              rel="noreferrer noopener"
            />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
