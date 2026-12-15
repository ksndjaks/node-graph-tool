import type { CoreNode, CoreNodeData, FlowPort, Point } from '../types/graph';
import type { NodeTypeDefinition } from '../types/extension';
import { BUILT_IN_NODE_TYPES } from './builtInNodes';
import { cloneValue, createId } from '../utils/id';

export interface CreateNodeOptions {
  id?: string;
  data?: Partial<CoreNodeData>;
  width?: number;
  height?: number;
}

export class NodeRegistry {
  private readonly definitions = new Map<string, NodeTypeDefinition>();

  constructor(registerBuiltIns = true) {
    if (registerBuiltIns) {
      for (const definition of BUILT_IN_NODE_TYPES) this.register(definition);
    }
  }

  register(definition: NodeTypeDefinition): NodeTypeDefinition {
    this.definitions.set(definition.type, cloneValue(definition));
    return definition;
  }

  unregister(type: string): boolean {
    return this.definitions.delete(type);
  }

  get(type: string): NodeTypeDefinition | undefined {
    const definition = this.definitions.get(type);
    return definition ? cloneValue(definition) : undefined;
  }

  list(): NodeTypeDefinition[] {
    return [...this.definitions.values()].map(cloneValue);
  }

  listByGroup(): Record<string, NodeTypeDefinition[]> {
    return this.list().reduce<Record<string, NodeTypeDefinition[]>>((groups, definition) => {
      const group = definition.group ?? '其他';
      (groups[group] ??= []).push(definition);
      return groups;
    }, {});
  }

  createNode(type: string, position: Point, options: CreateNodeOptions = {}): CoreNode {
    const definition = this.get(type);
    if (!definition) throw new Error(`未注册的节点类型: ${type}`);

    const defaultCustomProps = definition.defaultData?.customProps ?? {};
    const data: CoreNodeData = {
      ...definition.defaultData,
      ...options.data,
      title: options.data?.title ?? definition.label,
      customProps: {
        ...defaultCustomProps,
        ...options.data?.customProps,
      },
      inputs: cloneValue(options.data?.inputs ?? definition.inputs),
      outputs: cloneValue(options.data?.outputs ?? definition.outputs),
    };

    return {
      id: options.id ?? createId(type),
      type,
      position: { ...position },
      data,
      width: options.width ?? definition.defaultSize?.width,
      height: options.height ?? definition.defaultSize?.height,
    };
  }
}

export const nodeRegistry = new NodeRegistry();

export function resolveNodePorts(node: CoreNode): { inputs: FlowPort[]; outputs: FlowPort[] } {
  const definition = nodeRegistry.get(node.type);
  return {
    inputs: node.data.inputs ?? definition?.inputs ?? [],
    outputs: node.data.outputs ?? definition?.outputs ?? [],
  };
}
