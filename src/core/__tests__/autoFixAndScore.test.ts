import { describe, expect, it } from 'vitest';
import { createAgentApi } from '../agent/agentApi';
import {
  DEFAULT_AUTO_FIX_ITERATIONS,
  MAX_AUTO_FIX_ITERATIONS,
  planAutoFixLayout,
} from '../agent/autoFixLayout';
import { gradeForScore, scoreLayoutQuality } from '../agent/layoutScore';
import { createFlowStore } from '../store';
import type { GroupFrameAnnotation } from '../types/annotations';
import type { CoreEdge, CoreNode } from '../types/graph';
import type { FlowProjectFile } from '../types/project';
import { makeEdge, makeGroup, makeNode, makeProject } from './helpers';

function buildProject(
  nodes: CoreNode[],
  edges: CoreEdge[] = [],
  groups: GroupFrameAnnotation[] = [],
  overrides: Partial<FlowProjectFile> = {},
): FlowProjectFile {
  const base = makeProject();
  return {
    ...base,
    metadata: { ...base.metadata, name: 'layout-score-fixture' },
    graph: { nodes, edges },
    annotations: { stickyNotes: [], groups, itemNotes: {} },
    extensionData: {},
    ...overrides,
  };
}

function twoNodeProject(): FlowProjectFile {
  return buildProject([makeNode('a', 0, 0), makeNode('b', 400, 0)], [makeEdge('e1', 'a', 'b')]);
}

describe('layoutScore 评分口径', () => {
  it('等级区间固定在 A/B/C/D/F 五档', () => {
    expect(gradeForScore(100)).toBe('A');
    expect(gradeForScore(90)).toBe('A');
    expect(gradeForScore(89.9)).toBe('B');
    expect(gradeForScore(80)).toBe('B');
    expect(gradeForScore(79.9)).toBe('C');
    expect(gradeForScore(70)).toBe('C');
    expect(gradeForScore(69.9)).toBe('D');
    expect(gradeForScore(60)).toBe('D');
    expect(gradeForScore(59.9)).toBe('F');
    expect(gradeForScore(0)).toBe('F');
    expect(gradeForScore(-20)).toBe('F');
  });

  it('干净布局得 A，混乱布局被钳制在 [0, 100]', () => {
    const clean = twoNodeProject();
    const cleanScore = scoreLayoutQuality(clean);
    expect(cleanScore.score).toBeGreaterThanOrEqual(90);
    expect(cleanScore.grade).toBe('A');
    expect(cleanScore.rulesVersion).toBe('1.0.0');
    expect(cleanScore.penalties).toHaveLength(9);
    expect(cleanScore.metrics.nodeCount).toBe(2);
    expect(cleanScore.metrics.edgeCount).toBe(1);

    const messy = buildProject(Array.from({ length: 12 }, (_, index) => makeNode(`n${index}`, 0, 0)));
    const messyScore = scoreLayoutQuality(messy);
    expect(messyScore.metrics.overlaps).toBeGreaterThan(0);
    expect(messyScore.score).toBeGreaterThanOrEqual(0);
    expect(messyScore.score).toBeLessThanOrEqual(100);
    expect(messyScore.score).toBeLessThan(60);
    expect(messyScore.grade).toBe('F');
    const overlapsPenalty = messyScore.penalties.find((penalty) => penalty.metric === 'overlaps');
    expect(overlapsPenalty?.points).toBe(overlapsPenalty?.cap);
  });

  it('自定义权重必须是非负有限数，非法值直接报错', () => {
    const project = twoNodeProject();
    expect(() => scoreLayoutQuality(project, { weights: { overlaps: -1 } })).toThrowError(/非负有限/);
    expect(() => scoreLayoutQuality(project, { weights: { crossings: Number.NaN } })).toThrowError();
    expect(() => scoreLayoutQuality(project, { weights: { textOverflow: Number.POSITIVE_INFINITY } })).toThrowError();
    expect(() => scoreLayoutQuality(project, { maxPenaltyPerMetric: -5 })).toThrowError();
    const stricter = scoreLayoutQuality(project, { weights: { overlaps: 20 } });
    expect(stricter.weights.overlaps).toBe(20);
    expect(stricter.profile).toBe('default');
  });

  it('确定性且不修改输入项目', () => {
    const project = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 120, 40)],
      [makeEdge('e1', 'a', 'b')],
    );
    const snapshot = JSON.stringify(project);
    const first = scoreLayoutQuality(project);
    const second = scoreLayoutQuality(project);
    expect(second).toEqual(first);
    expect(JSON.stringify(project)).toBe(snapshot);
  });

  it('profile 权重按表生效，交叉项加权后分数更低', () => {
    const crossed = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 400, 0), makeNode('c', 0, 300), makeNode('d', 400, 300)],
      [
        makeEdge('e1', 'a', 'd', { pathStyle: 'straight' }),
        makeEdge('e2', 'b', 'c', { pathStyle: 'straight' }),
      ],
    );
    const byDefault = scoreLayoutQuality(crossed, { profile: 'default' });
    const byArchitecture = scoreLayoutQuality(crossed, { profile: 'architecture' });
    expect(byDefault.metrics.crossings).toBe(1);
    expect(byArchitecture.weights.crossings).toBeGreaterThan(byDefault.weights.crossings);
    expect(byArchitecture.score).toBeLessThan(byDefault.score);
    const crossingPenalty = byDefault.penalties.find((penalty) => penalty.metric === 'crossings');
    expect(crossingPenalty?.points).toBeGreaterThan(0);
  });

  it('共享端点与重合线段不计入交叉', () => {
    const parallel = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 400, 0)],
      [
        makeEdge('e1', 'a', 'b', { pathStyle: 'straight' }),
        makeEdge('e2', 'a', 'b', { pathStyle: 'straight' }),
      ],
    );
    expect(scoreLayoutQuality(parallel).metrics.crossings).toBe(0);
    const tri = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 400, 0), makeNode('c', 200, 300)],
      [makeEdge('e1', 'a', 'b'), makeEdge('e2', 'a', 'c'), makeEdge('e3', 'b', 'c')],
    );
    expect(scoreLayoutQuality(tri).metrics.crossings).toBe(0);
  });
});

