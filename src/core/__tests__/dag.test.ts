import { describe, expect, it } from 'vitest';
import { analyzeDag, detectCycle, topologicalSort } from '../engine/dag';

describe('DAG engine', () => {
  const nodes = [{ id: 'node_a' }, { id: 'node_b' }, { id: 'node_c' }, { id: 'node_d' }];
  const edges = [
    { source: 'node_a', target: 'node_b' },
    { source: 'node_a', target: 'node_c' },
    { source: 'node_b', target: 'node_d' },
    { source: 'node_c', target: 'node_d' },
  ];

  it('returns a stable topological order for a DAG', () => {
    expect(topologicalSort(nodes, edges)).toEqual(['node_a', 'node_b', 'node_c', 'node_d']);
    expect(detectCycle(nodes, edges)).toBeNull();
  });

  it('detects a concrete cycle path', () => {
    const cyclicEdges = [...edges, { source: 'node_d', target: 'node_a' }];
    expect(detectCycle(nodes, cyclicEdges)).toEqual(['node_a', 'node_b', 'node_d', 'node_a']);
    expect(() => topologicalSort(nodes, cyclicEdges)).toThrow(/循环依赖/);
    expect(analyzeDag(nodes, cyclicEdges)).toEqual({
      topologicalOrder: [],
      cycle: ['node_a', 'node_b', 'node_d', 'node_a'],
    });
  });

  it('rejects edges whose endpoints do not exist', () => {
    expect(() => topologicalSort(nodes, [{ source: 'node_a', target: 'missing' }]))
      .toThrow(/不存在的节点/);
  });
});
