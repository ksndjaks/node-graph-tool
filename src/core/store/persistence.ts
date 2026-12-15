import type { FlowProjectFile } from '../types/project';
import type { DraftStorage, ImportResult } from '../types/store';
import { cloneValue } from '../utils/id';

export const FLOW_SCHEMA_VERSION = '1.0.0' as const;
export const AUTOSAVE_STORAGE_KEY = 'node-graph-tool:autosave:v1';
export const DEFAULT_DRAFT_SAVE_DELAY = 500;

export type ValidationResult =
  | { ok: true; value: FlowProjectFile }
  | { ok: false; error: string };

export class FlowProjectValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`无效的 .flow.json 文件:\n${issues.map((issue) => `- ${issue}`).join('\n')}`);
    this.name = 'FlowProjectValidationError';
    this.issues = issues;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function validateStringArray(value: unknown, path: string, issues: string[]): void {
  if (!Array.isArray(value) || value.some((entry) => !isNonEmptyString(entry))) {
    issues.push(`${path} 必须是非空字符串数组`);
  }
}

function validateStyleRecord(value: unknown, path: string, issues: string[]): void {
  if (value === undefined) return;
  if (!isPlainRecord(value)) {
    issues.push(`${path} 必须是普通对象`);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string' && !isFiniteNumber(entry)) {
      issues.push(`${path}.${key} 必须是字符串或有限数值`);
    }
  }
}

function validateUniqueIds(items: Array<{ id: string }>, path: string, issues: string[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) issues.push(`${path} 中存在重复 id: ${item.id}`);
    seen.add(item.id);
  }
}

const VALID_PORT_SIDES = new Set(['left', 'right', 'top', 'bottom']);
const VALID_EDGE_PATH_STYLES = new Set(['bezier', 'straight', 'step', 'smoothstep']);
const VALID_EDGE_ARROW_STYLES = new Set(['end', 'none', 'start', 'both']);
const VALID_SWIMLANE_ORIENTATIONS = new Set(['horizontal', 'vertical']);
const VALID_IMAGE_FITS = new Set(['contain', 'cover']);
const VALID_CODE_LANGUAGES = new Set(['python', 'typescript', 'sql', 'json', 'bash', 'text']);
const VALID_CALLOUT_TAILS = new Set(['bottom-left', 'bottom-right', 'top-left', 'top-right', 'left', 'right']);
const VALID_CUSTOM_SHAPES = new Set(['card', 'pill', 'rect', 'diamond', 'hexagon']);

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_HTTP_URL_RE = /^https?:\/\/.+$/i;

export function isSafeImageSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (trimmed.length === 0) return true;
  return SAFE_HTTP_URL_RE.test(trimmed) || SAFE_IMAGE_DATA_URL_RE.test(trimmed);
}

