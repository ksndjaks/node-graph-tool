import type { CodeWorkspace } from '../../../core/types/project';

/** Creates an initial code workspace synchronized automatically with the graph. */
export function createInitialCodeWorkspace(generatedCode: string): CodeWorkspace {
  return {
    syncMode: 'auto',
    manualCode: null,
    lastGeneratedCode: generatedCode,
  };
}

/**
 * Applies newly generated code from the graph.
 * In auto mode, updates lastGeneratedCode with manualCode=null;
 * in manual mode, only refreshes lastGeneratedCode so manualCode is never overwritten.
 */
export function applyGeneratedCode(
  current: CodeWorkspace | undefined,
  generatedCode: string,
): CodeWorkspace {
  if (!current) {
    return createInitialCodeWorkspace(generatedCode);
  }
  if (current.syncMode === 'manual') {
    return {
      syncMode: 'manual',
      manualCode: current.manualCode,
      lastGeneratedCode: generatedCode,
    };
  }
  return {
    syncMode: 'auto',
    manualCode: null,
    lastGeneratedCode: generatedCode,
  };
}

/** Switches the workspace to manual mode and records the user's edited code. */
export function applyManualEdit(
  current: CodeWorkspace | undefined,
  editedCode: string,
  latestGeneratedCode: string,
): CodeWorkspace {
  return {
    syncMode: 'manual',
    manualCode: editedCode,
    lastGeneratedCode: latestGeneratedCode ?? current?.lastGeneratedCode ?? '',
  };
}

/** Discards manual divergence and resets the workspace back to auto sync mode. */
export function resyncFromGraph(latestGeneratedCode: string): CodeWorkspace {
  return createInitialCodeWorkspace(latestGeneratedCode);
}

/** Returns the code currently displayed in the editor. */
export function getActiveCode(
  workspace: CodeWorkspace | undefined,
  fallbackGenerated: string,
): string {
  if (!workspace) return fallbackGenerated;
  if (workspace.syncMode === 'manual') {
    return workspace.manualCode ?? workspace.lastGeneratedCode;
  }
  return workspace.lastGeneratedCode;
}

/** Indicates whether manual code differs from the latest graph-generated baseline. */
export function hasGraphDiverged(workspace: CodeWorkspace | undefined): boolean {
  if (!workspace || workspace.syncMode !== 'manual') return false;
  return workspace.manualCode !== workspace.lastGeneratedCode;
}
