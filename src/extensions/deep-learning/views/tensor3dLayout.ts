import { analyzeDag } from '../../../core/engine';
import type { GraphEvaluationResult } from '../../../core/types/extension';
import type { CoreEdge, CoreNode, FlowPort } from '../../../core/types/graph';
import {
  evaluateDeepLearningGraph,
  getDeepLearningEdgeEval,
  getDeepLearningNodeEval,
  getDeepLearningSummary,
} from '../engine';
import { formatTensorShape, operatorRegistry } from '../operators';
import type { DeepLearningNodeEval, TensorShape } from '../types';

export interface Tensor3DBlock {
  nodeId: string;
  label: string;
  operatorType: string;
  category: string;
  color: string;
  position: [number, number, number];
  size: [number, number, number];
  shape: TensorShape;
  formattedShape: string;
  paramsCount: number;
  flops: number;
  status: 'ok' | 'error' | 'pending';
  topoLevel: number;
}

export interface Tensor3DConnection {
  edgeId: string;
  sourceId: string;
  targetId: string;
  from: [number, number, number];
  to: [number, number, number];
  controlPoint?: [number, number, number];
  isSkipArc: boolean;
  color: string;
  label?: string;
}

export interface Tensor3DBounds {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
  center: [number, number, number];
}

export interface FitCameraPose {
  position: [number, number, number];
  target: [number, number, number];
  far: number;
  maxDistance: number;
}

export interface Tensor3DSceneData {
  blocks: Tensor3DBlock[];
  connections: Tensor3DConnection[];
  center: [number, number, number];
  spanX: number;
  bounds: Tensor3DBounds;
}

const OPERATOR_COLOR_MAP: Record<string, string> = {
  'dl.input': '#22c55e',
  'dl.conv2d': '#2563eb',
  'dl.maxpool2d': '#06b6d4',
  'dl.avgpool2d': '#06b6d4',
  'dl.batchnorm2d': '#8b5cf6',
  'dl.layernorm': '#8b5cf6',
  'dl.relu': '#f97316',
  'dl.gelu': '#f97316',
  'dl.add': '#14b8a6',
  'dl.concat': '#14b8a6',
  'dl.flatten': '#eab308',
  'dl.linear': '#4f46e5',
  'dl.multihead_attention': '#ec4899',
};

const LEVEL_X_GAP = 1.8;
const BRANCH_Z_GAP = 1.6;

function isDeepLearningNode(node: CoreNode): boolean {
  return node.type.startsWith('dl.') || operatorRegistry.has(node.type);
}

