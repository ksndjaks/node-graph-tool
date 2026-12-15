import dagre from '@dagrejs/dagre';
import type { CoreEdge, CoreNode, Point } from '../types/graph';
import type { AutoLayoutOptions } from '../types/store';

export interface DagreLayoutResult {
  positions: Record<string, Point>;
  width: number;
  height: number;
}

export function computeDagreLayout(
  nodes: CoreNode[],
  edges: CoreEdge[],
  options: AutoLayoutOptions = {},
): DagreLayoutResult {
  const graph = new dagre.graphlib.Graph({ directed: true });
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: options.direction ?? 'LR',
    ranksep: options.rankSep ?? 90,
    nodesep: options.nodeSep ?? 70,
    marginx: options.marginX ?? 60,
    marginy: options.marginY ?? 60,
  });

  const sizes = new Map<string, { width: number; height: number }>();
  for (const node of nodes) {
    const size = { width: node.width ?? 180, height: node.height ?? 110 };
    sizes.set(node.id, size);
    graph.setNode(node.id, { ...size });
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  for (const edge of edges) {
    if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
      graph.setEdge(edge.source, edge.target);
    }
  }

  dagre.layout(graph);
  const positions: Record<string, Point> = {};
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of nodes) {
    const layoutNode = graph.node(node.id);
    const size = sizes.get(node.id)!;
    const position = {
      x: layoutNode.x - size.width / 2,
      y: layoutNode.y - size.height / 2,
    };
    positions[node.id] = position;
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
    maxX = Math.max(maxX, position.x + size.width);
    maxY = Math.max(maxY, position.y + size.height);
  }

  return {
    positions,
    width: nodes.length ? maxX - minX : 0,
    height: nodes.length ? maxY - minY : 0,
  };
}