describe('layoutScore 交叉与对齐防误报', () => {
  it('对齐误差只惩罚「几乎对齐」的相连节点对，旋转与分组布局豁免', () => {
    const exact = buildProject([makeNode('a', 0, 0), makeNode('b', 400, 0)], [makeEdge('e1', 'a', 'b')]);
    expect(scoreLayoutQuality(exact).metrics.alignmentIssues).toBe(0);

    const nearMiss = buildProject([makeNode('a', 0, 0), makeNode('b', 400, 3)], [makeEdge('e1', 'a', 'b')]);
    expect(scoreLayoutQuality(nearMiss).metrics.alignmentIssues).toBe(1);

    const rotated = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 400, 3, { rotation: 15 })],
      [makeEdge('e1', 'a', 'b')],
    );
    expect(scoreLayoutQuality(rotated).metrics.alignmentIssues).toBe(0);

    const grouped = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 400, 3)],
      [makeEdge('e1', 'a', 'b')],
      [makeGroup('g', -40, -40, 700, 300, ['a'])],
    );
    expect(scoreLayoutQuality(grouped).metrics.alignmentIssues).toBe(0);
  });

  it('重叠面积只统计轴对齐对，穿透深度来自 linter', () => {
    const overlapped = buildProject([makeNode('a', 0, 0), makeNode('b', 100, 60)]);
    const score = scoreLayoutQuality(overlapped);
    expect(score.metrics.overlaps).toBe(1);
    expect(score.metrics.overlapAreaPx).toBeGreaterThan(0);
    expect(score.metrics.overlapDepthPx).toBeGreaterThan(0);
  });
});

