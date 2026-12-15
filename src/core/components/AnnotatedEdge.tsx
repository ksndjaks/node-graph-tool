import { useMemo, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useInternalNode,
  useStore,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { MessageSquareText } from 'lucide-react';
import { NoteBadgeTooltip } from '../annotations';
import { computeEdgePathGeometry, getPortWorldAnchor } from '../engine/geometry';
import { extensionRegistry, resolveNodePorts } from '../registry';
import { useFlowStore } from '../store';
import type { EdgeArrowStyle, FlowPort } from '../types';

export interface AnnotatedEdgeData extends Record<string, unknown> {
  edgeId: string;
}

export type AnnotatedFlowEdge = Edge<AnnotatedEdgeData, 'core.annotated'>;

export type AnnotatedEdgeProps = EdgeProps<AnnotatedFlowEdge>;

const EDGE_ZOOM_LABEL_THRESHOLD = 0.55;

function validMeasuredSize(
  measured?: { width?: number; height?: number },
): { width: number; height: number } | undefined {
  if (
    measured
    && typeof measured.width === 'number'
    && Number.isFinite(measured.width)
    && measured.width > 0
    && typeof measured.height === 'number'
    && Number.isFinite(measured.height)
    && measured.height > 0
  ) {
    return { width: measured.width, height: measured.height };
  }
  return undefined;
}

function resolvePort(
  ports: FlowPort[],
  handleId: string | null | undefined,
  kind: 'input' | 'output',
): FlowPort {
  if (handleId) {
    const matched = ports.find((port) => port.id === handleId);
    if (matched) return matched;
  }
  if (ports.length > 0) return ports[0];
  return {
    id: handleId ?? (kind === 'input' ? 'in' : 'out'),
    position: kind === 'input' ? 'left' : 'right',
  };
}

export function AnnotatedEdge({
  id,
  data,
  selected,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
}: AnnotatedEdgeProps) {
  const edgeId = data?.edgeId;
  const edge = useFlowStore((state) => (edgeId ? state.edges.find((item) => item.id === edgeId) : undefined));
  const sourceNode = useFlowStore((state) => (edge ? state.nodes.find((item) => item.id === edge.source) : undefined));
  const targetNode = useFlowStore((state) => (edge ? state.nodes.find((item) => item.id === edge.target) : undefined));
  const sourceInternal = useInternalNode(edge?.source ?? '');
  const targetInternal = useInternalNode(edge?.target ?? '');
  const sourceMeasured = validMeasuredSize(sourceInternal?.measured);
  const targetMeasured = validMeasuredSize(targetInternal?.measured);
  const sourceMeasuredW = sourceMeasured?.width;
  const sourceMeasuredH = sourceMeasured?.height;
  const targetMeasuredW = targetMeasured?.width;
  const targetMeasuredH = targetMeasured?.height;
  const note = useFlowStore((state) => (edgeId ? state.itemNotes[edgeId] : undefined));
  const extensionData = useFlowStore((state) => state.extensionData);
  const evaluation = useFlowStore((state) => state.evaluation);
  const extensionRevision = useFlowStore((state) => state.extensionRevision);
  const zoom = useStore((state) => state.transform[2]);
  const [hovered, setHovered] = useState(false);

  const pathGeometry = useMemo(() => {
    if (edge && sourceNode && targetNode) {
      const sourcePorts = resolveNodePorts(sourceNode).outputs;
      const targetPorts = resolveNodePorts(targetNode).inputs;
      const sourcePort = resolvePort(sourcePorts, edge.sourceHandle, 'output');
      const targetPort = resolvePort(targetPorts, edge.targetHandle, 'input');
      const sourceSize = sourceMeasuredW !== undefined && sourceMeasuredH !== undefined
        ? { width: sourceMeasuredW, height: sourceMeasuredH }
        : undefined;
      const targetSize = targetMeasuredW !== undefined && targetMeasuredH !== undefined
        ? { width: targetMeasuredW, height: targetMeasuredH }
        : undefined;
      const sourceAnchor = getPortWorldAnchor(sourceNode, sourcePort, 'output', sourcePorts, sourceSize);
      const targetAnchor = getPortWorldAnchor(targetNode, targetPort, 'input', targetPorts, targetSize);
      const computed = computeEdgePathGeometry(sourceAnchor, targetAnchor, edge.pathStyle ?? 'bezier');
      return {
        edgePath: computed.svgPath,
        labelX: computed.labelPoint.x,
        labelY: computed.labelPoint.y,
      };
    }

    const [fallbackPath, fallbackLabelX, fallbackLabelY] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    });
    return {
      edgePath: fallbackPath,
      labelX: fallbackLabelX,
      labelY: fallbackLabelY,
    };
  }, [
    edge,
    sourceNode,
    targetNode,
    sourceMeasuredW,
    sourceMeasuredH,
    targetMeasuredW,
    targetMeasuredH,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  ]);

  const extensionLabels = useMemo(() => {
    if (!edge) return [];
    return extensionRegistry
      .getEnabled()
      .map((extension) => extension.renderEdgeLabel?.({ edge, evaluation, extensionData }))
      .filter((label): label is NonNullable<typeof label> => label !== null && label !== undefined && label !== false);
  }, [edge, extensionData, evaluation, extensionRevision]);

  const hasNote = Boolean(note?.content.trim());
  const hasEdgeLabel = Boolean(edge?.label?.trim());
  const hasExtensionLabels = extensionLabels.length > 0;
  const edgeEvalRaw = edgeId ? evaluation?.edgeResults?.[edgeId] : undefined;
  const hasEdgeEvalError = Boolean(
    edgeEvalRaw
    && typeof edgeEvalRaw === 'object'
    && 'status' in edgeEvalRaw
    && (edgeEvalRaw as { status?: unknown }).status === 'error',
  );
  const hasEdgeError = Boolean(
    hasEdgeEvalError
    || (edgeId && evaluation?.errors?.some((error) => error.edgeId === edgeId)),
  );
  const hasLabel = hasEdgeLabel || hasNote || hasExtensionLabels;
  const showLabel = hasLabel && (zoom >= EDGE_ZOOM_LABEL_THRESHOLD || hovered || Boolean(selected) || hasEdgeError || hasNote);

  const baseStroke = edge?.strokeColor
    ?? (typeof style?.stroke === 'string' ? style.stroke : undefined)
    ?? '#94a3b8';
  const strokeColor = hasEdgeError ? '#ef4444' : selected ? '#6366f1' : hovered ? '#4f46e5' : baseStroke;
  const strokeWidth = edge?.strokeWidth
    ?? (typeof style?.strokeWidth === 'number' ? style.strokeWidth : 1.75);
  const arrowStyle: EdgeArrowStyle = edge?.arrowStyle ?? 'end';

  const safeMarkerKey = id.replace(/[^A-Za-z0-9_-]/g, '_');
  const endMarkerId = `edge-arrow-end-${safeMarkerKey}`;
  const startMarkerId = `edge-arrow-start-${safeMarkerKey}`;

  const edgeStyle = {
    ...style,
    stroke: strokeColor,
    strokeWidth,
    ...(edge?.dashed ? { strokeDasharray: '6 4' } : {}),
  };

  return (
    <>
      <defs>
        <marker
          id={endMarkerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={strokeColor} />
        </marker>
        <marker
          id={startMarkerId}
          viewBox="0 0 10 10"
          refX="1.5"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 10 1.5 L 1.5 5 L 10 8.5 z" fill={strokeColor} />
        </marker>
      </defs>

      <g
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        <BaseEdge
          id={id}
          path={pathGeometry.edgePath}
          markerStart={arrowStyle === 'start' || arrowStyle === 'both' ? `url(#${startMarkerId})` : undefined}
          markerEnd={arrowStyle === 'end' || arrowStyle === 'both' ? `url(#${endMarkerId})` : undefined}
          style={edgeStyle}
          interactionWidth={22}
        />
      </g>

      {showLabel ? (
        <EdgeLabelRenderer>
          <div
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            className={`nodrag nopan flex max-w-[260px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur-sm transition-colors motion-reduce:transition-none ${
              hasEdgeError
                ? 'border-rose-300 bg-rose-50/95 text-rose-700 dark:border-rose-700 dark:bg-rose-950/95 dark:text-rose-200'
                : selected
                  ? 'border-indigo-400 bg-indigo-50/95 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/95 dark:text-indigo-200'
                  : 'border-slate-200 bg-white/95 text-slate-700 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-200'
            }`}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              pointerEvents: 'all',
              transform: `translate(-50%, -50%) translate(${pathGeometry.labelX}px, ${pathGeometry.labelY}px)`,
            }}
          >
            {hasNote && !hasEdgeLabel && !hasExtensionLabels ? (
              <>
                <MessageSquareText size={12} className="shrink-0 text-slate-500 dark:text-slate-400" />
                <span className="truncate">查看批注</span>
              </>
            ) : null}
            {hasEdgeLabel ? <span className="truncate font-semibold">{edge?.label}</span> : null}
            {hasExtensionLabels ? (
              <span className="flex min-w-0 items-center gap-1">
                {extensionLabels[0]}
                {extensionLabels.length > 1 ? (
                  <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    +{extensionLabels.length - 1}
                  </span>
                ) : null}
              </span>
            ) : null}
            {hasNote && edge ? <NoteBadgeTooltip itemId={edge.id} position="inline" /> : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}
