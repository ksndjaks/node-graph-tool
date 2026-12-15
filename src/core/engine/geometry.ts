import { nodeRegistry } from '../registry';
import type { GroupFrameAnnotation } from '../types/annotations';
import type { CoreNode, EdgePathStyle, FlowPort, Point, PortSide } from '../types/graph';

export interface MeasuredSize {
  width: number;
  height: number;
}

export interface RotatedAABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  center: Point;
}

export interface PortWorldAnchor {
  point: Point;
  normal: Point;
  rfPosition: PortSide;
  localPercent: number;
}

export interface EdgeEndpointAnchor {
  point: Point;
  normal: Point;
}

export interface EdgePathGeometry {
  svgPath: string;
  labelPoint: Point;
}

const DEFAULT_NODE_WIDTH = 180;
const DEFAULT_NODE_HEIGHT = 110;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeVector(vector: Point, fallback: Point = { x: 1, y: 0 }): Point {
  const length = Math.hypot(vector.x, vector.y);
  if (!Number.isFinite(length) || length < 1e-9) {
    return { ...fallback };
  }
  return { x: vector.x / length, y: vector.y / length };
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Normalizes any angle in degrees into `[0, 360)`. */
export function normalizeRotation(deg?: number): number {
  if (deg === undefined || !Number.isFinite(deg)) return 0;
  const mod = ((deg % 360) + 360) % 360;
  return mod === 0 ? 0 : mod;
}

/** Computes the axis-aligned bounding box of a center-rotated rectangle. */
export function getRotatedAABB(
  rect: { x: number; y: number; width: number; height: number },
  rotation?: number,
): RotatedAABB {
  const width = Math.max(0, rect.width);
  const height = Math.max(0, rect.height);
  const center: Point = {
    x: rect.x + width / 2,
    y: rect.y + height / 2,
  };
  const angleDeg = normalizeRotation(rotation);
  if (angleDeg === 0) {
    return {
      minX: rect.x,
      minY: rect.y,
      maxX: rect.x + width,
      maxY: rect.y + height,
      width,
      height,
      center,
    };
  }

  const rad = (angleDeg * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const halfW = (width * absCos + height * absSin) / 2;
  const halfH = (width * absSin + height * absCos) / 2;

  return {
    minX: center.x - halfW,
    minY: center.y - halfH,
    maxX: center.x + halfW,
    maxY: center.y + halfH,
    width: halfW * 2,
    height: halfH * 2,
    center,
  };
}

function defaultPortSide(kind: 'input' | 'output'): PortSide {
  return kind === 'input' ? 'left' : 'right';
}

function mapNormalToPortSide(normal: Point): PortSide {
  if (Math.abs(normal.x) >= Math.abs(normal.y)) {
    return normal.x >= 0 ? 'right' : 'left';
  }
  return normal.y >= 0 ? 'bottom' : 'top';
}

function resolvePositiveDimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Resolves a node's unrotated rectangle using priority:
 * `node.width/height` -> `measuredSize` -> `nodeRegistry.defaultSize` -> `180x110`.
 */
export function resolveNodeRect(
  node: CoreNode,
  measuredSize?: MeasuredSize,
): { x: number; y: number; width: number; height: number } {
  const defaultSize = nodeRegistry.get(node.type)?.defaultSize;
  const width = resolvePositiveDimension(node.width)
    ?? resolvePositiveDimension(measuredSize?.width)
    ?? resolvePositiveDimension(defaultSize?.width)
    ?? DEFAULT_NODE_WIDTH;
  const height = resolvePositiveDimension(node.height)
    ?? resolvePositiveDimension(measuredSize?.height)
    ?? resolvePositiveDimension(defaultSize?.height)
    ?? DEFAULT_NODE_HEIGHT;
  return {
    x: node.position.x,
    y: node.position.y,
    width,
    height,
  };
}

/**
 * Computes a port's exact world coordinate, rotated unit outward normal, React Flow
 * handle side, and local percentage along its side.
 */
export function getPortWorldAnchor(
  node: CoreNode,
  port: FlowPort,
  kind: 'input' | 'output',
  allSidePorts?: FlowPort[],
  measuredSize?: MeasuredSize,
): PortWorldAnchor {
  const { width, height } = resolveNodeRect(node, measuredSize);
  const fallbackSide = defaultPortSide(kind);
  const side: PortSide = port.position ?? fallbackSide;

  let localPercent: number;
  if (typeof port.offset === 'number' && Number.isFinite(port.offset)) {
    localPercent = clamp(port.offset, 0, 100);
  } else {
    const candidates = allSidePorts ?? (kind === 'input' ? node.data.inputs : node.data.outputs) ?? [];
    const sameSidePorts = candidates.filter((candidate) => (candidate.position ?? fallbackSide) === side);
    const index = sameSidePorts.findIndex((candidate) => candidate.id === port.id);
    localPercent = index >= 0 && sameSidePorts.length > 0
      ? ((index + 1) / (sameSidePorts.length + 1)) * 100
      : 50;
  }

  const t = localPercent / 100;
  let localPoint: Point;
  let localNormal: Point;

  if (side === 'left') {
    localPoint = { x: -width / 2, y: (t - 0.5) * height };
    localNormal = { x: -1, y: 0 };
  } else if (side === 'right') {
    localPoint = { x: width / 2, y: (t - 0.5) * height };
    localNormal = { x: 1, y: 0 };
  } else if (side === 'top') {
    localPoint = { x: (t - 0.5) * width, y: -height / 2 };
    localNormal = { x: 0, y: -1 };
  } else {
    localPoint = { x: (t - 0.5) * width, y: height / 2 };
    localNormal = { x: 0, y: 1 };
  }

  const angleRad = (normalizeRotation(node.rotation) * Math.PI) / 180;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const center: Point = {
    x: node.position.x + width / 2,
    y: node.position.y + height / 2,
  };

  const point: Point = {
    x: center.x + localPoint.x * cos - localPoint.y * sin,
    y: center.y + localPoint.x * sin + localPoint.y * cos,
  };
  const normal = normalizeVector({
    x: localNormal.x * cos - localNormal.y * sin,
    y: localNormal.x * sin + localNormal.y * cos,
  }, localNormal);

  return {
    point,
    normal,
    rfPosition: mapNormalToPortSide(normal),
    localPercent,
  };
}

function dedupePolylinePoints(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const prev = result[result.length - 1];
    if (!prev || Math.hypot(point.x - prev.x, point.y - prev.y) > 1e-4) {
      result.push(point);
    }
  }
  return result;
}

function polylineMidpoint(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return { ...points[0] };

  let totalLength = 0;
  const lengths: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lengths.push(len);
    totalLength += len;
  }
  if (totalLength < 1e-6) {
    return {
      x: (points[0].x + points[points.length - 1].x) / 2,
      y: (points[0].y + points[points.length - 1].y) / 2,
    };
  }

  const half = totalLength / 2;
  let traversed = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const segLen = lengths[i];
    if (traversed + segLen >= half) {
      const ratio = segLen > 1e-9 ? (half - traversed) / segLen : 0;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * ratio,
        y: points[i].y + (points[i + 1].y - points[i].y) * ratio,
      };
    }
    traversed += segLen;
  }
  return { ...points[points.length - 1] };
}

