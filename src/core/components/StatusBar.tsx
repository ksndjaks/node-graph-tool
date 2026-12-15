import { CheckCircle2, Command, GitBranch, Layers3, MousePointer2, SquareDashed, StickyNote } from 'lucide-react';
import { extensionRegistry } from '../registry';
import { useFlowStore } from '../store';
import type { SelectableItemKind } from '../types';

const selectionLabels: Record<SelectableItemKind, string> = {
  node: '节点',
  edge: '连线',
  sticky: '便利贴',
  group: '分组',
};

export function StatusBar() {
  const metadata = useFlowStore((state) => state.metadata);
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const stickyNotes = useFlowStore((state) => state.stickyNotes);
  const groups = useFlowStore((state) => state.groups);
  const selection = useFlowStore((state) => state.selection);
  const extensionData = useFlowStore((state) => state.extensionData);
  const evaluation = useFlowStore((state) => state.evaluation);
  const canUndo = useFlowStore((state) => state.undoStack.length > 0);
  const canRedo = useFlowStore((state) => state.redoStack.length > 0);

  const enabledExtensions = extensionRegistry.list().filter((extension) => metadata.enabledExtensions.includes(extension.id));
  const statusItems = enabledExtensions
    .flatMap((extension) => extension.statusItems ?? [])
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const selectedCount = selection.nodeIds.length
    + selection.edgeIds.length
    + selection.stickyIds.length
    + selection.groupIds.length;
  const modeLabel = metadata.enabledExtensions.length === 0 ? '纯通用模式' : `${metadata.enabledExtensions.length} 个扩展已启用`;

  return (
    <footer className="flex h-8 shrink-0 items-center gap-3 border-t border-slate-200 bg-white px-3 text-[11px] text-slate-600 transition-colors dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300">
      <div className="flex min-w-0 items-center gap-1.5 font-medium">
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
        <span className="truncate">{modeLabel}</span>
      </div>
      <div className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
      <div className="flex items-center gap-3 tabular-nums text-slate-600 dark:text-slate-300">
        <span className="flex items-center gap-1" title="节点数"><Layers3 size={12} className="text-slate-400 dark:text-slate-400" />{nodes.length}</span>
        <span className="flex items-center gap-1" title="连线数"><GitBranch size={12} className="text-slate-400 dark:text-slate-400" />{edges.length}</span>
        <span className="flex items-center gap-1" title="便利贴数"><StickyNote size={12} className="text-slate-400 dark:text-slate-400" />{stickyNotes.length}</span>
        <span className="flex items-center gap-1" title="分组数"><SquareDashed size={12} className="text-slate-400 dark:text-slate-400" />{groups.length}</span>
      </div>
      <div className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
      <div className="flex min-w-0 items-center gap-1.5 truncate text-slate-600 dark:text-slate-300">
        <MousePointer2 size={12} className="shrink-0 text-slate-400 dark:text-slate-400" />
        {selection.primary
          ? `已选择${selectionLabels[selection.primary.kind]}${selectedCount > 1 ? `等 ${selectedCount} 项` : ''}`
          : '未选择对象'}
      </div>

      {statusItems.length > 0 ? (
        <div className="hidden min-w-0 items-center gap-3 truncate lg:flex">
          <div className="h-3.5 w-px bg-slate-200 dark:bg-slate-700" />
          {statusItems.map((item) => (
            <span key={item.id} className="truncate text-slate-600 dark:text-slate-300">
              {typeof item.label === 'function' ? item.label({ extensionData, evaluation }) : item.label}
            </span>
          ))}
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-3">
        <span className="hidden items-center gap-1.5 text-slate-500 dark:text-slate-400 md:flex" title="撤销 / 重做">
          <Command size={11} />
          <span>Z / Y</span>
          <span className={canUndo ? 'text-emerald-500' : 'text-slate-300 dark:text-slate-600'}>●</span>
          <span className={canRedo ? 'text-emerald-500' : 'text-slate-300 dark:text-slate-600'}>●</span>
        </span>
        <span className="flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400" title="草稿自动保存已开启">
          <CheckCircle2 size={12} />草稿自动保存
        </span>
      </div>
    </footer>
  );
}