describe('planAutoFixLayout 自动修复', () => {
  it('分离重叠节点，回放结果与 afterScore 完全一致', () => {
    const store = createFlowStore({ isolated: true });
    const project = buildProject([makeNode('a', 0, 0), makeNode('b', 120, 40)], [makeEdge('e1', 'a', 'b')]);
    expect(store.getState().importProject(project).ok).toBe(true);
    const baseline = store.getState().exportProject();

    const plan = planAutoFixLayout(baseline, { maxIterations: 6 });
    expect(plan.beforeLint.countsByCode.NODE_OVERLAP).toBeGreaterThan(0);
    expect(plan.changed).toBe(true);
    expect(plan.operations.length).toBeGreaterThan(0);
    expect(plan.afterLint.errorCount).toBeLessThanOrEqual(plan.beforeLint.errorCount);
    expect(plan.afterScore.score).toBeGreaterThanOrEqual(plan.beforeScore.score);
    expect(plan.afterLint.countsByCode.NODE_OVERLAP).toBe(0);

    const api = createAgentApi({ store, isolated: true });
    const applied = api.applyOperations(plan.operations);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(scoreLayoutQuality(applied.project)).toEqual(plan.afterScore);
    expect(scoreLayoutQuality(plan.fixedProject)).toEqual(plan.afterScore);
  });

  it('锁定的节点不被移动，未锁定的对侧仍可修复', () => {
    const project = buildProject([makeNode('a', 0, 0), makeNode('b', 120, 40)], [makeEdge('e1', 'a', 'b')]);
    const plan = planAutoFixLayout(project, { lockedNodeIds: ['b'] });
    expect(plan.changed).toBe(true);
    for (const operation of plan.operations) {
      if (operation.op === 'updateNode') expect(operation.id).toBe('a');
      if (operation.op === 'setNodePortPosition') expect(operation.nodeId).toBe('a');
    }
    expect(plan.lockedNodeIds).toContain('b');
  });

  it('全部锁定时给出 all_locked 与可读原因', () => {
    const project = buildProject([makeNode('a', 0, 0), makeNode('b', 120, 40)], [makeEdge('e1', 'a', 'b')]);
    const plan = planAutoFixLayout(project, { lockedNodeIds: ['a', 'b'] });
    expect(plan.changed).toBe(false);
    expect(plan.operations).toEqual([]);
    expect(plan.stopReason).toBe('all_locked');
    expect(plan.skippedReasons.some((reason) => reason.reason.includes('锁定'))).toBe(true);
    expect(plan.fixedProject.graph.nodes.map((node) => node.position)).toEqual(
      project.graph.nodes.map((node) => node.position),
    );
  });

  it('锁定分组同时保护分组框与其显式成员', () => {
    const project = buildProject(
      [makeNode('a', 100, 100), makeNode('b', 220, 130)],
      [],
      [makeGroup('g', 0, 0, 420, 320, ['a'])],
    );
    const plan = planAutoFixLayout(project, { lockedGroupIds: ['g'] });
    expect(plan.changed).toBe(true);
    const groupOps = plan.operations.filter((operation) => operation.op === 'updateGroup');
    expect(groupOps).toHaveLength(0);
    for (const operation of plan.operations) {
      if (operation.op === 'updateNode') expect(operation.id).toBe('b');
    }
    expect(plan.lockedNodeIds).toContain('a');
  });

  it('修复后再次规划不再有改动', () => {
    const project = buildProject([makeNode('a', 0, 0), makeNode('b', 120, 40)], [makeEdge('e1', 'a', 'b')]);
    const plan = planAutoFixLayout(project);
    expect(plan.changed).toBe(true);
    const second = planAutoFixLayout(plan.fixedProject);
    expect(second.changed).toBe(false);
    expect(second.operations).toEqual([]);
    expect(second.stopReason).toBe('clean');
    expect(second.beforeScore.score).toBe(plan.afterScore.score);
    expect(second.converged).toBe(true);
  });
});