function buildOrthogonalWaypoints(
  source: EdgeEndpointAnchor,
  target: EdgeEndpointAnchor,
  sNorm: Point,
  tNorm: Point,
): Point[] {
  const dist = Math.hypot(target.point.x - source.point.x, target.point.y - source.point.y);
  const stub = Math.max(20, Math.min(40, dist * 0.25));
  const p0 = source.point;
  const p1: Point = { x: p0.x + sNorm.x * stub, y: p0.y + sNorm.y * stub };
  const p4 = target.point;
  const p3: Point = { x: p4.x + tNorm.x * stub, y: p4.y + tNorm.y * stub };

  const sourceHorizontal = Math.abs(sNorm.x) >= Math.abs(sNorm.y);
  const targetHorizontal = Math.abs(tNorm.x) >= Math.abs(tNorm.y);

  let raw: Point[];
  if (sourceHorizontal && targetHorizontal) {
    const midX = (p1.x + p3.x) / 2;
    raw = [p0, p1, { x: midX, y: p1.y }, { x: midX, y: p3.y }, p3, p4];
  } else if (!sourceHorizontal && !targetHorizontal) {
    const midY = (p1.y + p3.y) / 2;
    raw = [p0, p1, { x: p1.x, y: midY }, { x: p3.x, y: midY }, p3, p4];
  } else if (sourceHorizontal) {
    raw = [p0, p1, { x: p3.x, y: p1.y }, p3, p4];
  } else {
    raw = [p0, p1, { x: p1.x, y: p3.y }, p3, p4];
  }

  return dedupePolylinePoints(raw);
}

/**
 * Computes SVG path and label midpoint between two port anchors using their true
 * outward normals so rotated nodes and SVG exports share identical curve geometry.
 */
