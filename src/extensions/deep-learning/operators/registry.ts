import type { NodeTypeDefinition } from '../../../core/types/extension';
import type { CoreNode, FlowPort } from '../../../core/types/graph';
import type {
  DeepLearningOperatorDefinition,
  DeepLearningOperatorInit,
  OperatorInfer,
  OperatorInferenceContext,
  OperatorParamValue,
  TensorShape,
} from '../types';

export class OperatorInferenceError extends Error {
  readonly portId?: string;

  constructor(message: string, portId?: string) {
    super(message);
    this.name = 'OperatorInferenceError';
    this.portId = portId;
  }
}

export class OperatorRegistry {
  private readonly definitions = new Map<string, DeepLearningOperatorDefinition>();

  register(definition: DeepLearningOperatorDefinition): DeepLearningOperatorDefinition {
    this.definitions.set(definition.type, definition);
    return definition;
  }

  get(type: string): DeepLearningOperatorDefinition | undefined {
    return this.definitions.get(type);
  }

  has(type: string): boolean {
    return this.definitions.has(type);
  }

  list(): DeepLearningOperatorDefinition[] {
    return [...this.definitions.values()];
  }
}

export const operatorRegistry = new OperatorRegistry();

function readParams(
  node: CoreNode,
  definition: DeepLearningOperatorInit,
): Record<string, OperatorParamValue> {
  const customProps = node.data.customProps;
  const resolved: Record<string, OperatorParamValue> = { ...definition.defaultParams };

  for (const schema of definition.paramsSchema) {
    const rawValue = customProps?.[schema.key];
    const value = rawValue === undefined ? schema.defaultValue : rawValue;

    if (schema.kind === 'number') {
      const numericValue = typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim().length > 0
          ? Number(value)
          : Number.NaN;
      if (!Number.isFinite(numericValue)) {
        throw new OperatorInferenceError(`${schema.label} 必须是有限数值`);
      }
      if (schema.integer && !Number.isInteger(numericValue)) {
        throw new OperatorInferenceError(`${schema.label} 必须是整数`);
      }
      if (schema.min !== undefined && numericValue < schema.min) {
        throw new OperatorInferenceError(`${schema.label} 不能小于 ${schema.min}`);
      }
      if (schema.max !== undefined && numericValue > schema.max) {
        throw new OperatorInferenceError(`${schema.label} 不能大于 ${schema.max}`);
      }
      resolved[schema.key] = numericValue;
      continue;
    }

    if (schema.kind === 'boolean') {
      if (typeof value === 'boolean') {
        resolved[schema.key] = value;
        continue;
      }
      if (value === 'true' || value === 'false') {
        resolved[schema.key] = value === 'true';
        continue;
      }
      throw new OperatorInferenceError(`${schema.label} 必须是布尔值`);
    }

    if (typeof value !== 'string') {
      throw new OperatorInferenceError(`${schema.label} 必须是字符串`);
    }
    if (schema.options && !schema.options.includes(value)) {
      throw new OperatorInferenceError(`${schema.label} 必须是 ${schema.options.join(' / ')} 之一`);
    }
    resolved[schema.key] = value;
  }

  return resolved;
}

function isInferenceContext(
  value: CoreNode | OperatorInferenceContext,
): value is OperatorInferenceContext {
  return 'node' in value
    && typeof value.node === 'object'
    && value.node !== null
    && 'inputShapes' in value;
}

/** Wraps raw inference with schema-driven parameter parsing and a no-throw boundary. */
export function defineOperator(definition: DeepLearningOperatorInit): DeepLearningOperatorDefinition {
  const infer: OperatorInfer = (nodeOrContext, inputShapes) => {
    const node = isInferenceContext(nodeOrContext) ? nodeOrContext.node : nodeOrContext;
    const shapes = (isInferenceContext(nodeOrContext) ? nodeOrContext.inputShapes : inputShapes) ?? {};
    try {
      const params = readParams(node, definition);
      return definition.infer({ node, inputShapes: shapes, params });
    } catch (error) {
      if (error instanceof OperatorInferenceError) {
        return { ok: false, error: error.message, portId: error.portId };
      }
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return { ...definition, infer };
}

export function formatTensorShape(shape: TensorShape, hasBatchAxis = true): string {
  if (shape.length === 0) return '[]';
  if (shape.length <= 1 || hasBatchAxis === false) {
    return `[${shape.join(', ')}]`;
  }
  const [batch, ...rest] = shape;
  const batchLabel = batch === 1 ? 'B' : `B=${batch}`;
  return `[${[batchLabel, ...rest].join(', ')}]`;
}

function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const absolute = Math.abs(value);
  if (absolute < 1_000) return String(Math.round(value));

  const units = [
    { threshold: 1_000_000_000_000, suffix: 'T' },
    { threshold: 1_000_000_000, suffix: 'G' },
    { threshold: 1_000_000, suffix: 'M' },
    { threshold: 1_000, suffix: 'K' },
  ] as const;

  for (const { threshold, suffix } of units) {
    if (absolute < threshold) continue;
    const scaled = value / threshold;
    const digits = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
    return `${Number(scaled.toFixed(digits))}${suffix}`;
  }
  return String(Math.round(value));
}

export function formatParamCount(value: number): string {
  return formatCompact(value);
}

export function formatFlops(value: number): string {
  return formatCompact(value);
}

function clonePorts(ports: FlowPort[]): FlowPort[] {
  return ports.map((port) => ({ ...port }));
}

const OPERATOR_ICON_MAP: Record<string, string> = {
  'dl.input': 'input',
  'dl.conv2d': 'conv',
  'dl.maxpool2d': 'pool',
  'dl.avgpool2d': 'pool',
  'dl.batchnorm2d': 'norm',
  'dl.layernorm': 'norm',
  'dl.relu': 'activation',
  'dl.gelu': 'activation',
  'dl.add': 'residual',
  'dl.concat': 'residual',
  'dl.flatten': 'flatten',
  'dl.linear': 'linear',
  'dl.multihead_attention': 'attention',
};

export function toCoreNodeTypeDefinition(
  definition: DeepLearningOperatorDefinition,
): NodeTypeDefinition {
  return {
    type: definition.type,
    label: definition.label,
    description: definition.description,
    group: definition.category,
    accentColor: definition.color,
    iconKey: OPERATOR_ICON_MAP[definition.type] ?? 'process',
    defaultSize: { ...definition.defaultSize },
    defaultData: {
      title: definition.label,
      customProps: { ...definition.defaultParams },
    },
    inputs: clonePorts(definition.inputs),
    outputs: clonePorts(definition.outputs),
  };
}
