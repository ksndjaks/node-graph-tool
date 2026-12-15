import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { validateFlowProject } from '../../../core/store/persistence';
import type { CoreEdge, CoreNode } from '../../../core/types/graph';
import { generatePyTorchCode } from '../codegen';
import { evaluateDeepLearningGraph, getDeepLearningNodeEval, getDeepLearningSummary } from '../engine';
import { DEEP_LEARNING_PRESETS } from '../presets';
import { buildTensor3DScene, computeFitCameraPose } from '../views/tensor3dLayout';

function makeNode(
  id: string,
  type: string,
  position: { x: number; y: number },
  customProps: Record<string, unknown> = {},
): CoreNode {
  return {
    id,
    type,
    position,
    data: {
      title: type,
      customProps,
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  targetHandle = 'in',
  sourceHandle = 'out',
): CoreEdge {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
  };
}

describe('Deep Learning Presets', () => {
  it('provides 3 valid built-in presets with annotations, zero-error inference, runnable codegen, and JSON roundtrip', () => {
    expect(DEEP_LEARNING_PRESETS).toHaveLength(3);
    expect(DEEP_LEARNING_PRESETS.map((preset) => preset.id)).toEqual([
      'preset-cnn-classifier',
      'preset-resnet-block',
      'preset-transformer-encoder',
    ]);

    for (const preset of DEEP_LEARNING_PRESETS) {
      const project = preset.create();
      expect(project.metadata.enabledExtensions).toContain('deep-learning');
      expect(project.annotations.stickyNotes.length).toBeGreaterThanOrEqual(1);
      expect(project.annotations.groups.length).toBeGreaterThanOrEqual(1);
      expect(
        Object.values(project.annotations.itemNotes).some(
          (note) => note.exportAsCodeComment === true && note.content.trim().length > 0,
        ),
      ).toBe(true);

      // 1. Project schema validation
      const validation = validateFlowProject(project);
      expect(validation.ok).toBe(true);

      // 2. Static DAG evaluation (0 errors, 0 pending, acyclic)
      const evaluation = evaluateDeepLearningGraph({
        nodes: project.graph.nodes,
        edges: project.graph.edges,
        extensionData: project.extensionData,
      });
      const summary = getDeepLearningSummary(evaluation);
      expect(summary).toBeDefined();
      expect(summary?.hasCycle).toBe(false);
      expect(summary?.errorNodes).toBe(0);
      expect(summary?.pendingNodes).toBe(0);
      expect(summary?.validNodes).toBe(project.graph.nodes.length);
      expect(evaluation.errors ?? []).toEqual([]);

      // 3. PyTorch codegen with exported # [Note] comments
      const codegen = generatePyTorchCode({
        nodes: project.graph.nodes,
        edges: project.graph.edges,
        itemNotes: project.annotations.itemNotes,
        evaluation,
      });
      expect(codegen.ok).toBe(true);
      expect(codegen.errors).toEqual([]);
      expect(codegen.code).toContain('nn.Module');
      expect(codegen.code).toContain('# [Note] ');
      expect(codegen.code).toContain('if __name__ == "__main__":');

      // 4. .flow.json serialization roundtrip
      const roundtripped = JSON.parse(JSON.stringify(project));
      const roundtripValidation = validateFlowProject(roundtripped);
      expect(roundtripValidation.ok).toBe(true);
      if (roundtripValidation.ok) {
        expect(roundtripValidation.value.graph.nodes).toEqual(project.graph.nodes);
        expect(roundtripValidation.value.graph.edges).toEqual(project.graph.edges);
        expect(roundtripValidation.value.annotations).toEqual(project.annotations);
      }
    }
  });

  it('produces exact expected output tensor shapes for CNN, ResNet, and Transformer presets', () => {
    const [cnnPreset, resnetPreset, transformerPreset] = DEEP_LEARNING_PRESETS;

    const cnnProject = cnnPreset.create();
    const cnnEval = evaluateDeepLearningGraph({
      nodes: cnnProject.graph.nodes,
      edges: cnnProject.graph.edges,
      extensionData: {},
    });
    expect(getDeepLearningNodeEval(cnnEval, 'cnn_fc')?.outputShape).toEqual([1, 10]);

    const resnetProject = resnetPreset.create();
    const resnetEval = evaluateDeepLearningGraph({
      nodes: resnetProject.graph.nodes,
      edges: resnetProject.graph.edges,
      extensionData: {},
    });
    expect(getDeepLearningNodeEval(resnetEval, 'res_fc')?.outputShape).toEqual([1, 10]);

    const trProject = transformerPreset.create();
    const trEval = evaluateDeepLearningGraph({
      nodes: trProject.graph.nodes,
      edges: trProject.graph.edges,
      extensionData: {},
    });
    expect(getDeepLearningNodeEval(trEval, 'tr_ln2')?.outputShape).toEqual([2, 32, 128]);
  });
});

describe('3D Tensor Viewport Layout (buildTensor3DScene)', () => {
  it('returns an empty scene for empty graphs or core-only graphs', () => {
    const emptyExpected = {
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
    expect(buildTensor3DScene([], [])).toEqual(emptyExpected);

    const coreOnly: CoreNode[] = [
      makeNode('core_1', 'core.input', { x: 0, y: 0 }),
      makeNode('core_2', 'core.process', { x: 200, y: 0 }),
    ];
    expect(buildTensor3DScene(coreOnly, [makeEdge('ce1', 'core_1', 'core_2')])).toEqual(emptyExpected);
  });

  it('orders layers monotonically along X axis and elevates skip arcs for ResNet and Transformer presets', () => {
    const resnetProject = DEEP_LEARNING_PRESETS[1].create();
    const resnetEval = evaluateDeepLearningGraph({
      nodes: resnetProject.graph.nodes,
      edges: resnetProject.graph.edges,
      extensionData: {},
    });
    const scene = buildTensor3DScene(resnetProject.graph.nodes, resnetProject.graph.edges, resnetEval);

    expect(scene.blocks).toHaveLength(resnetProject.graph.nodes.length);
    expect(scene.connections).toHaveLength(resnetProject.graph.edges.length);
    expect(scene.spanX).toBeGreaterThan(0);

    const blockMap = new Map(scene.blocks.map((block) => [block.nodeId, block]));
    for (const conn of scene.connections) {
      const source = blockMap.get(conn.sourceId)!;
      const target = blockMap.get(conn.targetId)!;
      expect(source.topoLevel).toBeLessThan(target.topoLevel);
      expect(source.position[0]).toBeLessThan(target.position[0]);
    }

    const skipConn = scene.connections.find((conn) => conn.edgeId === 'res_e_skip');
    expect(skipConn?.isSkipArc).toBe(true);
    expect(skipConn?.controlPoint).toBeDefined();
    expect(skipConn!.controlPoint![1]).toBeGreaterThan(
      Math.max(skipConn!.from[1], skipConn!.to[1]),
    );

    const normalConn = scene.connections.find((conn) => conn.edgeId === 'res_e1');
    expect(normalConn?.isSkipArc).toBe(false);
    expect(normalConn?.controlPoint).toBeUndefined();
  });

  it('applies nonlinear sqrt/log2 scaling to keep front/deep feature blocks visually balanced', () => {
    const nodes: CoreNode[] = [
      makeNode('in_img', 'dl.input', { x: 0, y: 0 }, {
        mode: 'image',
        batch_size: 1,
        channels: 3,
        height: 224,
        width: 224,
      }),
      makeNode('deep_conv', 'dl.conv2d', { x: 300, y: 0 }, {
        in_channels: 3,
        out_channels: 512,
        kernel_size: 32,
        stride: 32,
        padding: 0,
      }),
    ];
    const edges: CoreEdge[] = [makeEdge('e1', 'in_img', 'deep_conv', 'in')];
    const scene = buildTensor3DScene(nodes, edges);

    const front = scene.blocks.find((block) => block.nodeId === 'in_img')!;
    const deep = scene.blocks.find((block) => block.nodeId === 'deep_conv')!;

    // Raw spatial ratio is 224/7 = 32x, raw channel ratio is 512/3 = 170.7x;
    // nonlinear sqrt/log2 keeps 3D visual ratios compact and readable.
    expect(front.size[1] / deep.size[1]).toBeLessThan(6);
    expect(deep.size[0] / front.size[0]).toBeLessThan(6);
    expect(front.color).not.toBe(deep.color);
  });

  it('offsets parallel branches symmetrically along Z axis and marks Concat in_b as skip arc', () => {
    const nodes: CoreNode[] = [
      makeNode('in_a', 'dl.input', { x: 0, y: 0 }, {
        mode: 'image',
        batch_size: 1,
        channels: 16,
        height: 16,
        width: 16,
      }),
      makeNode('in_b', 'dl.input', { x: 0, y: 200 }, {
        mode: 'image',
        batch_size: 1,
        channels: 32,
        height: 16,
        width: 16,
      }),
      makeNode('cat', 'dl.concat', { x: 300, y: 100 }, { dim: 1 }),
    ];
    const edges: CoreEdge[] = [
      makeEdge('ea', 'in_a', 'cat', 'in_a'),
      makeEdge('eb', 'in_b', 'cat', 'in_b'),
    ];
    const scene = buildTensor3DScene(nodes, edges);

    const blockA = scene.blocks.find((b) => b.nodeId === 'in_a')!;
    const blockB = scene.blocks.find((b) => b.nodeId === 'in_b')!;
    expect(blockA.topoLevel).toBe(0);
    expect(blockB.topoLevel).toBe(0);
    expect(blockA.position[2]).toBeLessThan(0);
    expect(blockB.position[2]).toBeGreaterThan(0);
    expect(blockA.position[2]).toBeCloseTo(-blockB.position[2], 5);

    const connB = scene.connections.find((c) => c.edgeId === 'eb')!;
    expect(connB.isSkipArc).toBe(true);
    expect(connB.controlPoint).toBeDefined();
  });

  it('handles sequence tensors, errors, and cycles without throwing', () => {
    const trProject = DEEP_LEARNING_PRESETS[2].create();
    const trScene = buildTensor3DScene(trProject.graph.nodes, trProject.graph.edges);
    const mhaBlock = trScene.blocks.find((b) => b.nodeId === 'tr_mha')!;
    expect(mhaBlock.shape).toEqual([2, 32, 128]);
    expect(mhaBlock.size.every((extent) => extent > 0.4 && extent < 4.0)).toBe(true);

    // Cyclic + mismatched graph degrades gracefully
    const cyclicNodes: CoreNode[] = [
      makeNode('c1', 'dl.relu', { x: 0, y: 0 }),
      makeNode('c2', 'dl.relu', { x: 200, y: 0 }),
    ];
    const cyclicEdges: CoreEdge[] = [
      makeEdge('ce1', 'c1', 'c2'),
      makeEdge('ce2', 'c2', 'c1'),
    ];
    const cyclicScene = buildTensor3DScene(cyclicNodes, cyclicEdges);
    expect(cyclicScene.blocks).toHaveLength(2);
    expect(cyclicScene.blocks.every((block) => block.status === 'error')).toBe(true);
  });

  it('frames all 8 bounds corners of 11-layer ResNet inside [-0.95, 0.95] at narrow and wide aspects', () => {
    const resnetProject = DEEP_LEARNING_PRESETS[1].create();
    const scene = buildTensor3DScene(resnetProject.graph.nodes, resnetProject.graph.edges);
    expect(scene.blocks).toHaveLength(11);

    const skipConn = scene.connections.find((conn) => conn.edgeId === 'res_e_skip');
    expect(skipConn?.controlPoint).toBeDefined();
    expect(scene.bounds.max[1]).toBeGreaterThanOrEqual(skipConn!.controlPoint![1] - 0.01);

    const xs = [scene.bounds.min[0], scene.bounds.max[0]];
    const ys = [scene.bounds.min[1], scene.bounds.max[1]];
    const zs = [scene.bounds.min[2], scene.bounds.max[2]];

    for (const aspect of [0.59, 1.6]) {
      const pose = computeFitCameraPose(scene.bounds, aspect, 45);
      const camera = new THREE.PerspectiveCamera(45, aspect, 0.1, pose.far);
      camera.position.set(...pose.position);
      camera.lookAt(...pose.target);
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();

      for (const x of xs) {
        for (const y of ys) {
          for (const z of zs) {
            const projected = new THREE.Vector3(x, y, z).project(camera);
            expect(projected.x).toBeGreaterThanOrEqual(-0.95);
            expect(projected.x).toBeLessThanOrEqual(0.95);
            expect(projected.y).toBeGreaterThanOrEqual(-0.95);
            expect(projected.y).toBeLessThanOrEqual(0.95);
            expect(projected.z).toBeGreaterThanOrEqual(-1);
            expect(projected.z).toBeLessThanOrEqual(1);
          }
        }
      }
    }
  });
});