describe('planAutoFixLayout 分组与不可修项', () => {
  it('分组扩框取原边界与成员新边界的并集，不缩小原框', () => {
    const project = buildProject(
      [makeNode('a', 400, 400)],
      [],
      [makeGroup('g', 0, 0, 200, 150, ['a'])],
    );
    const plan = planAutoFixLayout(project);
    expect(plan.beforeLint.countsByCode.GROUP_MEMBER_OUTSIDE).toBeGreaterThan(0);
    const groupOperation = plan.operations.find((operation) => operation.op === 'updateGroup');
    expect(groupOperation).toBeDefined();
    const group = plan.fixedProject.annotations.groups.find((candidate) => candidate.id === 'g');
    expect(group).toBeDefined();
    if (!group) return;
    expect(group.x).toBeLessThanOrEqual(0);
    expect(group.y).toBeLessThanOrEqual(0);
    expect(group.x + group.width).toBeGreaterThanOrEqual(580);
    expect(group.y + group.height).toBeGreaterThanOrEqual(510);
    expect(group.memberNodeIds).toEqual(['a']);
    expect(plan.afterLint.countsByCode.GROUP_MEMBER_OUTSIDE).toBe(0);
  });

  it('标签互相遮挡与孤立节点记录为 skippedReasons', () => {
    const labelled = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 500, 0)],
      [
        makeEdge('e1', 'a', 'b', { label: '标签甲甲乙乙' }),
        makeEdge('e2', 'a', 'b', { label: '标签丙丙丁丁' }),
      ],
    );
    const labelPlan = planAutoFixLayout(labelled);
    expect(labelPlan.beforeLint.countsByCode.EDGE_LABEL_OVERLAP).toBeGreaterThan(0);
    expect(labelPlan.skippedReasons.some((reason) => reason.code === 'EDGE_LABEL_OVERLAP')).toBe(true);
    expect(labelPlan.changed).toBe(false);

    const withIsolated = buildProject(
      [makeNode('a', 0, 0), makeNode('b', 500, 0), makeNode('lonely', 0, 400)],
      [makeEdge('e1', 'a', 'b')],
    );
    const isolatedPlan = planAutoFixLayout(withIsolated);
    expect(isolatedPlan.beforeLint.countsByCode.ISOLATED_NODE).toBeGreaterThan(0);
    expect(isolatedPlan.skippedReasons.some((reason) => reason.code === 'ISOLATED_NODE')).toBe(true);
  });

  it('maxIterations 限制接受步数，输出确定可复现', () => {
    const nodes = ['a', 'b', 'c'].map((id, index) => makeNode(id, index * 90, 0));
    const project = buildProject(nodes, [makeEdge('e1', 'a', 'b'), makeEdge('e2', 'b', 'c')]);
    const single = planAutoFixLayout(project, { maxIterations: 1 });
    expect(single.iterations).toBeLessThanOrEqual(1);
    const forced = planAutoFixLayout(project, { maxIterations: 0 });
    expect(forced.changed).toBe(false);
    expect(forced.iterations).toBe(0);
    expect(() => planAutoFixLayout(project, { maxIterations: -1 })).toThrowError(/maxIterations/);

    const first = planAutoFixLayout(project);
    const second = planAutoFixLayout(project);
    expect(second).toEqual(first);
    expect(first.iterations).toBeLessThanOrEqual(10);
  });

  it('不改动输入项目，且 operations 全部是合法 AgentOperation', () => {
    const project = buildProject([makeNode('a', 0, 0), makeNode('b', 120, 40)], [makeEdge('e1', 'a', 'b')]);
    const snapshot = JSON.stringify(project);
    const plan = planAutoFixLayout(project);
    expect(JSON.stringify(project)).toBe(snapshot);
    const allowed = new Set(['updateNode', 'updateGroup', 'setNodePortPosition', 'updateNodeData']);
    for (const operation of plan.operations) {
      expect(allowed.has(operation.op)).toBe(true);
    }
    expect(plan.afterScore.score).toBeGreaterThanOrEqual(plan.beforeScore.score);
    expect(plan.afterScore.grade).toBe(gradeForScore(plan.afterScore.score));
  });
});

describe('planAutoFixLayout 文本溢出修复', () => {
  it('长标题触发 TEXT_OVERFLOW 时优先扩尺寸而不是移动节点', () => {
    const longTitle = '数据清洗与特征工程流水线前置校验节点说明文字超长标题';
    const project = buildProject(
      [
        makeNode('a', 0, 0, {
          data: {
            title: longTitle,
            customProps: {},
            inputs: [{ id: 'in' }],
            outputs: [{ id: 'out' }],
          },
        }),
        makeNode('b', 500, 0),
      ],
      [makeEdge('e1', 'a', 'b')],
    );
    const plan = planAutoFixLayout(project);
    expect(plan.beforeLint.countsByCode.TEXT_OVERFLOW).toBeGreaterThan(0);
    const resize = plan.operations.find(
      (operation) => operation.op === 'updateNode'
        && operation.id === 'a'
        && (operation.patch.height !== undefined || operation.patch.width !== undefined),
    );
    expect(resize).toBeDefined();
    const node = plan.fixedProject.graph.nodes.find((candidate) => candidate.id === 'a');
    expect(node?.height).toBeGreaterThan(110);
    expect(plan.afterLint.countsByCode.TEXT_OVERFLOW).toBeLessThan(plan.beforeLint.countsByCode.TEXT_OVERFLOW);
    expect(plan.afterScore.score).toBeGreaterThan(plan.beforeScore.score);
  });
});

