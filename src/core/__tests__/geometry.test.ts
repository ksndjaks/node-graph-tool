import { describe, expect, it } from 'vitest';
import {
  computeEdgePathGeometry,
  findTargetGroupForPoint,
  getPortWorldAnchor,
  getRotatedAABB,
  normalizeRotation,
  resolveNodeRect,
} from '../engine/geometry';
import { makeGroup, makeNode } from './helpers';

describe('core geometry engine', () => {
  it('normalizes arbitrary rotation degrees into [0, 360)', () => {
    expect(normalizeRotation(undefined)).toBe(0);
    expect(normalizeRotation(Number.NaN)).toBe(0);
    expect(normalizeRotation(0)).toBe(0);
    expect(normalizeRotation(-0)).toBe(0);
    expect(normalizeRotation(360)).toBe(0);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(765)).toBe(45);
  });

  it('computes rotated AABB around rectangle center', () => {
    const aabb90 = getRotatedAABB({ x: 10, y: 20, width: 180, height: 100 }, 90);
    expect(aabb90.center).toEqual({ x: 100, y: 70 });
    expect(aabb90.width).toBeCloseTo(100, 6);
    expect(aabb90.height).toBeCloseTo(180, 6);
    expect(aabb90.minX).toBeCloseTo(50, 6);
    expect(aabb90.maxX).toBeCloseTo(150, 6);

    const aabb45 = getRotatedAABB({ x: 0, y: 0, width: 100, height: 100 }, 45);
    expect(aabb45.center).toEqual({ x: 50, y: 50 });
    expect(aabb45.width).toBeCloseTo(100 * Math.SQRT2, 5);
    expect(aabb45.height).toBeCloseTo(100 * Math.SQRT2, 5);
  });

  it('computes world anchors, unit normals, and rfPosition for 4-side and 45deg rotated ports', () => {
    const node = makeNode('n1', 100, 100, {
      width: 200,
      height: 100,
      rotation: 45,
      data: {
        title: 'N1',
        customProps: {},
        inputs: [
          { id: 'in-top', position: 'top', offset: 25 },
          { id: 'in-left', position: 'left' },
        ],
        outputs: [
          { id: 'out-1', position: 'right' },
          { id: 'out-2', position: 'right' },
        ],
      },
    });

    const out1 = getPortWorldAnchor(node, node.data.outputs![0], 'output', node.data.outputs);
    expect(out1.localPercent).toBeCloseTo(100 / 3, 4);
    expect(Math.hypot(out1.normal.x, out1.normal.y)).toBeCloseTo(1, 6);
    expect(out1.normal.x).toBeCloseTo(Math.SQRT1_2, 5);
    expect(out1.normal.y).toBeCloseTo(Math.SQRT1_2, 5);
    expect(out1.rfPosition).toBe('right');

    // Center of 200x100 at (100, 100) is (200, 150).
    // At 90deg clockwise, bottom port local=(0, +50) -> world=(150, 150), normal=(-1, 0), rfPosition='left'.
    const node90 = makeNode('n90', 100, 100, {
      width: 200,
      height: 100,
      rotation: 90,
    });
    const bottomAnchor = getPortWorldAnchor(
      node90,
      { id: 'p_bottom', position: 'bottom' },
      'output',
    );
    expect(bottomAnchor.point.x).toBeCloseTo(150, 5);
    expect(bottomAnchor.point.y).toBeCloseTo(150, 5);
    expect(bottomAnchor.normal.x).toBeCloseTo(-1, 5);
    expect(bottomAnchor.normal.y).toBeCloseTo(0, 5);
    expect(bottomAnchor.rfPosition).toBe('left');
  });

  it('computes 45deg bezier control points along true port normals and supports all 4 edge path styles', () => {
    const srcNode = makeNode('src', 0, 0, { width: 100, height: 100, rotation: 45 });
    const dstNode = makeNode('dst', 300, 0, { width: 100, height: 100, rotation: 45 });

    const srcAnchor = getPortWorldAnchor(srcNode, { id: 'out', position: 'right' }, 'output');
    const dstAnchor = getPortWorldAnchor(dstNode, { id: 'in', position: 'left' }, 'input');

    const bezier = computeEdgePathGeometry(srcAnchor, dstAnchor, 'bezier');
    expect(bezier.svgPath.startsWith('M ')).toBe(true);
    expect(bezier.svgPath).toContain(' C ');
    // Verify c1 extends along 45deg normal (dx === dy > 0)
    const match = bezier.svgPath.match(/M ([^ ]+) ([^ ]+) C ([^ ]+) ([^,]+),/);
    expect(match).not.toBeNull();
    const sx = Number(match![1]);
    const sy = Number(match![2]);
    const c1x = Number(match![3]);
    const c1y = Number(match![4]);
    expect(c1x - sx).toBeGreaterThan(25);
    expect(c1x - sx).toBeCloseTo(c1y - sy, 1);

    const straight = computeEdgePathGeometry(srcAnchor, dstAnchor, 'straight');
    expect(straight.svgPath).toContain(' L ');
    expect(straight.labelPoint.x).toBeCloseTo((srcAnchor.point.x + dstAnchor.point.x) / 2, 4);

    const step = computeEdgePathGeometry(srcAnchor, dstAnchor, 'step');
    expect(step.svgPath.startsWith('M ')).toBe(true);
    expect(step.svgPath).toContain(' L ');

    const smoothstep = computeEdgePathGeometry(srcAnchor, dstAnchor, 'smoothstep');
    expect(smoothstep.svgPath).toContain(' Q ');
  });

  it('finds the topmost uncollapsed group containing a point', () => {
    const gBottom = makeGroup('g_bottom', 0, 0, 400, 400, [], [], { zIndex: -10 });
    const gMiddle = makeGroup('g_middle', 50, 50, 300, 300, [], [], { zIndex: -10 });
    const gTopCollapsed = makeGroup('g_collapsed', 50, 50, 300, 300, [], [], {
      zIndex: 5,
      collapsed: true,
    });
    const gHigherZ = makeGroup('g_high', 80, 80, 120, 120, [], [], { zIndex: 2 });

    expect(findTargetGroupForPoint({ x: 100, y: 100 }, [gBottom, gMiddle, gTopCollapsed])?.id)
      .toBe('g_middle');
    expect(findTargetGroupForPoint({ x: 100, y: 100 }, [gHigherZ, gBottom, gMiddle, gTopCollapsed])?.id)
      .toBe('g_high');
    expect(
      findTargetGroupForPoint(
        { x: 100, y: 100 },
        [gHigherZ, gBottom, gMiddle],
        new Set(['g_high']),
      )?.id,
    ).toBe('g_middle');
    expect(findTargetGroupForPoint({ x: 999, y: 999 }, [gBottom, gMiddle])).toBeNull();
  });

  it('resolves node rect and port anchors with priority: explicit -> measuredSize -> registry defaultSize -> 180x110', () => {
    const explicitNode = makeNode('n_exp', 10, 20, { width: 220, height: 140 });
    expect(resolveNodeRect(explicitNode, { width: 300, height: 200 })).toEqual({
      x: 10,
      y: 20,
      width: 220,
      height: 140,
    });
    const explicitAnchor = getPortWorldAnchor(
      explicitNode,
      { id: 'out', position: 'right' },
      'output',
      undefined,
      { width: 300, height: 200 },
    );
    expect(explicitAnchor.point).toEqual({ x: 230, y: 90 });

    // Omitted width/height uses measuredSize when provided
    const omittedNode = makeNode('n_omit', 10, 20, {
      type: 'core.process',
      width: undefined,
      height: undefined,
    });
    expect(resolveNodeRect(omittedNode, { width: 240, height: 180 })).toEqual({
      x: 10,
      y: 20,
      width: 240,
      height: 180,
    });
    const measuredAnchor = getPortWorldAnchor(
      omittedNode,
      { id: 'out', position: 'right' },
      'output',
      undefined,
      { width: 240, height: 180 },
    );
    expect(measuredAnchor.point).toEqual({ x: 250, y: 110 });

    // Without explicit or measuredSize, falls back to registry defaultSize (core.process -> 180x112)
    expect(resolveNodeRect(omittedNode)).toEqual({
      x: 10,
      y: 20,
      width: 180,
      height: 112,
    });

    // Unknown node type without size falls back to 180x110
    const unknownNode = makeNode('n_unknown', 10, 20, {
      type: 'custom.unknown',
      width: undefined,
      height: undefined,
    });
    expect(resolveNodeRect(unknownNode)).toEqual({
      x: 10,
      y: 20,
      width: 180,
      height: 110,
    });
  });
});