export function computeEdgePathGeometry(
  source: EdgeEndpointAnchor,
  target: EdgeEndpointAnchor,
  pathStyle: EdgePathStyle = 'bezier',
): EdgePathGeometry {
  const sx = source.point.x;
  const sy = source.point.y;
  const tx = target.point.x;
  const ty = target.point.y;
  const sNorm = normalizeVector(source.normal, { x: 1, y: 0 });
  const tNorm = normalizeVector(target.normal, { x: -1, y: 0 });

  if (pathStyle === 'straight') {
    return {
      svgPath: `M ${roundCoord(sx)} ${roundCoord(sy)} L ${roundCoord(tx)} ${roundCoord(ty)}`,
      labelPoint: { x: (sx + tx) / 2, y: (sy + ty) / 2 },
    };
  }

  if (pathStyle === 'step' || pathStyle === 'smoothstep') {
    const waypoints = buildOrthogonalWaypoints(source, target, sNorm, tNorm);
    const labelPoint = polylineMidpoint(waypoints);

    if (pathStyle === 'step' || waypoints.length < 3) {
      const svgPath = waypoints
        .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${roundCoord(pt.x)} ${roundCoord(pt.y)}`)
        .join(' ');
      return { svgPath, labelPoint };
    }

    const parts: string[] = [`M ${roundCoord(waypoints[0].x)} ${roundCoord(waypoints[0].y)}`];
    for (let i = 1; i < waypoints.length - 1; i += 1) {
      const prev = waypoints[i - 1];
      const curr = waypoints[i];
      const next = waypoints[i + 1];
      const len1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      const len2 = Math.hypot(next.x - curr.x, next.y - curr.y);
      const radius = Math.min(8, len1 / 2, len2 / 2);

      if (radius < 0.5) {
        parts.push(`L ${roundCoord(curr.x)} ${roundCoord(curr.y)}`);
        continue;
      }

      const d1 = normalizeVector({ x: curr.x - prev.x, y: curr.y - prev.y });
      const d2 = normalizeVector({ x: next.x - curr.x, y: next.y - curr.y });
      const enter: Point = { x: curr.x - d1.x * radius, y: curr.y - d1.y * radius };
      const leave: Point = { x: curr.x + d2.x * radius, y: curr.y + d2.y * radius };
      parts.push(`L ${roundCoord(enter.x)} ${roundCoord(enter.y)}`);
      parts.push(`Q ${roundCoord(curr.x)} ${roundCoord(curr.y)} ${roundCoord(leave.x)} ${roundCoord(leave.y)}`);
    }
    const last = waypoints[waypoints.length - 1];
    parts.push(`L ${roundCoord(last.x)} ${roundCoord(last.y)}`);
    return { svgPath: parts.join(' '), labelPoint };
  }

  const dist = Math.hypot(tx - sx, ty - sy);
  const controlOffset = dist < 1 ? 40 : Math.max(40, Math.min(180, dist * 0.45));
  const c1: Point = {
    x: sx + sNorm.x * controlOffset,
    y: sy + sNorm.y * controlOffset,
  };
  const c2: Point = {
    x: tx + tNorm.x * controlOffset,
    y: ty + tNorm.y * controlOffset,
  };

  const svgPath = `M ${roundCoord(sx)} ${roundCoord(sy)} C ${roundCoord(c1.x)} ${roundCoord(c1.y)}, ${roundCoord(c2.x)} ${roundCoord(c2.y)}, ${roundCoord(tx)} ${roundCoord(ty)}`;
  const labelPoint: Point = {
    x: 0.125 * sx + 0.375 * c1.x + 0.375 * c2.x + 0.125 * tx,
    y: 0.125 * sy + 0.375 * c1.y + 0.375 * c2.y + 0.125 * ty,
  };
  return { svgPath, labelPoint };
}

/**
 * Returns the topmost uncollapsed group whose rectangle contains `point`,
 * ordered by highest `zIndex` and later array index.
 */
export function findTargetGroupForPoint(
  point: Point,
  groups: GroupFrameAnnotation[],
  excludeGroupIds?: Set<string>,
): GroupFrameAnnotation | null {
  let winner: { group: GroupFrameAnnotation; z: number; index: number } | null = null;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    if (group.collapsed) continue;
    if (excludeGroupIds?.has(group.id)) continue;
    const inside = point.x >= group.x
      && point.x <= group.x + group.width
      && point.y >= group.y
      && point.y <= group.y + group.height;
    if (!inside) continue;

    const z = group.zIndex ?? -10;
    if (!winner || z > winner.z || (z === winner.z && index > winner.index)) {
      winner = { group, z, index };
    }
  }
  return winner ? winner.group : null;
}
