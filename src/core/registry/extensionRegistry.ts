import type { FlowExtension } from '../types/extension';

export class ExtensionRegistry {
  private readonly extensions = new Map<string, FlowExtension>();
  private readonly enabled = new Set<string>();

  register(extension: FlowExtension): FlowExtension {
    this.extensions.set(extension.id, extension);
    return extension;
  }

  unregister(id: string): boolean {
    this.enabled.delete(id);
    return this.extensions.delete(id);
  }

  get(id: string): FlowExtension | undefined {
    return this.extensions.get(id);
  }

  list(): FlowExtension[] {
    return [...this.extensions.values()];
  }

  getEnabled(): FlowExtension[] {
    return this.list().filter((extension) => this.enabled.has(extension.id));
  }

  setEnabled(id: string, value: boolean): void {
    if (!this.extensions.has(id)) return;
    if (value) this.enabled.add(id);
    else this.enabled.delete(id);
  }

  isEnabled(id: string): boolean {
    return this.enabled.has(id);
  }
}

export const extensionRegistry = new ExtensionRegistry();