function resolvePortId(handle: string | null | undefined, ports: FlowPort[]): string | undefined {
  if (handle != null) return handle;
  return ports.length === 1 ? ports[0].id : undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Nonlinearly maps tensor dimensions into balanced 3D extents:
 * - 4D feature maps: spatial H/W via sqrt, channel thickness via log2(C + 1)
 * - 3D sequences: seq_len/features via sqrt, batch via log2(B + 1)
 * - 2D/1D vectors: features via sqrt
 */
function computeBlockSize(shape: TensorShape | undefined): [number, number, number] {
  if (!shape || shape.length === 0) {
    return [0.8, 1.0, 1.0];
  }
  if (shape.length >= 4) {
    const channels = shape[shape.length - 3];
    const height = shape[shape.length - 2];
    const width = shape[shape.length - 1];
    const widthX = clamp(0.28 * Math.log2(channels + 1), 0.5, 2.8);
    const heightY = clamp(0.24 * Math.sqrt(height), 0.65, 3.8);
    const depthZ = clamp(0.24 * Math.sqrt(width), 0.65, 3.8);
    return [round2(widthX), round2(heightY), round2(depthZ)];
  }
  if (shape.length === 3) {
    const [batch, seqLen, features] = shape;
    const widthX = clamp(0.45 + 0.22 * Math.log2(batch + 1), 0.6, 1.5);
    const heightY = clamp(0.24 * Math.sqrt(seqLen), 0.7, 3.4);
    const depthZ = clamp(0.2 * Math.sqrt(features), 0.7, 3.6);
    return [round2(widthX), round2(heightY), round2(depthZ)];
  }
  const features = shape[shape.length - 1];
  const widthX = 0.65;
  const heightY = clamp(0.18 * Math.sqrt(features), 0.7, 3.2);
  const depthZ = clamp(0.15 * Math.sqrt(features), 0.55, 2.2);
  return [round2(widthX), round2(heightY), round2(depthZ)];
}

function resolveEvaluation(
  nodes: CoreNode[],
  edges: CoreEdge[],
  dlNodes: CoreNode[],
  provided?: GraphEvaluationResult,
): {
  evaluation: GraphEvaluationResult;
  nodeEvals: Map<string, DeepLearningNodeEval>;
} {
  const summary = provided ? getDeepLearningSummary(provided) : undefined;
  const useProvided = Boolean(
    provided
    && summary
    && dlNodes.every((node) => Boolean(getDeepLearningNodeEval(provided, node.id))),
  );
  const evaluation = useProvided
    ? provided!
    : evaluateDeepLearningGraph({ nodes, edges, extensionData: {} });

  const nodeEvals = new Map<string, DeepLearningNodeEval>();
  for (const node of dlNodes) {
    const evalItem = getDeepLearningNodeEval(evaluation, node.id);
    if (evalItem) {
      nodeEvals.set(node.id, evalItem);
    }
  }
  return { evaluation, nodeEvals };
}

function computeTopoLevels(dlNodes: CoreNode[], dlEdges: CoreEdge[]): Map<string, number> {
  const levelById = new Map<string, number>();
  const incomingSources = new Map<string, string[]>();
  for (const node of dlNodes) {
    incomingSources.set(node.id, []);
  }
  for (const edge of dlEdges) {
    incomingSources.get(edge.target)?.push(edge.source);
  }

  const dag = analyzeDag(dlNodes, dlEdges);
  if (dag.topologicalOrder.length === dlNodes.length) {
    for (const nodeId of dag.topologicalOrder) {
      const parents = incomingSources.get(nodeId) ?? [];
      if (parents.length === 0) {
        levelById.set(nodeId, 0);
      } else {
        const level = Math.max(...parents.map((parentId) => (levelById.get(parentId) ?? 0) + 1));
        levelById.set(nodeId, level);
      }
    }
    return levelById;
  }

  // Fallback for cyclic graphs: preserve relative 2D horizontal ordering cleanly.
  const ordered = [...dlNodes].sort((a, b) => a.position.x - b.position.x || a.id.localeCompare(b.id));
  ordered.forEach((node, index) => {
    levelById.set(node.id, index);
  });
  return levelById;
}

/**
 * Computes a deterministic 3D tensor visualization scene along the X topological
 * axis with nonlinear spatial/channel scaling and elevated skip-connection arcs.
 */
export function buildTensor3DScene(
  nodes: CoreNode[],
  edges: CoreEdge[],
  evaluation?: GraphEvaluationResult,
): Tensor3DSceneData {
  const dlNodes = nodes.filter(isDeepLearningNode);
  if (dlNodes.length === 0) {
    return {
      blocks: [],
      connections: [],
      center: [0, 0, 0],
      spanX: 0,
      bounds: {
        min: [0, 0, 0],
        max: [0, 0, 0],
        size: [0, 0, 0],
        center: [0, 0, 0],
      },
    };
  }

  const dlNodeById = new Map(dlNodes.map((node) => [node.id, node]));
  const dlEdges = edges.filter((edge) => dlNodeById.has(edge.source) && dlNodeById.has(edge.target));
  const { evaluation: resolvedEval, nodeEvals } = resolveEvaluation(nodes, edges, dlNodes, evaluation);
  const levelById = computeTopoLevels(dlNodes, dlEdges);

  const nodesByLevel = new Map<number, CoreNode[]>();
  for (const node of dlNodes) {
    const level = levelById.get(node.id) ?? 0;
    const bucket = nodesByLevel.get(level) ?? [];
    bucket.push(node);
    nodesByLevel.set(level, bucket);
  }

  const sortedLevels = [...nodesByLevel.keys()].sort((a, b) => a - b);
  const blockSpecs = new Map<string, {
    node: CoreNode;
    size: [number, number, number];
    shape: TensorShape;
    formattedShape: string;
    paramsCount: number;
    flops: number;
    status: 'ok' | 'error' | 'pending';
    topoLevel: number;
  }>();

  for (const node of dlNodes) {
    const nodeEval = nodeEvals.get(node.id);
    const shape = nodeEval?.outputShape ?? [];
    const status = nodeEval?.status ?? 'pending';
    const formattedShape = nodeEval?.formattedOutputShape
      ?? (shape.length > 0 ? formatTensorShape(shape, nodeEval?.hasBatchAxis) : status === 'error' ? 'Error' : 'Pending');
    blockSpecs.set(node.id, {
      node,
      size: computeBlockSize(nodeEval?.outputShape),
      shape,
      formattedShape,
      paramsCount: nodeEval?.paramsCount ?? 0,
      flops: nodeEval?.flops ?? 0,
      status,
      topoLevel: levelById.get(node.id) ?? 0,
    });
  }

  const blocks: Tensor3DBlock[] = [];
  const blockById = new Map<string, Tensor3DBlock>();
  let cursorX = 0;
  let previousHalfWidth = 0;

  for (let levelIdx = 0; levelIdx < sortedLevels.length; levelIdx += 1) {
    const level = sortedLevels[levelIdx];
    const group = [...(nodesByLevel.get(level) ?? [])].sort(
      (a, b) => a.position.y - b.position.y || a.id.localeCompare(b.id),
    );
    const maxLevelWidth = Math.max(...group.map((node) => blockSpecs.get(node.id)!.size[0]));
    const currentHalfWidth = maxLevelWidth / 2;

    if (levelIdx > 0) {
      cursorX += previousHalfWidth + LEVEL_X_GAP + currentHalfWidth;
    }
    previousHalfWidth = currentHalfWidth;

    const maxLevelDepth = Math.max(...group.map((node) => blockSpecs.get(node.id)!.size[2]));
    const zStep = maxLevelDepth + BRANCH_Z_GAP;

    group.forEach((node, index) => {
      const spec = blockSpecs.get(node.id)!;
      const definition = operatorRegistry.get(node.type);
      const z = group.length === 1 ? 0 : round2((index - (group.length - 1) / 2) * zStep);
      const color = definition?.color ?? OPERATOR_COLOR_MAP[node.type] ?? '#64748b';
      const block: Tensor3DBlock = {
        nodeId: node.id,
        label: node.data.title || definition?.label || node.type,
        operatorType: node.type,
        category: definition?.category ?? '其他',
        color,
        position: [round2(cursorX), 0, z],
        size: spec.size,
        shape: spec.shape,
        formattedShape: spec.formattedShape,
        paramsCount: spec.paramsCount,
        flops: spec.flops,
        status: spec.status,
        topoLevel: spec.topoLevel,
      };
      blocks.push(block);
      blockById.set(node.id, block);
    });
  }

  const connections: Tensor3DConnection[] = [];
  for (const edge of dlEdges) {
    const sourceBlock = blockById.get(edge.source);
    const targetBlock = blockById.get(edge.target);
    const targetNode = dlNodeById.get(edge.target);
    if (!sourceBlock || !targetBlock || !targetNode) continue;

    const from: [number, number, number] = [
      round2(sourceBlock.position[0] + sourceBlock.size[0] / 2),
      sourceBlock.position[1],
      sourceBlock.position[2],
    ];
    const to: [number, number, number] = [
      round2(targetBlock.position[0] - targetBlock.size[0] / 2),
      targetBlock.position[1],
      targetBlock.position[2],
    ];

    const targetPorts = operatorRegistry.get(targetNode.type)?.inputs ?? [];
    const targetPort = resolvePortId(edge.targetHandle, targetPorts);
    const levelDiff = targetBlock.topoLevel - sourceBlock.topoLevel;
    const isSkipTarget = targetNode.type === 'dl.add' || targetNode.type === 'dl.concat';
    const isSkipArc = levelDiff > 1 || levelDiff < 1 || (isSkipTarget && targetPort === 'in_b');

    const edgeEval = getDeepLearningEdgeEval(resolvedEval, edge.id);
    const color = edgeEval?.status === 'error'
      ? '#ef4444'
      : isSkipArc
        ? '#14b8a6'
        : '#64748b';

    const controlPoint: [number, number, number] | undefined = isSkipArc
      ? [
        round2((from[0] + to[0]) / 2),
        round2(
          Math.max(from[1], to[1])
          + Math.max(sourceBlock.size[1], targetBlock.size[1]) / 2
          + 1.4
          + 0.35 * Math.max(0, Math.abs(levelDiff) - 1),
        ),
        round2((from[2] + to[2]) / 2),
      ]
      : undefined;

    connections.push({
      edgeId: edge.id,
      sourceId: edge.source,
      targetId: edge.target,
      from,
      to,
      ...(controlPoint ? { controlPoint } : {}),
      isSkipArc,
      color,
      ...(edgeEval?.formattedShape ? { label: edgeEval.formattedShape } : {}),
    });
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const block of blocks) {
    const [x, y, z] = block.position;
    const [w, h, d] = block.size;
    minX = Math.min(minX, x - w / 2);
    maxX = Math.max(maxX, x + w / 2);
    minY = Math.min(minY, y - h / 2);
    maxY = Math.max(maxY, y + h / 2);
    minZ = Math.min(minZ, z - d / 2);
    maxZ = Math.max(maxZ, z + d / 2);
  }
  for (const conn of connections) {
    if (conn.controlPoint) {
      const [cx, cy, cz] = conn.controlPoint;
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
      minZ = Math.min(minZ, cz);
      maxZ = Math.max(maxZ, cz);
    }
  }

  const center: [number, number, number] = [
    round2((minX + maxX) / 2),
    round2((minY + maxY) / 2),
    round2((minZ + maxZ) / 2),
  ];
  const size: [number, number, number] = [
    round2(Math.max(0, maxX - minX)),
    round2(Math.max(0, maxY - minY)),
    round2(Math.max(0, maxZ - minZ)),
  ];
  const bounds: Tensor3DBounds = {
    min: [round2(minX), round2(minY), round2(minZ)],
    max: [round2(maxX), round2(maxY), round2(maxZ)],
    size,
    center,
  };
  const spanX = size[0];

  return {
    blocks,
    connections,
    center,
    spanX,
    bounds,
  };
}

type Vec3 = [number, number, number];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/**
 * Computes a perspective camera pose that frames all 8 corners of `bounds`
 * inside both the vertical and horizontal frustum planes with ~18% padding.
 */
export function computeFitCameraPose(
  bounds: Tensor3DBounds,
  aspect: number,
  fovDeg = 45,
): FitCameraPose {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.05 ? aspect : 1;
  const safeFovDeg = Number.isFinite(fovDeg) && fovDeg > 5 && fovDeg < 175 ? fovDeg : 45;
  const fovRad = (safeFovDeg * Math.PI) / 180;
  const tanHalfY = Math.tan(fovRad / 2);
  const tanHalfX = tanHalfY * safeAspect;
  const margin = 1.12;

  const dir = normalize3([0.08, 0.34, 0.937]);
  const forward: Vec3 = [-dir[0], -dir[1], -dir[2]];
  const right = normalize3(cross3(forward, [0, 1, 0]));
  const camUp = normalize3(cross3(right, forward));
  const target: Vec3 = [...bounds.center];

  let requiredDist = 4;
  const xs = [bounds.min[0], bounds.max[0]];
  const ys = [bounds.min[1], bounds.max[1]];
  const zs = [bounds.min[2], bounds.max[2]];

  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const offset: Vec3 = [x - target[0], y - target[1], z - target[2]];
        const xCam = Math.abs(dot3(offset, right));
        const yCam = Math.abs(dot3(offset, camUp));
        const zOffset = dot3(offset, dir);
        const distForX = zOffset + (xCam * margin) / tanHalfX;
        const distForY = zOffset + (yCam * margin) / tanHalfY;
        const distForNear = zOffset + 1;
        requiredDist = Math.max(requiredDist, distForX, distForY, distForNear);
      }
    }
  }

  const distance = Math.ceil(requiredDist * 1000) / 1000;
  const position: Vec3 = [
    target[0] + dir[0] * distance,
    target[1] + dir[1] * distance,
    target[2] + dir[2] * distance,
  ];
  const radius = Math.hypot(bounds.size[0], bounds.size[1], bounds.size[2]) / 2;
  const far = Math.max(200, Math.ceil((distance + radius * 2) * 3));
  const maxDistance = Math.max(80, Math.ceil(distance * 3));

  return {
    position,
    target,
    far,
    maxDistance,
  };
}
