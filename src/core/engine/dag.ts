import type { CoreEdge, CoreNode } from '../types/graph';

export class CycleError extends Error {
  readonly cycle: string[];

  constructor(cycle: string[]) {
    super(`检测到循环依赖: ${cycle.join(' -> ')}`);
    this.name = 'CycleError';
    this.cycle = cycle;
  }
}

type NodeIdSource = Pick<CoreNode, 'id'>;
type EdgeEndpointSource = Pick<CoreEdge, 'source' | 'target'>;

function assertEndpoints(nodes: NodeIdSource[], edges: EdgeEndpointSource[]): Set<string> {
  const nodeIds = new Set(nodes.map((node) => node.id));
  for (const edge of edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      throw new Error(`连线 ${edge.source} -> ${edge.target} 引用了不存在的节点`);
    }
  }
  return nodeIds;
}

/** Stable Kahn topological sort. Throws CycleError when the graph is not a DAG. */
export function topologicalSort(
  nodes: NodeIdSource[],
  edges: EdgeEndpointSource[],
): string[] {
  const nodeIds = assertEndpoints(nodes, edges);
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const id of nodeIds) {
    indegree.set(id, 0);
    outgoing.set(id, []);
  }
  for (const edge of edges) {
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
    outgoing.get(edge.source)?.push(edge.target);
  }

  const queue = [...nodeIds].filter((id) => indegree.get(id) === 0);
  const result: string[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    result.push(id);
    for (const target of outgoing.get(id) ?? []) {
      const nextIndegree = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, nextIndegree);
      if (nextIndegree === 0) queue.push(target);
    }
  }

  if (result.length !== nodes.length) {
    const cycle = detectCycle(nodes, edges) ?? [];
    throw new CycleError(cycle);
  }
  return result;
}

/** Returns one concrete cycle path, or null when the graph is acyclic. */
export function detectCycle(
  nodes: NodeIdSource[],
  edges: EdgeEndpointSource[],
): string[] | null {
  const nodeIds = assertEndpoints(nodes, edges);
  const outgoing = new Map<string, string[]>();
  for (const id of nodeIds) outgoing.set(id, []);
  for (const edge of edges) outgoing.get(edge.source)?.push(edge.target);

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const target of outgoing.get(id) ?? []) {
      if ((state.get(target) ?? 0) === 0) {
        const cycle = visit(target);
        if (cycle) return cycle;
      } else if (state.get(target) === 1) {
        const start = stack.indexOf(target);
        return [...stack.slice(start), target];
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };

  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) {
      const cycle = visit(id);
      if (cycle) return cycle;
    }
  }
  return null;
}

export interface DagAnalysis {
  topologicalOrder: string[];
  cycle: string[] | null;
}

export function analyzeDag(nodes: NodeIdSource[], edges: EdgeEndpointSource[]): DagAnalysis {
  const cycle = detectCycle(nodes, edges);
  return {
    topologicalOrder: cycle ? [] : topologicalSort(nodes, edges),
    cycle,
  };
}