function validateNodeCustomProps(
  nodeType: string,
  customProps: Record<string, unknown>,
  path: string,
  issues: string[],
): void {
  if (nodeType === 'core.card.image') {
    if (customProps.src !== undefined && !isSafeImageSrc(customProps.src)) {
      issues.push(`${path}.src 必须为空、http(s):// 或安全的 data:image/*;base64,... 地址`);
    }
    if (customProps.alt !== undefined && typeof customProps.alt !== 'string') {
      issues.push(`${path}.alt 必须是字符串`);
    }
    if (customProps.fit !== undefined && (typeof customProps.fit !== 'string' || !VALID_IMAGE_FITS.has(customProps.fit))) {
      issues.push(`${path}.fit 必须是 contain 或 cover`);
    }
    if (customProps.showCaption !== undefined && typeof customProps.showCaption !== 'boolean') {
      issues.push(`${path}.showCaption 必须是布尔值`);
    }
    return;
  }

  if (nodeType === 'core.card.table') {
    if (customProps.rows !== undefined) {
      if (!Array.isArray(customProps.rows)) {
        issues.push(`${path}.rows 必须是数组`);
      } else {
        customProps.rows.forEach((row, idx) => {
          if (!isRecord(row)) {
            issues.push(`${path}.rows[${idx}] 必须是对象`);
            return;
          }
          if (!isNonEmptyString(row.id)) issues.push(`${path}.rows[${idx}].id 必须是非空字符串`);
          if (typeof row.name !== 'string') issues.push(`${path}.rows[${idx}].name 必须是字符串`);
          if (typeof row.type !== 'string') issues.push(`${path}.rows[${idx}].type 必须是字符串`);
          if (row.pk !== undefined && typeof row.pk !== 'boolean') {
            issues.push(`${path}.rows[${idx}].pk 必须是布尔值`);
          }
        });
      }
    }
    return;
  }

  if (nodeType === 'core.card.swimlane') {
    if (
      customProps.orientation !== undefined
      && (typeof customProps.orientation !== 'string' || !VALID_SWIMLANE_ORIENTATIONS.has(customProps.orientation))
    ) {
      issues.push(`${path}.orientation 必须是 horizontal 或 vertical`);
    }
    if (customProps.lanes !== undefined) {
      if (!Array.isArray(customProps.lanes)) {
        issues.push(`${path}.lanes 必须是数组`);
      } else {
        customProps.lanes.forEach((lane, idx) => {
          if (!isRecord(lane)) {
            issues.push(`${path}.lanes[${idx}] 必须是对象`);
            return;
          }
          if (!isNonEmptyString(lane.id)) issues.push(`${path}.lanes[${idx}].id 必须是非空字符串`);
          if (typeof lane.title !== 'string') issues.push(`${path}.lanes[${idx}].title 必须是字符串`);
          if (lane.color !== undefined && typeof lane.color !== 'string') {
            issues.push(`${path}.lanes[${idx}].color 必须是字符串`);
          }
        });
      }
    }
    return;
  }

  if (nodeType === 'core.card.code') {
    if (
      customProps.language !== undefined
      && (typeof customProps.language !== 'string' || !VALID_CODE_LANGUAGES.has(customProps.language))
    ) {
      issues.push(`${path}.language 必须是受支持的代码语言`);
    }
    if (customProps.code !== undefined && typeof customProps.code !== 'string') {
      issues.push(`${path}.code 必须是字符串`);
    }
    if (customProps.showLineNumbers !== undefined && typeof customProps.showLineNumbers !== 'boolean') {
      issues.push(`${path}.showLineNumbers 必须是布尔值`);
    }
    return;
  }

  if (nodeType === 'core.shape.callout') {
    if (
      customProps.tailDirection !== undefined
      && (typeof customProps.tailDirection !== 'string' || !VALID_CALLOUT_TAILS.has(customProps.tailDirection))
    ) {
      issues.push(`${path}.tailDirection 必须是有效指向方向`);
    }
    return;
  }

  if (nodeType === 'core.custom') {
    if (
      customProps.shapeVariant !== undefined
      && (typeof customProps.shapeVariant !== 'string' || !VALID_CUSTOM_SHAPES.has(customProps.shapeVariant))
    ) {
      issues.push(`${path}.shapeVariant 必须是 card / pill / rect / diamond / hexagon 之一`);
    }
    for (const key of ['badge', 'iconName', 'accentColor', 'fillColor', 'strokeColor'] as const) {
      if (customProps[key] !== undefined && typeof customProps[key] !== 'string') {
        issues.push(`${path}.${key} 必须是字符串`);
      }
    }
  }
}

function validatePorts(value: unknown, path: string, issues: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push(`${path} 必须是数组`);
    return;
  }
  const ids = new Set<string>();
  value.forEach((port, index) => {
    if (!isRecord(port) || !isNonEmptyString(port.id)) {
      issues.push(`${path}[${index}] 必须包含非空 id`);
      return;
    }
    if (ids.has(port.id)) issues.push(`${path} 中存在重复端口 id: ${port.id}`);
    ids.add(port.id);
    if (port.label !== undefined && typeof port.label !== 'string') {
      issues.push(`${path}[${index}].label 必须是字符串`);
    }
    if (port.dataType !== undefined && typeof port.dataType !== 'string') {
      issues.push(`${path}[${index}].dataType 必须是字符串`);
    }
    if (port.required !== undefined && typeof port.required !== 'boolean') {
      issues.push(`${path}[${index}].required 必须是布尔值`);
    }
    if (port.position !== undefined && (typeof port.position !== 'string' || !VALID_PORT_SIDES.has(port.position))) {
      issues.push(`${path}[${index}].position 必须是 left / right / top / bottom 之一`);
    }
    if (port.offset !== undefined && (!isFiniteNumber(port.offset) || port.offset < 0 || port.offset > 100)) {
      issues.push(`${path}[${index}].offset 必须是 0 到 100 之间的有限数值`);
    }
  });
}

