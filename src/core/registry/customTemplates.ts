import { create } from 'zustand';
import type { CoreNode, CoreNodeData, Point } from '../types/graph';
import { cloneValue, createId, nowIso } from '../utils/id';
import { resolveNodePorts } from './nodeRegistry';

export const CUSTOM_TEMPLATES_STORAGE_KEY = 'node-graph-tool:custom-templates:v1';

export interface CustomNodeTemplate {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  width?: number;
  height?: number;
  rotation?: number;
  data: CoreNodeData;
}

interface CustomTemplateState {
  templates: CustomNodeTemplate[];
  saveTemplateFromNode: (node: CoreNode, name: string) => CustomNodeTemplate;
  removeTemplate: (id: string) => void;
  createNodeFromTemplate: (template: CustomNodeTemplate, position: Point) => CoreNode;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStoredTemplates(): CustomNodeTemplate[] {
  try {
    const raw = globalThis.localStorage?.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomNodeTemplate =>
        isRecord(item)
        && typeof item.id === 'string'
        && item.id.trim().length > 0
        && typeof item.name === 'string'
        && item.name.trim().length > 0
        && isRecord(item.data)
        && typeof item.data.title === 'string'
        && isRecord(item.data.customProps),
    );
  } catch {
    return [];
  }
}

function writeStoredTemplates(templates: CustomNodeTemplate[]): void {
  try {
    globalThis.localStorage?.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Ignore storage quota or restricted environment failures.
  }
}

/** Instantiates a self-contained `core.custom` node from a saved template. */
export function createNodeFromCustomTemplate(
  template: CustomNodeTemplate,
  position: Point,
): CoreNode {
  const data = cloneValue(template.data);
  const node: CoreNode = {
    id: createId('node').replace('node-', 'node_'),
    type: 'core.custom',
    position: { x: position.x, y: position.y },
    data: {
      ...data,
      title: data.title || template.name,
      customProps: { ...data.customProps },
      ...(data.inputs ? { inputs: data.inputs.map((port) => ({ ...port })) } : {}),
      ...(data.outputs ? { outputs: data.outputs.map((port) => ({ ...port })) } : {}),
    },
  };
  if (typeof template.width === 'number' && Number.isFinite(template.width) && template.width > 0) {
    node.width = template.width;
  }
  if (typeof template.height === 'number' && Number.isFinite(template.height) && template.height > 0) {
    node.height = template.height;
  }
  if (typeof template.rotation === 'number' && Number.isFinite(template.rotation)) {
    node.rotation = template.rotation;
  }
  return node;
}

export const useCustomTemplateStore = create<CustomTemplateState>()((set, get) => ({
  templates: readStoredTemplates(),

  saveTemplateFromNode: (node, name) => {
    const trimmedName = name.trim() || node.data.title.trim() || '自定义模板';
    const timestamp = nowIso();
    const resolvedPorts = resolveNodePorts(node);
    const clonedData = cloneValue(node.data);
    const template: CustomNodeTemplate = {
      id: createId('tpl').replace('tpl-', 'tpl_'),
      name: trimmedName,
      ...(typeof clonedData.description === 'string' && clonedData.description.trim().length > 0
        ? { description: clonedData.description }
        : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0
        ? { width: node.width }
        : {}),
      ...(typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0
        ? { height: node.height }
        : {}),
      ...(typeof node.rotation === 'number' && Number.isFinite(node.rotation)
        ? { rotation: node.rotation }
        : {}),
      data: {
        ...clonedData,
        title: trimmedName,
        customProps: cloneValue(clonedData.customProps ?? {}),
        inputs: resolvedPorts.inputs.map((port) => ({ ...port })),
        outputs: resolvedPorts.outputs.map((port) => ({ ...port })),
      },
    };

    const next = [...get().templates, template];
    writeStoredTemplates(next);
    set({ templates: next });
    return cloneValue(template);
  },

  removeTemplate: (id) => {
    const next = get().templates.filter((template) => template.id !== id);
    if (next.length === get().templates.length) return;
    writeStoredTemplates(next);
    set({ templates: next });
  },

  createNodeFromTemplate: (template, position) => createNodeFromCustomTemplate(template, position),
}));
