import { AlertTriangle, CheckCircle2, Clock, Cpu } from 'lucide-react';
import type { ExtensionRenderContext } from '../../../core/types/extension';
import { getDeepLearningSummary } from '../engine';

export function ModelSummaryStatus({ evaluation }: ExtensionRenderContext) {
  const summary = getDeepLearningSummary(evaluation);

  if (!summary) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
        <Cpu size={12} className="text-slate-500 dark:text-slate-400" />
        <span>DL: 待求值</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2.5 text-[11px]">
      <span
        className="inline-flex items-center gap-1 font-medium tabular-nums text-slate-700 dark:text-slate-200"
        title={`总参数量: ${summary.totalParams.toLocaleString()}`}
      >
        <Cpu size={12} className="text-indigo-600 dark:text-indigo-400" />
        Params {summary.formattedParams}
      </span>
      <span
        className="font-medium tabular-nums text-slate-700 dark:text-slate-200"
        title={`总计算量: ${summary.totalFlops.toLocaleString()} FLOPs`}
      >
        FLOPs {summary.formattedFlops}
      </span>
      {summary.hasCycle ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
          <AlertTriangle size={11} />
          检测到环路 ({summary.cycleNodeIds.length})
        </span>
      ) : summary.errorNodes > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
          <AlertTriangle size={11} />
          {summary.errorNodes} 个算子错误
          {summary.pendingNodes > 0 ? ` · ${summary.pendingNodes} 待定` : ''}
        </span>
      ) : summary.pendingNodes > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
          <Clock size={11} />
          {summary.pendingNodes} 个待定
        </span>
      ) : summary.validNodes > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
          <CheckCircle2 size={11} />
          {summary.validNodes} 层就绪
        </span>
      ) : (
        <span className="text-slate-500 dark:text-slate-400">暂无 DL 算子</span>
      )}
    </span>
  );
}
