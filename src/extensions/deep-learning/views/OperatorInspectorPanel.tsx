import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { useFlowStore } from '../../../core/store';
import type { ExtensionRenderContext } from '../../../core/types/extension';
import { getDeepLearningNodeEval } from '../engine';
import {
  formatFlops,
  formatParamCount,
  formatTensorShape,
  operatorRegistry,
} from '../operators';
import type { OperatorParamSchema, OperatorParamValue } from '../types';

function NumberParamInput({
  schema,
  value,
  onCommit,
}: {
  schema: OperatorParamSchema;
  value: number;
  onCommit: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const isValidNumber = (parsed: number): boolean => {
    if (!Number.isFinite(parsed)) return false;
    if (schema.integer && !Number.isInteger(parsed)) return false;
    if (schema.min !== undefined && parsed < schema.min) return false;
    if (schema.max !== undefined && parsed > schema.max) return false;
    return true;
  };

  const commit = () => {
    if (draft.trim().length === 0) {
      setDraft(String(value));
      return;
    }
    const parsed = Number(draft);
    if (!isValidNumber(parsed)) {
      setDraft(String(value));
      return;
    }
    if (parsed !== value) onCommit(parsed);
  };

  return (
    <label className="block">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700 dark:text-slate-200">{schema.label}</span>
        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{schema.key}</span>
      </div>
      <input
        type="number"
        value={draft}
        min={schema.min}
        max={schema.max}
        step={schema.step ?? (schema.integer ? 1 : 'any')}
        onChange={(event) => {
          const nextDraft = event.target.value;
          setDraft(nextDraft);
          if (nextDraft.trim().length === 0) return;
          const parsed = Number(nextDraft);
          if (isValidNumber(parsed) && parsed !== value) {
            onCommit(parsed);
          }
        }}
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
        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs tabular-nums text-slate-800 outline-none transition-colors focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
      />
      {schema.description ? (
        <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">{schema.description}</span>
      ) : null}
    </label>
  );
}

function SelectParamInput({
  schema,
  value,
  onCommit,
}: {
  schema: OperatorParamSchema;
  value: string;
  onCommit: (next: string) => void;
}) {
  const options = schema.options ?? [];
  return (
    <label className="block">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700 dark:text-slate-200">{schema.label}</span>
        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{schema.key}</span>
      </div>
      <select
        value={value}
        onChange={(event) => onCommit(event.target.value)}
        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none transition-colors focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      {schema.description ? (
        <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">{schema.description}</span>
      ) : null}
    </label>
  );
}

function BooleanParamInput({
  schema,
  value,
  onCommit,
}: {
  schema: OperatorParamSchema;
  value: boolean;
  onCommit: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/80 dark:hover:bg-slate-800">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-200">{schema.label}</span>
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{schema.key}</span>
        </div>
        {schema.description ? (
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{schema.description}</div>
        ) : null}
      </div>
      <input
        type="checkbox"
        checked={value}
        onChange={(event) => onCommit(event.target.checked)}
        className="h-4 w-4 shrink-0 accent-indigo-600"
      />
    </label>
  );
}

export function OperatorInspectorPanel({ node, evaluation }: ExtensionRenderContext) {
  if (!node) return null;

  const definition = operatorRegistry.get(node.type);
  if (!definition) return null;

  const nodeEval = getDeepLearningNodeEval(evaluation, node.id);
  const inputPorts = node.data.inputs ?? definition.inputs;

  const updateParam = (key: string, nextValue: OperatorParamValue) => {
    const latestNode = useFlowStore.getState().nodes.find((candidate) => candidate.id === node.id);
    const currentProps = latestNode?.data.customProps ?? node.data.customProps ?? {};
    useFlowStore.getState().updateNodeData(node.id, {
      customProps: {
        ...currentProps,
        [key]: nextValue,
      },
    });
  };

  const resolveParamValue = (schema: OperatorParamSchema): OperatorParamValue => {
    const raw = node.data.customProps?.[schema.key];
    if (schema.kind === 'number') {
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : Number.NaN;
      return Number.isFinite(numeric) ? numeric : (schema.defaultValue as number);
    }
    if (schema.kind === 'boolean') {
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      return Boolean(schema.defaultValue);
    }
    return typeof raw === 'string' ? raw : String(schema.defaultValue);
  };

  const statusTone = nodeEval?.status === 'error'
    ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
    : nodeEval?.status === 'ok'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
      : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200';
  const StatusIcon = nodeEval?.status === 'error'
    ? AlertCircle
    : nodeEval?.status === 'ok'
      ? CheckCircle2
      : Clock;
  const statusLabel = nodeEval?.status === 'error'
    ? '推导错误'
    : nodeEval?.status === 'ok'
      ? '推导正常'
      : '等待上游';

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800/60">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: definition.color }}
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{definition.category}</span>
          </div>
          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTone}`}>
            <StatusIcon size={12} />
            {statusLabel}
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-4 text-slate-600 dark:text-slate-300">{definition.description}</p>
      </div>

      {nodeEval?.status === 'error' && nodeEval.errorMessage ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] leading-4 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
          <div className="font-semibold">
            维度/参数异常{nodeEval.errorPortId ? `（端口：${nodeEval.errorPortId}）` : ''}
          </div>
          <div className="mt-0.5 break-words">{nodeEval.errorMessage}</div>
        </div>
      ) : null}

      <div className="space-y-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">张量与算力</div>
        {inputPorts.length > 0 ? (
          <div className="space-y-1">
            {inputPorts.map((port) => {
              const shape = nodeEval?.inputShapes[port.id];
              const isPortError = nodeEval?.errorPortId === port.id;
              return (
                <div key={port.id} className="flex items-center justify-between gap-2">
                  <span className={isPortError ? 'font-semibold text-rose-600 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}>
                    输入 {port.label ?? port.id}
                  </span>
                  <span className="font-mono text-[11px] text-slate-800 dark:text-slate-100">
                    {shape ? `[${shape.join(', ')}]` : '未就绪'}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-600 dark:text-slate-300">输出 Shape</span>
          <span className="font-mono text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
            {nodeEval?.outputShape
              ? `${nodeEval.formattedOutputShape ?? formatTensorShape(nodeEval.outputShape, nodeEval.hasBatchAxis)} (${nodeEval.outputShape.join('×')})`
              : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5 dark:border-slate-800">
          <span className="text-slate-600 dark:text-slate-300">参数量 (Params)</span>
          <span className="font-medium tabular-nums text-slate-800 dark:text-slate-100">
            {nodeEval ? `${formatParamCount(nodeEval.paramsCount)} (${nodeEval.paramsCount.toLocaleString()})` : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-600 dark:text-slate-300">计算量 (FLOPs)</span>
          <span className="font-medium tabular-nums text-slate-800 dark:text-slate-100">
            {nodeEval ? `${formatFlops(nodeEval.flops)} (${nodeEval.flops.toLocaleString()})` : '—'}
          </span>
        </div>
      </div>

      {definition.paramsSchema.length > 0 ? (
        <div className="space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">算子参数</div>
          {definition.paramsSchema.map((schema) => {
            const currentValue = resolveParamValue(schema);
            if (schema.kind === 'number') {
              return (
                <NumberParamInput
                  key={`${node.id}:${schema.key}`}
                  schema={schema}
                  value={currentValue as number}
                  onCommit={(next) => updateParam(schema.key, next)}
                />
              );
            }
            if (schema.kind === 'boolean') {
              return (
                <BooleanParamInput
                  key={`${node.id}:${schema.key}`}
                  schema={schema}
                  value={currentValue as boolean}
                  onCommit={(next) => updateParam(schema.key, next)}
                />
              );
            }
            return (
              <SelectParamInput
                key={`${node.id}:${schema.key}`}
                schema={schema}
                value={currentValue as string}
                onCommit={(next) => updateParam(schema.key, next)}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
