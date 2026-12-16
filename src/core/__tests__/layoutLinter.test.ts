import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentApi } from '../agent/agentApi';
import { lintLayout } from '../agent/layoutLinter';
import type { LayoutLintCode, LayoutLintIssue, LayoutLintReport } from '../agent/layoutLinter';
import { getRotatedAABB } from '../engine/geometry';
import { useFlowStore } from '../store';
import { cancelPendingDraftSave } from '../store/persistence';
import type { GroupFrameAnnotation } from '../types/annotations';
import type { CoreEdge, CoreNode, FlowPort } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import { makeEdge, makeGroup, makeNode, makeProject } from './helpers';

function projectWith(input: {
  nodes?: CoreNode[];
  edges?: CoreEdge[];
  groups?: GroupFrameAnnotation[];
}): FlowProjectFile {
  return makeProject({
    graph: { nodes: input.nodes ?? [], edges: input.edges ?? [] },
    annotations: { stickyNotes: [], groups: input.groups ?? [], itemNotes: {} },
  });
}

function issuesOf(report: LayoutLintReport, code: LayoutLintCode): LayoutLintIssue[] {
  return report.issues.filter((issue) => issue.code === code);
}

function expectNoIssue(report: LayoutLintReport, code: LayoutLintCode): void {
  expect(issuesOf(report, code)).toHaveLength(0);
}