export function validateFlowProject(value: unknown): ValidationResult {
  const issues: string[] = [];
  if (!isRecord(value)) return { ok: false, error: '文件根节点必须是对象' };

  if (value.schemaVersion !== FLOW_SCHEMA_VERSION) {
    issues.push(`schemaVersion 必须为 "${FLOW_SCHEMA_VERSION}"`);
  }

  const metadata = value.metadata;
  if (!isRecord(metadata)) {
    issues.push('metadata 必须是对象');
  } else {
    if (!isNonEmptyString(metadata.id)) issues.push('metadata.id 必须是非空字符串');
    if (!isNonEmptyString(metadata.name)) issues.push('metadata.name 必须是非空字符串');
    if (metadata.description !== undefined && typeof metadata.description !== 'string') {
      issues.push('metadata.description 必须是字符串');
    }
    if (!isIsoDate(metadata.createdAt)) issues.push('metadata.createdAt 必须是有效日期字符串');
    if (!isIsoDate(metadata.updatedAt)) issues.push('metadata.updatedAt 必须是有效日期字符串');
    validateStringArray(metadata.enabledExtensions, 'metadata.enabledExtensions', issues);
  }

  const viewport = value.viewport;
  if (!isRecord(viewport)) {
    issues.push('viewport 必须是对象');
  } else {
    if (!isFiniteNumber(viewport.x)) issues.push('viewport.x 必须是有限数值');
    if (!isFiniteNumber(viewport.y)) issues.push('viewport.y 必须是有限数值');
    if (!isFiniteNumber(viewport.zoom) || viewport.zoom <= 0) {
      issues.push('viewport.zoom 必须是大于 0 的有限数值');
    }
  }

  const graph = value.graph;
  let nodeIds = new Set<string>();
  let stickyIds = new Set<string>();
  let groupIds = new Set<string>();
  if (!isRecord(graph)) {
    issues.push('graph 必须是对象');
  } else {
    if (!Array.isArray(graph.nodes)) {
      issues.push('graph.nodes 必须是数组');
    } else {
      const nodes = graph.nodes;
      nodes.forEach((node, index) => {
        const path = `graph.nodes[${index}]`;
        if (!isRecord(node)) {
          issues.push(`${path} 必须是对象`);
          return;
        }
        if (!isNonEmptyString(node.id)) issues.push(`${path}.id 必须是非空字符串`);
        if (!isNonEmptyString(node.type)) issues.push(`${path}.type 必须是非空字符串`);
        if (!isRecord(node.position) || !isFiniteNumber(node.position.x) || !isFiniteNumber(node.position.y)) {
          issues.push(`${path}.position 必须包含有限数值 x/y`);
        }
        if (!isRecord(node.data)) {
          issues.push(`${path}.data 必须是对象`);
        } else {
          if (typeof node.data.title !== 'string') issues.push(`${path}.data.title 必须是字符串`);
          if (node.data.description !== undefined && typeof node.data.description !== 'string') {
            issues.push(`${path}.data.description 必须是字符串`);
          }
          if (!isRecord(node.data.customProps)) {
            issues.push(`${path}.data.customProps 必须是对象`);
          } else if (typeof node.type === 'string') {
            validateNodeCustomProps(node.type, node.data.customProps, `${path}.data.customProps`, issues);
          }
          validatePorts(node.data.inputs, `${path}.data.inputs`, issues);
          validatePorts(node.data.outputs, `${path}.data.outputs`, issues);
        }
        if (node.width !== undefined && (!isFiniteNumber(node.width) || node.width <= 0)) {
          issues.push(`${path}.width 必须是大于 0 的有限数值`);
        }
        if (node.height !== undefined && (!isFiniteNumber(node.height) || node.height <= 0)) {
          issues.push(`${path}.height 必须是大于 0 的有限数值`);
        }
        if (node.rotation !== undefined && !isFiniteNumber(node.rotation)) {
          issues.push(`${path}.rotation 必须是有限数值`);
        }
        validateStyleRecord(node.style, `${path}.style`, issues);
      });
      const idValues = nodes
        .filter((node): node is Record<string, unknown> & { id: string } => isRecord(node) && typeof node.id === 'string')
        .map((node) => ({ id: node.id }));
      validateUniqueIds(idValues, 'graph.nodes', issues);
      nodeIds = new Set(idValues.map((node) => node.id));
    }

    if (!Array.isArray(graph.edges)) {
      issues.push('graph.edges 必须是数组');
    } else {
      graph.edges.forEach((edge, index) => {
        const path = `graph.edges[${index}]`;
        if (!isRecord(edge)) {
          issues.push(`${path} 必须是对象`);
          return;
        }
        if (!isNonEmptyString(edge.id)) issues.push(`${path}.id 必须是非空字符串`);
        if (!isNonEmptyString(edge.source)) issues.push(`${path}.source 必须是非空字符串`);
        if (!isNonEmptyString(edge.target)) issues.push(`${path}.target 必须是非空字符串`);
        if (!nodeIds.has(String(edge.source)) || !nodeIds.has(String(edge.target))) {
          issues.push(`${path} 引用了不存在的节点`);
        }
        if (edge.label !== undefined && typeof edge.label !== 'string') {
          issues.push(`${path}.label 必须是字符串`);
        }
        if (edge.type !== undefined && typeof edge.type !== 'string') {
          issues.push(`${path}.type 必须是字符串`);
        }
        if (edge.pathStyle !== undefined && (typeof edge.pathStyle !== 'string' || !VALID_EDGE_PATH_STYLES.has(edge.pathStyle))) {
          issues.push(`${path}.pathStyle 必须是 bezier / straight / step / smoothstep 之一`);
        }
        if (edge.arrowStyle !== undefined && (typeof edge.arrowStyle !== 'string' || !VALID_EDGE_ARROW_STYLES.has(edge.arrowStyle))) {
          issues.push(`${path}.arrowStyle 必须是 end / none / start / both 之一`);
        }
        if (edge.dashed !== undefined && typeof edge.dashed !== 'boolean') {
          issues.push(`${path}.dashed 必须是布尔值`);
        }
        if (edge.strokeColor !== undefined && typeof edge.strokeColor !== 'string') {
          issues.push(`${path}.strokeColor 必须是字符串`);
        }
        if (edge.strokeWidth !== undefined && (!isFiniteNumber(edge.strokeWidth) || edge.strokeWidth <= 0)) {
          issues.push(`${path}.strokeWidth 必须是大于 0 的有限数值`);
        }
        if (edge.animated !== undefined && typeof edge.animated !== 'boolean') {
          issues.push(`${path}.animated 必须是布尔值`);
        }
        if (edge.data !== undefined && !isPlainRecord(edge.data)) {
          issues.push(`${path}.data 必须是普通对象`);
        }
        validateStyleRecord(edge.style, `${path}.style`, issues);
        if (edge.sourceHandle != null && typeof edge.sourceHandle !== 'string') {
          issues.push(`${path}.sourceHandle 必须是字符串或 null`);
        }
        if (edge.targetHandle != null && typeof edge.targetHandle !== 'string') {
          issues.push(`${path}.targetHandle 必须是字符串或 null`);
        }
      });
      const idValues = graph.edges
        .filter((edge): edge is Record<string, unknown> & { id: string } => isRecord(edge) && typeof edge.id === 'string')
        .map((edge) => ({ id: edge.id }));
      validateUniqueIds(idValues, 'graph.edges', issues);
    }
  }

  const annotations = value.annotations;
  if (!isRecord(annotations)) {
    issues.push('annotations 必须是对象');
  } else {
    if (!Array.isArray(annotations.stickyNotes)) {
      issues.push('annotations.stickyNotes 必须是数组');
    } else {
      annotations.stickyNotes.forEach((sticky, index) => {
        const path = `annotations.stickyNotes[${index}]`;
        if (!isRecord(sticky)) {
          issues.push(`${path} 必须是对象`);
          return;
        }
        if (!isNonEmptyString(sticky.id)) issues.push(`${path}.id 必须是非空字符串`);
        if (!isFiniteNumber(sticky.x) || !isFiniteNumber(sticky.y)) {
          issues.push(`${path} 必须包含有限数值 x/y`);
        }
        if (!isFiniteNumber(sticky.width) || !isFiniteNumber(sticky.height) || sticky.width <= 0 || sticky.height <= 0) {
          issues.push(`${path}.width/height 必须是大于 0 的有限数值`);
        }
        if (typeof sticky.content !== 'string') issues.push(`${path}.content 必须是字符串`);
        if (typeof sticky.color !== 'string') issues.push(`${path}.color 必须是字符串`);
        if (sticky.author !== undefined && typeof sticky.author !== 'string') {
          issues.push(`${path}.author 必须是字符串`);
        }
        if (sticky.rotation !== undefined && !isFiniteNumber(sticky.rotation)) {
          issues.push(`${path}.rotation 必须是有限数值`);
        }
        if (!isIsoDate(sticky.createdAt)) issues.push(`${path}.createdAt 必须是有效日期字符串`);
        if (!isIsoDate(sticky.updatedAt)) issues.push(`${path}.updatedAt 必须是有效日期字符串`);
      });
      const stickyIdValues = annotations.stickyNotes
        .filter((sticky): sticky is Record<string, unknown> & { id: string } => isRecord(sticky) && typeof sticky.id === 'string')
        .map((sticky) => ({ id: sticky.id }));
      validateUniqueIds(stickyIdValues, 'annotations.stickyNotes', issues);
      stickyIds = new Set(stickyIdValues.map((sticky) => sticky.id));
    }

    if (!Array.isArray(annotations.groups)) {
      issues.push('annotations.groups 必须是数组');
    } else {
      annotations.groups.forEach((group, index) => {
        const path = `annotations.groups[${index}]`;
        if (!isRecord(group)) {
          issues.push(`${path} 必须是对象`);
          return;
        }
        if (!isNonEmptyString(group.id)) issues.push(`${path}.id 必须是非空字符串`);
        if (typeof group.title !== 'string') issues.push(`${path}.title 必须是字符串`);
        if (group.description !== undefined && typeof group.description !== 'string') {
          issues.push(`${path}.description 必须是字符串`);
        }
        if (!isFiniteNumber(group.x) || !isFiniteNumber(group.y)) {
          issues.push(`${path} 必须包含有限数值 x/y`);
        }
        if (!isFiniteNumber(group.width) || !isFiniteNumber(group.height) || group.width <= 0 || group.height <= 0) {
          issues.push(`${path}.width/height 必须是大于 0 的有限数值`);
        }
        if (typeof group.color !== 'string') issues.push(`${path}.color 必须是字符串`);
        if (typeof group.collapsed !== 'boolean') issues.push(`${path}.collapsed 必须是布尔值`);
        validateStringArray(group.memberNodeIds, `${path}.memberNodeIds`, issues);
        validateStringArray(group.memberStickyIds, `${path}.memberStickyIds`, issues);
        if (Array.isArray(group.memberNodeIds)) {
          for (const memberId of group.memberNodeIds) {
            if (typeof memberId === 'string' && !nodeIds.has(memberId)) {
              issues.push(`${path}.memberNodeIds 引用了不存在的节点: ${memberId}`);
            }
          }
        }
        if (Array.isArray(group.memberStickyIds)) {
          for (const memberId of group.memberStickyIds) {
            if (typeof memberId === 'string' && !stickyIds.has(memberId)) {
              issues.push(`${path}.memberStickyIds 引用了不存在的便利贴: ${memberId}`);
            }
          }
        }
        if (!isIsoDate(group.createdAt)) issues.push(`${path}.createdAt 必须是有效日期字符串`);
        if (!isIsoDate(group.updatedAt)) issues.push(`${path}.updatedAt 必须是有效日期字符串`);
      });
      const groupIdValues = annotations.groups
        .filter((group): group is Record<string, unknown> & { id: string } => isRecord(group) && typeof group.id === 'string')
        .map((group) => ({ id: group.id }));
      validateUniqueIds(groupIdValues, 'annotations.groups', issues);
      groupIds = new Set(groupIdValues.map((group) => group.id));
    }

    if (!isRecord(annotations.itemNotes)) {
      issues.push('annotations.itemNotes 必须是对象');
    } else {
      for (const [id, note] of Object.entries(annotations.itemNotes)) {
        const path = `annotations.itemNotes.${id}`;
        if (!isRecord(note)) {
          issues.push(`${path} 必须是对象`);
          continue;
        }
        if (typeof note.content !== 'string') issues.push(`${path}.content 必须是字符串`);
        if (note.author !== undefined && typeof note.author !== 'string') {
          issues.push(`${path}.author 必须是字符串`);
        }
        if (!isIsoDate(note.updatedAt)) issues.push(`${path}.updatedAt 必须是有效日期字符串`);
        if (note.exportAsCodeComment !== undefined && typeof note.exportAsCodeComment !== 'boolean') {
          issues.push(`${path}.exportAsCodeComment 必须是布尔值`);
        }
      }
    }
  }

  const renderableIdKinds = new Map<string, string[]>();
  for (const [kind, ids] of [
    ['node', nodeIds],
    ['sticky', stickyIds],
    ['group', groupIds],
  ] as const) {
    for (const id of ids) {
      const kinds = renderableIdKinds.get(id) ?? [];
      kinds.push(kind);
      renderableIdKinds.set(id, kinds);
    }
  }
  for (const [id, kinds] of renderableIdKinds) {
    if (kinds.length > 1) issues.push(`跨类型 id 冲突: ${id} (${kinds.join(', ')})`);
  }

  if (!isRecord(value.extensionData)) issues.push('extensionData 必须是对象');

  if (value.codeWorkspace !== undefined) {
    const workspace = value.codeWorkspace;
    if (!isRecord(workspace)) {
      issues.push('codeWorkspace 必须是对象');
    } else {
      if (workspace.syncMode !== 'auto' && workspace.syncMode !== 'manual') {
        issues.push('codeWorkspace.syncMode 必须为 auto 或 manual');
      }
      if (workspace.manualCode !== null && typeof workspace.manualCode !== 'string') {
        issues.push('codeWorkspace.manualCode 必须是字符串或 null');
      }
      if (typeof workspace.lastGeneratedCode !== 'string') {
        issues.push('codeWorkspace.lastGeneratedCode 必须是字符串');
      }
    }
  }

  if (issues.length > 0) return { ok: false, error: issues.join('\n') };
  return { ok: true, value: cloneValue(value) as unknown as FlowProjectFile };
}

