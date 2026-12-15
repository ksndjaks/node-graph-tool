import { createElement } from 'react';
import type { EdgeValidator, FlowExtension } from '../../core/types/extension';
import { generatePyTorchCode } from './codegen';
import { evaluateDeepLearningGraph } from './engine';
import { operatorRegistry, toCoreNodeTypeDefinition } from './operators';
import { DEEP_LEARNING_PRESETS } from './presets';
import {
  CodeWorkbenchPanel,
  ModelSummaryStatus,
  OperatorInspectorPanel,
  OperatorNodeBadge,
  TensorEdgeLabel,
  TensorViewport3D,
} from './views';
import { invokeViewport3DCapture } from './views/viewport3dCapture';

export const DEEP_LEARNING_EXTENSION_ID = 'deep-learning';

const singleInputPortValidator: EdgeValidator = ({ edge, target, edges }) => {
  if (!target) return null;
  const targetDefinition = operatorRegistry.get(target.type);
  if (!targetDefinition) return null;

  const targetInputs = target.data.inputs ?? targetDefinition.inputs;
  if (targetInputs.length === 0) {
    return `算子「${target.data.title}」没有输入端口`;
  }

  const resolvedTargetPort = edge.targetHandle ?? (targetInputs.length === 1 ? targetInputs[0].id : undefined);
  if (!resolvedTargetPort) {
    return `请指定算子「${target.data.title}」的目标输入端口`;
  }

  if (!targetInputs.some((port) => port.id === resolvedTargetPort)) {
    return `算子「${target.data.title}」不存在输入端口 ${resolvedTargetPort}`;
  }

  const hasDuplicateInputEdge = edges.some((existing) => {
    if (existing.id === edge.id || existing.target !== edge.target) return false;
    const existingPort = existing.targetHandle ?? (targetInputs.length === 1 ? targetInputs[0].id : undefined);
    return existingPort === resolvedTargetPort;
  });

  if (hasDuplicateInputEdge) {
    return `输入端口 ${resolvedTargetPort} 仅允许连接一条连线`;
  }

  return null;
};

export const deepLearningExtension: FlowExtension = {
  id: DEEP_LEARNING_EXTENSION_ID,
  name: '深度学习建模',
  version: '0.2.0',
  description: 'CNN / Transformer 算子注册、静态张量 Shape 推导与模型算力汇总',
  nodeTypes: operatorRegistry.list().map(toCoreNodeTypeDefinition),
  edgeValidators: [singleInputPortValidator],
  evaluateGraph: evaluateDeepLearningGraph,
  renderNodeBadge: (context) => createElement(OperatorNodeBadge, context),
  renderEdgeLabel: (context) => createElement(TensorEdgeLabel, context),
  inspectorPanels: [
    {
      id: `${DEEP_LEARNING_EXTENSION_ID}:operator-inspector`,
      title: '算子参数与张量推导',
      order: 1,
      render: (context) => createElement(OperatorInspectorPanel, context),
    },
  ],
  additionalPanels: [
    {
      id: 'tensor-viewport-3d',
      title: '3D 张量视口',
      position: 'right',
      order: 10,
      render: (context) => createElement(TensorViewport3D, context),
    },
    {
      id: 'code-workbench',
      title: 'PyTorch 代码工作台',
      position: 'bottom',
      order: 10,
      render: (context) => createElement(CodeWorkbenchPanel, context),
    },
  ],
  presets: DEEP_LEARNING_PRESETS,
  agentCapabilities: {
    exportCode: ({ nodes, edges, itemNotes, evaluation, codeWorkspace }) => {
      if (codeWorkspace?.syncMode === 'manual' && codeWorkspace.manualCode !== null) {
        return {
          ok: true,
          code: codeWorkspace.manualCode,
          language: 'python',
          syncMode: 'manual',
        };
      }
      const generated = generatePyTorchCode({ nodes, edges, itemNotes, evaluation });
      return {
        ok: generated.ok,
        code: generated.code,
        language: 'python',
        syncMode: codeWorkspace?.syncMode ?? 'auto',
        ...(generated.errors.length > 0 ? { error: generated.errors.join('\n') } : {}),
      };
    },
    capturePreviewPng: () => invokeViewport3DCapture(),
    describeCapabilities: () => ({
      operators: operatorRegistry.list().map((operator) => operator.type),
      codeLanguage: 'python',
      supports3dViewport: true,
    }),
  },
  statusItems: [
    {
      id: `${DEEP_LEARNING_EXTENSION_ID}:model-summary`,
      order: 1,
      label: (context) => createElement(ModelSummaryStatus, context),
    },
  ],
};

export * from './codegen';
export * from './engine';
export * from './operators';
export * from './presets';
export * from './types';
export * from './views';
