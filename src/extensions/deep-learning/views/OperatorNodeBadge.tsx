import { AlertCircle, Clock } from 'lucide-react';
import type { NodeBadgeContext } from '../../../core/types/extension';
import { getDeepLearningNodeEval } from '../engine';
import {
  formatFlops,
  formatParamCount,
  formatTensorShape,
  operatorRegistry,
} from '../operators';

function safeFormatSummary(
  formatSummary: NonNullable<ReturnType<typeof operatorRegistry.get>>['formatSummary'],
  node: NodeBadgeContext['node'],
  fallback: string,
): string {
  try {
    return formatSummary(node) || fallback;
  } catch {
    return fallback;
  }
}

export function OperatorNodeBadge({ node, evaluation }: NodeBadgeContext) {
  const definition = operatorRegistry.get(node.type);
  if (!definition) return null;

  const nodeEval = getDeepLearningNodeEval(evaluation, node.id);
  const fallbackSummary = safeFormatSummary(definition.formatSummary, node, definition.category);

  if (nodeEval?.status === 'error') {
    const errorText = nodeEval.errorMessage ?? nodeEval.summaryText;
    return (
      <div className="flex w-full min-w-0 flex-col gap-1.5" data-dl-status="error">
        <div
          className="min-w-0 truncate text-[11.5px] font-medium text-slate-600 dark:text-slate-300"
          title={fallbackSummary}
        >
          {fallbackSummary}
        </div>
        <div
          className="flex items-start gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] leading-4 text-rose-700 dark:border-rose-800/80 dark:bg-rose-950/60 dark:text-rose-200"
          title={errorText}
        >
          <AlertCircle size={13} className="mt-0.5 shrink-0 text-rose-500 dark:text-rose-400" />
          <span className="line-clamp-2 break-words">{errorText}</span>
        </div>
      </div>
    );
  }

  if (!nodeEval || nodeEval.status === 'pending') {
    return (
      <div className="flex w-full min-w-0 items-center justify-between gap-2" data-dl-status="pending">
        <span
          className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-slate-600 dark:text-slate-300"
          title={fallbackSummary}
        >
          {fallbackSummary}
        </span>
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-300"
          title={nodeEval?.summaryText ?? '等待上游张量形状'}
        >
          <Clock size={11} />
          pending
        </span>
      </div>
    );
  }

  const shapeText = nodeEval.formattedOutputShape
    ?? (nodeEval.outputShape ? formatTensorShape(nodeEval.outputShape, nodeEval.hasBatchAxis) : undefined);
  const summaryText = nodeEval.summaryText || fallbackSummary;

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5" data-dl-status="ok">
      <div
        className="min-w-0 truncate text-xs font-semibold text-slate-800 dark:text-slate-100"
        title={summaryText}
      >
        {summaryText}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        {shapeText ? (
          <span
            className="max-w-full truncate rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
            title={`输出 Shape: ${shapeText}`}
          >
            {shapeText}
          </span>
        ) : <span />}
        <span
          className="shrink-0 tabular-nums text-[11px] font-medium text-slate-600 dark:text-slate-300"
          title={`参数量: ${nodeEval.paramsCount.toLocaleString()} · FLOPs: ${nodeEval.flops.toLocaleString()}`}
        >
          P {formatParamCount(nodeEval.paramsCount)} · F {formatFlops(nodeEval.flops)}
        </span>
      </div>
    </div>
  );
}