describe('planAutoFixLayout 位移上限与范围开关（V2.5 精修）', () => {
  function erOverlapProject(): FlowProjectFile {
    return buildProject(
      [
        makeNode('er_users', 0, 0, {
          width: 220,
          height: 260,
          data: { title: 'er_users', customProps: {}, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
        }),
        makeNode('er_orders', 0, 0, {
          width: 220,
          height: 260,
          data: { title: 'er_orders', customProps: {}, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
        }),
      ],
      [makeEdge('e1', 'er_users', 'er_orders')],
    );
  }

  it('大尺寸 ER 表同坐标重叠：双方分摊位移后在默认上限内修复', () => {
    const plan = planAutoFixLayout(erOverlapProject());
    expect(plan.beforeLint.countsByCode.NODE_OVERLAP).toBeGreaterThan(0);
    expect(plan.changed).toBe(true);
    expect(plan.stopReason).not.toBe('all_locked');
    expect(plan.afterLint.countsByCode.NODE_OVERLAP).toBe(0);
    expect(plan.afterScore.score).toBeGreaterThan(plan.beforeScore.score);
    const movers = plan.operations.filter((operation) => operation.op === 'updateNode');
    expect(movers.length).toBeGreaterThanOrEqual(2);
    const positions = plan.fixedProject.graph.nodes.map((node) => node.position);
    expect(new Set(positions.map((position) => `${position.x},${position.y}`)).size).toBe(2);
  });

  it('位移上限造成的跳过不误报 all_locked，并记录 MAX_DISPLACEMENT_EXCEEDED', () => {
    const plan = planAutoFixLayout(erOverlapProject(), { maxDisplacementPx: 40 });
    expect(plan.changed).toBe(false);
    expect(plan.stopReason).toBe('no_improvement');
    expect(plan.stopReason).not.toBe('all_locked');
    expect(plan.skippedReasons.some((reason) => reason.code === 'MAX_DISPLACEMENT_EXCEEDED')).toBe(true);
    expect(plan.skippedReasons.some((reason) => reason.code === 'LOCKED')).toBe(false);
  });

  it('迭代口径统一为默认 6、上限 20', () => {
    expect(DEFAULT_AUTO_FIX_ITERATIONS).toBe(6);
    expect(MAX_AUTO_FIX_ITERATIONS).toBe(20);
    const project = erOverlapProject();
    const plan = planAutoFixLayout(project);
    expect(plan.iterations).toBeLessThanOrEqual(6);
    const clamped = planAutoFixLayout(project, { maxIterations: 999 });
    expect(clamped.iterations).toBeLessThanOrEqual(20);
  });

  it('allowResize=false 跳过扩尺寸修复并给出 SCOPE_LIMIT', () => {
    const longTitle = '数据清洗与特征工程流水线前置校验节点说明文字超长标题';
    const project = buildProject(
      [
        makeNode('a', 0, 0, {
          data: { title: longTitle, customProps: {}, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
        }),
        makeNode('b', 500, 0),
      ],
      [makeEdge('e1', 'a', 'b')],
    );
    const allowed = planAutoFixLayout(project);
    expect(allowed.operations.some((operation) => operation.op === 'updateNode'
      && (operation.patch.height !== undefined || operation.patch.width !== undefined))).toBe(true);

    const restricted = planAutoFixLayout(project, { allowResize: false });
    expect(restricted.operations.some((operation) => operation.op === 'updateNode'
      && (operation.patch.height !== undefined || operation.patch.width !== undefined))).toBe(false);
    expect(restricted.skippedReasons.some((reason) => reason.code === 'SCOPE_LIMIT'
      && reason.reason.includes('allowResize'))).toBe(true);
  });

  it('allowGroupExpansion=false 跳过分组扩框并给出 SCOPE_LIMIT', () => {
    const project = buildProject(
      [makeNode('a', 400, 400)],
      [],
      [makeGroup('g', 0, 0, 200, 150, ['a'])],
    );
    const restricted = planAutoFixLayout(project, { allowGroupExpansion: false });
    expect(restricted.operations.some((operation) => operation.op === 'updateGroup')).toBe(false);
    expect(restricted.skippedReasons.some((reason) => reason.code === 'SCOPE_LIMIT'
      && reason.reason.includes('allowGroupExpansion'))).toBe(true);
  });
});

describe('allowPortReorientation 作用范围', () => {
  it('关闭端口重排后跳过 setNodePortPosition 并记录 SCOPE_LIMIT', () => {
    const dense = makeNode('a', 0, 0, {
      // 80px 高 + 现值 25/50/75 的端口偏移即可消除拥挤，无需扩尺寸。
      height: 80,
      data: {
        title: 'a',
        customProps: {},
        inputs: [
          { id: 'in0', position: 'left', offset: 40 },
          { id: 'in1', position: 'left', offset: 45 },
          { id: 'in2', position: 'left', offset: 50 },
        ],
        outputs: [{ id: 'out' }],
      },
    });
    const project = buildProject([dense, makeNode('b', 500, 0)], [makeEdge('e1', 'a', 'b')]);
    const allowed = planAutoFixLayout(project, { allowResize: false });
    expect(allowed.operations.some((operation) => operation.op === 'setNodePortPosition')).toBe(true);

    const restricted = planAutoFixLayout(project, { allowResize: false, allowPortReorientation: false });
    expect(restricted.operations.some((operation) => operation.op === 'setNodePortPosition')).toBe(false);
    expect(restricted.skippedReasons.some((reason) => reason.code === 'SCOPE_LIMIT'
      && reason.reason.includes('allowPortReorientation'))).toBe(true);
  });
});