export function serializeFlowProject(project: FlowProjectFile): string {
  const result = validateFlowProject(project);
  if (!result.ok) throw new FlowProjectValidationError([result.error]);
  return JSON.stringify(result.value, null, 2);
}

export function deserializeFlowProject(json: string): FlowProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new FlowProjectValidationError([
      `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
  const result = validateFlowProject(parsed);
  if (!result.ok) throw new FlowProjectValidationError([result.error]);
  return result.value;
}

export function getDefaultDraftStorage(): DraftStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function saveDraftNow(
  project: FlowProjectFile,
  storage: DraftStorage | undefined = getDefaultDraftStorage(),
): boolean {
  if (!storage) return false;
  try {
    const validated = validateFlowProject(project);
    if (!validated.ok) return false;
    storage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(validated.value));
    return true;
  } catch {
    return false;
  }
}

export function loadDraft(
  storage: DraftStorage | undefined = getDefaultDraftStorage(),
): FlowProjectFile | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;
    return deserializeFlowProject(raw);
  } catch {
    return null;
  }
}

export function clearDraft(
  storage: DraftStorage | undefined = getDefaultDraftStorage(),
): void {
  try {
    storage?.removeItem(AUTOSAVE_STORAGE_KEY);
  } catch {
    // Storage may be unavailable in privacy modes; draft clearing is best-effort.
  }
}

let pendingDraftSave: ReturnType<typeof setTimeout> | null = null;

export function cancelPendingDraftSave(): void {
  if (pendingDraftSave !== null) {
    clearTimeout(pendingDraftSave);
    pendingDraftSave = null;
  }
}

export function scheduleDraftSave(
  project: FlowProjectFile,
  storage: DraftStorage | undefined = getDefaultDraftStorage(),
  delayMs = DEFAULT_DRAFT_SAVE_DELAY,
): void {
  cancelPendingDraftSave();
  pendingDraftSave = setTimeout(() => {
    pendingDraftSave = null;
    saveDraftNow(project, storage);
  }, delayMs);
}

export interface PersistableFlowState {
  metadata: FlowProjectFile['metadata'];
  viewport: FlowProjectFile['viewport'];
  nodes: FlowProjectFile['graph']['nodes'];
  edges: FlowProjectFile['graph']['edges'];
  stickyNotes: FlowProjectFile['annotations']['stickyNotes'];
  groups: FlowProjectFile['annotations']['groups'];
  itemNotes: FlowProjectFile['annotations']['itemNotes'];
  extensionData: FlowProjectFile['extensionData'];
  codeWorkspace?: FlowProjectFile['codeWorkspace'];
}

export interface FlowPersistenceStore {
  getState: () => PersistableFlowState & {
    importProject: (project: FlowProjectFile) => ImportResult;
    exportProject: () => FlowProjectFile;
    newProject: () => void;
  };
  subscribe: (listener: (state: PersistableFlowState, previous: PersistableFlowState) => void) => () => void;
}

export interface DraftPersistenceOptions {
  storage?: DraftStorage;
  delayMs?: number;
  autoRestore?: boolean;
  beforeUnloadTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

function persistedState(state: PersistableFlowState): string {
  return JSON.stringify({
    metadata: state.metadata,
    viewport: state.viewport,
    nodes: state.nodes,
    edges: state.edges,
    stickyNotes: state.stickyNotes,
    groups: state.groups,
    itemNotes: state.itemNotes,
    extensionData: state.extensionData,
    codeWorkspace: state.codeWorkspace,
  });
}

/** Restores an existing draft before subscribing, preventing the empty initial state from overwriting it. */
export function initializeFlowPersistence(
  store: FlowPersistenceStore,
  options: DraftPersistenceOptions = {},
): () => void {
  const storage = options.storage ?? getDefaultDraftStorage();
  if (options.autoRestore !== false) {
    let rawDraft: string | null = null;
    let restored = false;
    try {
      rawDraft = storage?.getItem(AUTOSAVE_STORAGE_KEY) ?? null;
      if (rawDraft) {
        const draft = loadDraft(storage);
        if (draft) restored = store.getState().importProject(draft).ok;
      }
    } catch {
      restored = false;
    }
    if (rawDraft !== null && !restored) {
      cancelPendingDraftSave();
      clearDraft(storage);
      try {
        store.getState().newProject();
      } catch {
        // Keep the store's initial state if a custom store cannot reset itself.
      }
    }
  }

  let latestProject = store.getState().exportProject();
  let previousSignature = persistedState(store.getState());
  let disposed = false;

  const unsubscribe = store.subscribe((state) => {
    const signature = persistedState(state);
    if (signature === previousSignature) return;
    previousSignature = signature;
    latestProject = store.getState().exportProject();
    scheduleDraftSave(latestProject, storage, options.delayMs);
  });

  const flush = (): void => {
    if (!disposed) saveDraftNow(latestProject, storage);
  };
  const beforeUnloadTarget = options.beforeUnloadTarget
    ?? (typeof window !== 'undefined' ? window : undefined);
  beforeUnloadTarget?.addEventListener('beforeunload', flush);

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    beforeUnloadTarget?.removeEventListener('beforeunload', flush);
    cancelPendingDraftSave();
  };
}
