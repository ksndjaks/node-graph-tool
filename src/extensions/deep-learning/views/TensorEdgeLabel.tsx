import { AlertCircle, Clock } from 'lucide-react';
import type { EdgeLabelContext } from '../../../core/types/extension';
import { getDeepLearningEdgeEval } from '../engine';
import { formatTensorShape } from '../operators';

export function TensorEdgeLabel({ edge, evaluation }: EdgeLabelContext) {
  const edgeEval = getDeepLearningEdgeEval(evaluation, edge.id);
  if (!edgeEval) return null;

  if (edgeEval.status === 'error') {
    const message = edgeEval.errorMessage ?? '张量推导错误';
    return (
      <span
        className="inline-flex max-w-[180px] items-center gap-1 truncate text-[11px] font-semibold text-rose-600 dark:text-rose-300"
        title={message}
        data-dl-edge-status="error"
      >
        <AlertCircle size={12} className="shrink-0" />
        <span className="truncate">{message}</span>
      </span>
    );
  }

  if (edgeEval.status === 'pending') {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300"
        title="等待上游张量形状"
        data-dl-edge-status="pending"
      >
        <Clock size={11} className="shrink-0" />
        <span>pending</span>
      </span>
    );
  }

  const shapeLabel = edgeEval.formattedShape
    ?? (edgeEval.shape ? formatTensorShape(edgeEval.shape, edgeEval.hasBatchAxis) : undefined);
  if (!shapeLabel) return null;

  return (
    <span
      className="whitespace-nowrap font-mono text-[11px] font-semibold text-indigo-700 dark:text-indigo-300"
      title={`张量维度: ${edgeEval.shape ? `[${edgeEval.shape.join(', ')}]` : shapeLabel}`}
      data-dl-edge-status="ok"
    >
      {shapeLabel}
    </span>
  );
}