function makePorts(prefix: string, count: number, position?: FlowPort['position']): FlowPort[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index + 1}`,
    label: `${prefix}${index + 1}`,
    ...(position ? { position } : {}),
  }));
}

function shapeNode(id: string, x: number, y: number, overrides: Partial<CoreNode> = {}): CoreNode {
  return makeNode(id, x, y, {
    type: 'core.shape.rect',
    ...overrides,
    data: {
      title: id,
      customProps: {},
      inputs: [],
      outputs: [],
      ...(overrides.data ?? {}),
    },
  });
}

describe('layout linter (V2.3 空间布局体检)', () => {
  it('reports NODE_OVERLAP with a safe minimal separation suggestion', () => {
    const nodes = [makeNode('node_a', 0, 0), makeNode('node_b', 140, 0)];
    const report = lintLayout(projectWith({ nodes, edges: [makeEdge('edge_ab', 'node_a', 'node_b')] }));

    const issues = issuesOf(report, 'NODE_OVERLAP');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('error');
    expect(issues[0].confidence).toBe('high');
    expect(issues[0].itemIds).toEqual(['node_a', 'node_b']);
    expect(issues[0].metrics?.overlapDepthPx).toBeCloseTo(40, 2);
    // 只移动面积更小的一侧（面积相同时取项目顺序靠后者），并留出 24px 间距
    expect(issues[0].suggestedOperations).toEqual([
      { op: 'updateNode', id: 'node_b', patch: { position: { x: 204, y: 0 } } },
    ]);
  });

  it('使用精确 SAT 判定 45° 旋转节点，不被 AABB 粗筛误报', () => {
    const diamond = { width: 100, height: 100 };
    const rotatedA = getRotatedAABB({ x: 0, y: 0, ...diamond }, 45);
    const rotatedB = getRotatedAABB({ x: 110, y: 110, ...diamond }, 45);
    // 前提：两个 45° 正方形的 AABB 确实相交
    expect(rotatedA.maxX).toBeGreaterThan(rotatedB.minX);
    expect(rotatedA.maxY).toBeGreaterThan(rotatedB.minY);

    const separated = projectWith({
      nodes: [
        makeNode('node_a', 0, 0, { ...diamond, rotation: 45 }),
        makeNode('node_b', 110, 110, { ...diamond, rotation: 45 }),
      ],
    });
    expectNoIssue(lintLayout(separated), 'NODE_OVERLAP');

    const overlapping = projectWith({
      nodes: [
        makeNode('node_a', 0, 0, { ...diamond, rotation: 45 }),
        makeNode('node_b', 60, 0, { ...diamond, rotation: 45 }),
      ],
    });
    expect(issuesOf(lintLayout(overlapping), 'NODE_OVERLAP')).toHaveLength(1);
  });

  it('把恰好贴边与亚像素重叠排除在 NODE_OVERLAP 之外', () => {
    expectNoIssue(
      lintLayout(projectWith({ nodes: [makeNode('node_a', 0, 0), makeNode('node_b', 180, 0)] })),
      'NODE_OVERLAP',
    );
    expectNoIssue(
      lintLayout(projectWith({ nodes: [makeNode('node_a', 0, 0), makeNode('node_b', 179.7, 0)] })),
      'NODE_OVERLAP',
    );
  });

  it('泳道与折叠分组的隐藏成员不参与几何诊断', () => {
    const lane = makeNode('lane_1', 0, 0, { type: 'core.card.swimlane', width: 520, height: 320 });
    const insideLane = makeNode('proc_1', 40, 40);
    expectNoIssue(lintLayout(projectWith({ nodes: [lane, insideLane] })), 'NODE_OVERLAP');

    const hidden = makeNode('node_hidden', 300, 300);
    const visible = makeNode('node_visible', 320, 320);
    const collapsed = makeGroup('group_collapsed', 260, 260, 500, 400, ['node_hidden'], [], { collapsed: true });
    const report = lintLayout(projectWith({ nodes: [hidden, visible], groups: [collapsed] }));
    expectNoIssue(report, 'NODE_OVERLAP');
  });

  it('按中英文宽度估算 TEXT_OVERFLOW，并给出扩高建议', () => {
    const longTitle = '这是一段很长的中文标题需要换行才能完整显示';
    const node = shapeNode('node_text', 0, 0, {
      width: 200,
      height: 44,
      data: { title: longTitle, customProps: {}, inputs: [], outputs: [] },
    });
    const issues = issuesOf(lintLayout(projectWith({ nodes: [node] })), 'TEXT_OVERFLOW');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('warning');
    expect(['low', 'medium']).toContain(issues[0].confidence);
    expect(issues[0].metrics?.estimatedLines).toBeGreaterThan(1);
    expect(issues[0].suggestedOperations?.[0]).toMatchObject({ op: 'updateNode', id: 'node_text' });
    const patch = issues[0].suggestedOperations?.[0];
    expect(patch && patch.op === 'updateNode' ? patch.patch.height : undefined).toBeGreaterThan(44);

    const shortNode = shapeNode('node_short', 0, 0, {
      width: 200,
      height: 120,
      data: { title: '短标题', customProps: {}, inputs: [], outputs: [] },
    });
    expectNoIssue(lintLayout(projectWith({ nodes: [shortNode] })), 'TEXT_OVERFLOW');
  });

  it('检测连线穿过非起终点节点，并排除起终点与泳道', () => {
    const nodes = [makeNode('node_a', 0, 0), makeNode('node_b', 600, 0), makeNode('node_c', 280, 0)];
    const edges = [makeEdge('edge_ab', 'node_a', 'node_b')];
    const report = lintLayout(projectWith({ nodes, edges }));
    const issues = issuesOf(report, 'EDGE_THROUGH_NODE');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('error');
    expect(issues[0].itemIds).toEqual(['edge_ab', 'node_c']);
    expect(issues[0].metrics?.penetrationDepthPx).toBeGreaterThan(3);

    const clearPath = projectWith({
      nodes: [makeNode('node_a', 0, 0), makeNode('node_b', 600, 0), makeNode('node_c', 280, 400)],
      edges,
    });
    expectNoIssue(lintLayout(clearPath), 'EDGE_THROUGH_NODE');

    const swimlaneOnPath = projectWith({
      nodes: [
        makeNode('node_a', 0, 0),
        makeNode('node_b', 600, 0),
        makeNode('lane_1', 260, -40, { type: 'core.card.swimlane', width: 520, height: 320 }),
      ],
      edges,
    });
    expectNoIssue(lintLayout(swimlaneOnPath), 'EDGE_THROUGH_NODE');
  });

  it('检测连线标签互相遮挡', () => {
    const nodes = [
      makeNode('node_a', 0, 0),
      makeNode('node_b', 600, 300),
      makeNode('node_c', 0, 300),
      makeNode('node_d', 600, 0),
    ];
    const edges = [
      makeEdge('edge_1', 'node_a', 'node_b', { label: '成功' }),
      makeEdge('edge_2', 'node_c', 'node_d', { label: '失败' }),
    ];
    const report = lintLayout(projectWith({ nodes, edges }));
    const issues = issuesOf(report, 'EDGE_LABEL_OVERLAP');
    expect(issues).toHaveLength(1);
    expect(issues[0].itemIds.sort()).toEqual(['edge_1', 'edge_2']);
    expect(issues[0].confidence).toBe('medium');

    const unlabeled = projectWith({
      nodes,
      edges: [
        makeEdge('edge_1', 'node_a', 'node_b'),
        makeEdge('edge_2', 'node_c', 'node_d'),
      ],
    });
    expectNoIssue(lintLayout(unlabeled), 'EDGE_LABEL_OVERLAP');
  });

  it('检测未折叠分组中超出边界的成员，并建议扩展分组框', () => {
    const nodes = [makeNode('node_in', 20, 20), makeNode('node_out', 600, 20)];
    const group = makeGroup('group_a', 0, 0, 400, 300, ['node_in', 'node_out']);
    const issues = issuesOf(lintLayout(projectWith({ nodes, groups: [group] })), 'GROUP_MEMBER_OUTSIDE');
    expect(issues).toHaveLength(1);
    expect(issues[0].itemIds).toEqual(['group_a', 'node_out']);
    expect(issues[0].confidence).toBe('high');
    expect(issues[0].suggestedOperations).toEqual([
      { op: 'updateGroup', id: 'group_a', patch: { x: -12, y: -12, width: 804, height: 324 } },
    ]);

    const collapsed = makeGroup('group_a', 0, 0, 400, 300, ['node_in', 'node_out'], [], { collapsed: true });
    expectNoIssue(lintLayout(projectWith({ nodes, groups: [collapsed] })), 'GROUP_MEMBER_OUTSIDE');
  });

  it('检测同侧端口过密，并给出扩边或重排偏移的修复建议', () => {
    const crowded = makeNode('node_ports', 0, 0, {
      type: 'core.multiport',
      width: 200,
      height: 60,
      data: {
        title: 'P',
        customProps: {},
        inputs: makePorts('in', 5),
        outputs: [{ id: 'out-1', label: 'out1' }],
      },
    });
    const issues = issuesOf(lintLayout(projectWith({ nodes: [crowded] })), 'PORT_CROWDING');
    expect(issues).toHaveLength(1);
    expect(issues[0].metrics?.portCount).toBe(5);
    expect(issues[0].metrics?.minGapPx).toBeCloseTo(10, 1);
    expect(issues[0].suggestedOperations).toEqual([
      { op: 'updateNode', id: 'node_ports', patch: { height: 96 } },
    ]);

    const offsetCrowded = makeNode('node_offset', 0, 0, {
      type: 'core.process',
      width: 180,
      height: 110,
      data: {
        title: 'O',
        customProps: {},
        inputs: [
          { id: 'in-a', position: 'left', offset: 48 },
          { id: 'in-b', position: 'left', offset: 52 },
        ],
        outputs: [{ id: 'out-1' }],
      },
    });
    const offsetIssues = issuesOf(lintLayout(projectWith({ nodes: [offsetCrowded] })), 'PORT_CROWDING');
    expect(offsetIssues).toHaveLength(1);
    expect(offsetIssues[0].suggestedOperations).toEqual([
      { op: 'setNodePortPosition', nodeId: 'node_offset', kind: 'input', portId: 'in-a', position: 'left', offset: 33.33 },
      { op: 'setNodePortPosition', nodeId: 'node_offset', kind: 'input', portId: 'in-b', position: 'left', offset: 66.67 },
    ]);

    const defaultPorts = makeNode('node_default', 0, 0, { type: 'core.multiport', width: 200, height: 140 });
    expectNoIssue(lintLayout(projectWith({ nodes: [defaultPorts] })), 'PORT_CROWDING');
  });

  it('旋转节点按真实侧边间距判定端口拥挤，不因世界坐标投影误报', () => {
    const rotated = makeNode('node_rotated', 0, 0, {
      type: 'core.multiport',
      width: 200,
      height: 80,
      rotation: 45,
      data: { title: 'R', customProps: {}, inputs: makePorts('in', 3), outputs: [] },
    });
    // 侧边真实间距 = 80 / 4 = 20px，高于 16px 阈值；直接投影到世界 Y 只剩约 14.1px
    expectNoIssue(lintLayout(projectWith({ nodes: [rotated] })), 'PORT_CROWDING');
  });
  it('孤立节点只对流程类节点告警，说明性图形默认豁免', () => {
    const nodes = [
      makeNode('node_a', 0, 0),
      makeNode('node_b', 260, 0),
      makeNode('node_lonely', 0, 200),
      shapeNode('shape_text', 0, 400, { type: 'core.shape.text' }),
      makeNode('lane_1', 600, 400, { type: 'core.card.swimlane' }),
    ];
    const report = lintLayout(projectWith({ nodes, edges: [makeEdge('edge_ab', 'node_a', 'node_b')] }));
    const issues = issuesOf(report, 'ISOLATED_NODE');
    expect(issues.map((issue) => issue.itemIds[0])).toEqual(['node_lonely']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].confidence).toBe('high');

    expectNoIssue(
      lintLayout(projectWith({ nodes }), { ignoreIsolated: true }),
      'ISOLATED_NODE',
    );
    const exemptOverridden = lintLayout(projectWith({ nodes }), { isolatedNodeExemptTypes: ['core.shape.text'] });
    expect(issuesOf(exemptOverridden, 'ISOLATED_NODE').map((issue) => issue.itemIds[0]).sort())
      .toEqual(['node_a', 'node_b', 'node_lonely']);
  });
  it('报告结构稳定、输入不可变，且支持诊断码过滤与截断', () => {
    const nodes = [makeNode('node_a', 0, 0), makeNode('node_b', 260, 0)];
    const edges = [makeEdge('edge_ab', 'node_a', 'node_b')];
    const project = projectWith({ nodes, edges });
    const snapshot = JSON.parse(JSON.stringify(project));

    const report = lintLayout(project);
    expect(project).toEqual(snapshot);
    expect(report.ok).toBe(true);
    expect(report.issueCount).toBe(0);
    expect(report.countsByCode).toEqual({
      NODE_OVERLAP: 0,
      TEXT_OVERFLOW: 0,
      EDGE_THROUGH_NODE: 0,
      EDGE_LABEL_OVERLAP: 0,
      GROUP_MEMBER_OUTSIDE: 0,
      PORT_CROWDING: 0,
      ISOLATED_NODE: 0,
    });

    const messy = projectWith({
      nodes: [makeNode('node_a', 0, 0), makeNode('node_b', 140, 0), makeNode('node_lonely', 0, 400)],
    });
    const messySnapshot = JSON.parse(JSON.stringify(messy));
    const filtered = lintLayout(messy, { codes: ['ISOLATED_NODE'] });
    expect(filtered.issues.length).toBeGreaterThan(0);
    expect(filtered.issues.every((issue) => issue.code === 'ISOLATED_NODE')).toBe(true);
    expect(filtered.countsByCode.NODE_OVERLAP).toBe(0);
    expect(messy).toEqual(messySnapshot);

    const limited = lintLayout(messy, { maxIssues: 1 });
    expect(limited.issueCount).toBe(1);
    expect(limited.issues).toHaveLength(1);
    expect(limited.ok).toBe(false);

    const empty = lintLayout(makeProject({ graph: { nodes: [], edges: [] } }));
    expect(empty).toMatchObject({ ok: true, issueCount: 0, warningCount: 0, errorCount: 0 });
  });

  it('只通过 AABB 粗筛 + 采样做大图体检，144 节点全绿且足够快', () => {
    const nodes: CoreNode[] = [];
    const edges: CoreEdge[] = [];
    const columns = 12;
    const rows = 12;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const index = row * columns + column;
        nodes.push(makeNode(`n_${index}`, column * 260, row * 160));
        if (column > 0) {
          edges.push(makeEdge(`e_${index}`, `n_${index - 1}`, `n_${index}`));
        }
      }
    }
    const project = projectWith({ nodes, edges });
    const startedAt = performance.now();
    const report = lintLayout(project);
    const duration = performance.now() - startedAt;

    expect(report.issues).toEqual([]);
    expect(duration).toBeLessThan(1500);
  });

  describe('suggestedOperations 闭环', () => {
    beforeEach(() => {
      cancelPendingDraftSave();
      useFlowStore.getState().newProject();
    });

    afterEach(() => {
      cancelPendingDraftSave();
    });

    it('把修复建议喂回 applyOperations 后 4 类可修复告警全部消除', () => {
      const nodes: CoreNode[] = [
        makeNode('node_a', 0, 0),
        makeNode('node_b', 140, 0),
        shapeNode('node_text', 0, 900, {
          width: 200,
          height: 44,
          data: { title: '这是一段很长的中文标题需要换行才能完整显示', customProps: {}, inputs: [], outputs: [] },
        }),
        makeNode('node_ports', 400, 900, {
          type: 'core.multiport',
          width: 200,
          height: 60,
          data: { title: 'P', customProps: {}, inputs: makePorts('in', 5), outputs: [{ id: 'out-1' }] },
        }),
        makeNode('node_grouped', 600, 520),
      ];
      const edges = [makeEdge('edge_ab', 'node_a', 'node_b')];
      const groups = [makeGroup('group_a', 0, 500, 400, 200, ['node_grouped'])];
      const project = projectWith({ nodes, edges, groups });

      expect(useFlowStore.getState().importProject(project).ok).toBe(true);
      const api = createAgentApi();
      const before = lintLayout(api.exportFlowJson().project);
      const repairableCodes: LayoutLintCode[] = [
        'NODE_OVERLAP',
        'TEXT_OVERFLOW',
        'GROUP_MEMBER_OUTSIDE',
        'PORT_CROWDING',
      ];
      for (const code of repairableCodes) {
        expect(issuesOf(before, code).length).toBeGreaterThan(0);
      }

      const operations = before.issues
        .filter((issue) => repairableCodes.includes(issue.code))
        .flatMap((issue) => issue.suggestedOperations ?? []);
      expect(operations.length).toBeGreaterThanOrEqual(4);

      const applied = api.applyOperations(operations);
      expect(applied.ok).toBe(true);

      const after = lintLayout(api.exportFlowJson().project);
      for (const code of repairableCodes) expectNoIssue(after, code);
      expect(after.errorCount).toBe(0);
    });
  });

  it('NODE_OVERLAP 在无法安全位移时不强加建议', () => {
    const nodes = [makeNode('node_a', 0, 0), makeNode('node_b', 100, 0)];
    const group = makeGroup('group_a', 0, 0, 300, 200, ['node_b']);
    const issues = issuesOf(lintLayout(projectWith({ nodes, groups: [group] })), 'NODE_OVERLAP');
    expect(issues).toHaveLength(1);
    expect(issues[0].suggestedOperations).toBeUndefined();
  });
});
