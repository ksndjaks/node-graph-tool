import { useEffect, useMemo, useState } from 'react';
import { type Node, type NodeProps, NodeResizer } from '@xyflow/react';
import { Check, GripVertical, Maximize2, Minimize2, Pencil, Trash2, X } from 'lucide-react';
import { useFlowStore } from '../store/useFlowStore';
import { useThemeStore } from '../store/theme';
import { AnnotationColorPicker } from './AnnotationColorPicker';
import { cx } from './cx';
import { getAnnotationThemeColors } from './colors';

export type GroupFrameNodeData = {
  groupId: string;
  isDropTarget?: boolean;
};

export type GroupFrameFlowNode = Node<GroupFrameNodeData, 'core.group'>;

export const COLLAPSED_GROUP_HEIGHT = 48;

export function GroupFrameNode({ data, selected }: NodeProps<GroupFrameFlowNode>) {
  const group = useFlowStore((state) => state.groups.find((item) => item.id === data.groupId));
  const updateGroup = useFlowStore((state) => state.updateGroup);
  const removeGroups = useFlowStore((state) => state.removeGroups);
  const toggleGroupCollapse = useFlowStore((state) => state.toggleGroupCollapse);
  const beginTransaction = useFlowStore((state) => state.beginTransaction);
  const commitTransaction = useFlowStore((state) => state.commitTransaction);
  const theme = useThemeStore((state) => state.theme);
  const isDark = theme === 'dark';

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(group?.title ?? '');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState(group?.description ?? '');

  useEffect(() => {
    if (!editingTitle) setTitleDraft(group?.title ?? '');
  }, [group?.title, editingTitle]);

  useEffect(() => {
    if (!editingDescription) setDescriptionDraft(group?.description ?? '');
  }, [group?.description, editingDescription]);

  const memberCounts = useMemo(() => {
    if (!group) return { nodes: 0, stickyNotes: 0 };
    return {
      nodes: group.memberNodeIds.length,
      stickyNotes: group.memberStickyIds.length,
    };
  }, [group]);

  if (!group) return null;

  const palette = getAnnotationThemeColors(group.color, theme);
  const memberCount = memberCounts.nodes + memberCounts.stickyNotes;
  const isDropTarget = Boolean(data.isDropTarget && !group.collapsed);

  const commitTitle = () => {
    const nextTitle = titleDraft.trim() || '未命名分组';
    if (nextTitle !== group.title) updateGroup(group.id, { title: nextTitle });
    setEditingTitle(false);
  };

  const cancelTitleEditing = () => {
    setTitleDraft(group.title);
    setEditingTitle(false);
  };

  const commitDescription = () => {
    const nextDescription = descriptionDraft.trim();
    if (nextDescription !== (group.description ?? '')) {
      updateGroup(group.id, { description: nextDescription || undefined });
    }
    setEditingDescription(false);
  };

  const cancelDescriptionEditing = () => {
    setDescriptionDraft(group.description ?? '');
    setEditingDescription(false);
  };

  return (
    <div
      className={cx(
        'group relative flex h-full w-full flex-col rounded-xl border-2 shadow-sm transition-shadow',
        group.collapsed && 'overflow-hidden',
        isDropTarget
          ? 'ring-2 ring-indigo-500 ring-offset-2 shadow-lg dark:ring-indigo-400 dark:ring-offset-slate-900'
          : selected
            ? 'ring-2 ring-blue-400 ring-offset-2 dark:ring-offset-slate-900'
            : 'hover:shadow-md',
      )}
      style={{
        backgroundColor: palette.surface,
        borderColor: isDropTarget ? (isDark ? '#818cf8' : '#6366f1') : palette.border,
        color: palette.text,
        height: group.collapsed ? COLLAPSED_GROUP_HEIGHT : undefined,
      }}
      data-group-id={group.id}
      data-drop-target={isDropTarget ? 'true' : undefined}
    >
      <NodeResizer
        isVisible={Boolean(selected && !group.collapsed)}
        minWidth={220}
        minHeight={160}
        lineStyle={{ borderColor: palette.border }}
        handleStyle={{ backgroundColor: palette.border, borderColor: isDark ? '#0f172a' : '#ffffff' }}
        onResizeStart={() => beginTransaction()}
        onResize={(_event, { x, y, width, height }) => {
          updateGroup(group.id, { x, y, width, height });
        }}
        onResizeEnd={() => commitTransaction()}
      />

      <div className="pointer-events-auto absolute right-2 top-2 z-20 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        style={{ opacity: selected ? 1 : undefined }}
      >
        <AnnotationColorPicker
          value={group.color}
          onChange={(color) => updateGroup(group.id, { color })}
          buttonClassName="h-7 w-7 border-white/70 bg-white/80 dark:border-slate-600/80 dark:bg-slate-800/90"
        />
        <button
          type="button"
          className="nodrag nopan flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-white/70 bg-white/80 text-slate-600 shadow-sm transition hover:bg-white hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 dark:border-slate-600/80 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-indigo-300"
          aria-label={group.collapsed ? '展开分组' : '折叠分组'}
          title={group.collapsed ? '展开分组' : '折叠分组'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => toggleGroupCollapse(group.id)}
        >
          {group.collapsed ? <Maximize2 className="h-3.5 w-3.5" /> : <Minimize2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          className="nodrag nopan flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-white/70 bg-white/80 text-slate-600 shadow-sm transition hover:bg-white hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 dark:border-slate-600/80 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-rose-300"
          aria-label="删除分组"
          title="删除分组"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => removeGroups([group.id])}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        className={cx(
          'relative flex items-start gap-2 rounded-t-xl border-b border-black/10 px-3 pr-28 dark:border-white/15',
          group.collapsed ? 'h-full min-h-0 flex-1 items-center py-1' : 'min-h-12 py-2',
        )}
        style={{ backgroundColor: palette.headerBackground }}
      >
        <GripVertical className="mt-1 h-4 w-4 shrink-0 opacity-60" strokeWidth={1.8} />
        <div className="min-w-0 flex-1">
          {editingTitle ? (
            <input
              autoFocus
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') commitTitle();
                if (event.key === 'Escape') cancelTitleEditing();
              }}
              className="nodrag nopan w-full rounded-md border border-indigo-300 bg-white px-2 py-1 text-xs font-semibold text-slate-800 outline-none ring-2 ring-indigo-100 dark:border-indigo-400 dark:bg-slate-900 dark:text-slate-100 dark:ring-indigo-500/30"
              aria-label="分组标题"
            />
          ) : (
            <button
              type="button"
              className="nodrag group/title flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[13px] font-semibold hover:bg-black/5 dark:hover:bg-white/10"
              title="双击编辑分组标题"
              onDoubleClick={(event) => {
                event.stopPropagation();
                setEditingTitle(true);
              }}
            >
              <span className="truncate">{group.title}</span>
              <Pencil className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover/title:opacity-60" />
            </button>
          )}

          {!group.collapsed && (editingDescription ? (
            <textarea
              autoFocus
              value={descriptionDraft}
              onChange={(event) => setDescriptionDraft(event.target.value)}
              onBlur={commitDescription}
              onKeyDown={(event) => {
                event.stopPropagation();
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault();
                  commitDescription();
                }
                if (event.key === 'Escape') cancelDescriptionEditing();
              }}
              className="nodrag nopan mt-1 h-14 w-full resize-none rounded-md border border-indigo-300 bg-white px-2 py-1 text-[11px] leading-4 text-slate-700 outline-none ring-2 ring-indigo-100 dark:border-indigo-400 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400 dark:ring-indigo-500/30"
              aria-label="分组说明"
              placeholder="说明这个分组的用途…"
            />
          ) : (
            <button
              type="button"
              className={cx(
                'nodrag mt-0.5 flex w-full items-start gap-1 rounded px-1 py-0.5 text-left text-[11px] leading-4 hover:bg-black/5 dark:hover:bg-white/10',
                !isDark && 'opacity-80 hover:opacity-100',
              )}
              style={isDark ? { color: palette.mutedText } : undefined}
              title="双击编辑分组说明"
              onDoubleClick={(event) => {
                event.stopPropagation();
                setEditingDescription(true);
              }}
            >
              <span className="line-clamp-2">{group.description || '双击添加分组说明'}</span>
              <Pencil className="mt-0.5 h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
            </button>
          ))}
        </div>
        <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
          {isDropTarget ? (
            <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-[11px] font-semibold text-white shadow-sm dark:bg-indigo-500">
              松手加入分组
            </span>
          ) : null}
          <span
            className="rounded-full border border-black/10 bg-white/75 px-2 py-0.5 text-[11px] font-medium dark:border-white/15 dark:bg-slate-900/65"
            style={isDark ? { color: palette.mutedText } : undefined}
          >
            {memberCount} 个成员
          </span>
        </div>
      </div>

      {!group.collapsed && (
        <div className="min-h-0 flex-1" aria-hidden="true" />
      )}

      {(editingTitle || editingDescription) && (
        <div
          className={cx(
            'pointer-events-none absolute bottom-2 left-2 flex items-center gap-1 text-[11px]',
            !isDark && 'opacity-75',
          )}
          style={isDark ? { color: palette.mutedText } : undefined}
        >
          <Check className="h-3 w-3" />Enter / ⌘Enter 保存
          <X className="ml-1 h-3 w-3" />Esc 取消
        </div>
      )}
    </div>
  );
}
