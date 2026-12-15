import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createAgentApi } from '../src/core/agent/agentApi';
import type { DiagramSpec } from '../src/core/agent/types';
import { runExtensionPipeline } from '../src/core/engine/pipeline';
import { extensionRegistry } from '../src/core/registry';
import { useFlowStore } from '../src/core/store';
import { deserializeFlowProject } from '../src/core/store/persistence';
import type { FlowExtension } from '../src/core/types/extension';
import { generatePyTorchCode } from '../src/extensions/deep-learning/codegen';
import { evaluateDeepLearningGraph } from '../src/extensions/deep-learning/engine';
import { operatorRegistry, toCoreNodeTypeDefinition } from '../src/extensions/deep-learning/operators';
import { DEEP_LEARNING_PRESETS } from '../src/extensions/deep-learning/presets';
import { invokeViewport3DCapture } from '../src/extensions/deep-learning/views/viewport3dCapture';

export const headlessDeepLearningExtension: FlowExtension = {
  id: 'deep-learning',
  name: '深度学习建模',
  version: '0.2.0',
  description: 'CNN / Transformer 算子注册、静态张量 Shape 推导与模型算力汇总',
  nodeTypes: operatorRegistry.list().map(toCoreNodeTypeDefinition),
  evaluateGraph: evaluateDeepLearningGraph,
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
};

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readFile: (filePath: string) => string;
  writeFile: (filePath: string, content: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  readFile: (filePath) => fs.readFileSync(path.resolve(filePath), 'utf8'),
  writeFile: (filePath, content) => {
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
  },
};

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function ensureHeadlessExtensionsRegistered(): void {
  if (!extensionRegistry.get(headlessDeepLearningExtension.id)) {
    useFlowStore.getState().registerExtension(headlessDeepLearningExtension);
  }
}

async function refreshPipelineEvaluation(): Promise<void> {
  const state = useFlowStore.getState();
  const enabledExtensions = extensionRegistry
    .list()
    .filter((ext) => state.metadata.enabledExtensions.includes(ext.id));
  if (enabledExtensions.length === 0) {
    state.setEvaluation(undefined);
    return;
  }
  const evaluation = await runExtensionPipeline(
    { nodes: state.nodes, edges: state.edges },
    enabledExtensions,
    state.extensionData,
  );
  state.setEvaluation(evaluation);
}

function writeOutput(content: string, outPath: string | boolean | undefined, io: CliIo): void {
  if (typeof outPath === 'string' && outPath.length > 0) {
    io.writeFile(outPath, content);
    return;
  }
  io.stdout(content);
}

function usageText(): string {
  return [
    '用法: npm run agent -- <command> [options]',
    '',
    '可用命令:',
    '  capabilities [--out file.json]                   输出可用节点类型、扩展与格式能力',
    '  build [--spec spec.json | --preset id] [--out out.flow.json] [--svg out.svg] [--py out.py]',
    '                                                   声明式成图或加载预设并导出产物',
    '  validate --in project.flow.json                  校验 .flow.json 结构并运行扩展求值',
    '  render-svg [--in project.flow.json | --preset id] [--out out.svg]',
    '                                                   无头渲染导出矢量 SVG',
    '  export-py [--in project.flow.json | --preset id] [--out out.py]',
    '                                                   导出 PyTorch nn.Module 代码',
  ].join('\n');
}

export async function runAgentCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    io.stdout(usageText());
    return 0;
  }

  ensureHeadlessExtensionsRegistered();
  useFlowStore.getState().newProject();
  const api = createAgentApi();
  const { positional, flags } = parseFlags(rest);

  if (command === 'capabilities') {
    const json = JSON.stringify(api.getCapabilities(), null, 2);
    writeOutput(json, flags.out, io);
    return 0;
  }

  if (command === 'build') {
    const presetId = typeof flags.preset === 'string' ? flags.preset : undefined;
    const specPath = typeof flags.spec === 'string' ? flags.spec : positional[0];
    if (!presetId && !specPath) {
      io.stderr('build 需要提供 --spec <spec.json> 或 --preset <presetId>');
      return 1;
    }

    if (presetId) {
      const loaded = api.loadPreset(presetId);
      if (!loaded.ok) {
        io.stderr(loaded.error);
        return 1;
      }
    } else if (specPath) {
      const spec = JSON.parse(io.readFile(specPath)) as DiagramSpec;
      const built = api.buildDiagram(spec);
      if (!built.ok) {
        io.stderr(built.error);
        return 1;
      }
    }

    await refreshPipelineEvaluation();

    if (typeof flags.svg === 'string') {
      io.writeFile(flags.svg, api.exportSvg().svg);
    }
    if (typeof flags.py === 'string') {
      const code = await api.exportCode();
      if (!code.ok) {
        io.stderr(code.error);
        return 1;
      }
      io.writeFile(flags.py, code.code);
    }

    const exported = api.exportFlowJson();
    if (typeof flags.out === 'string') {
      io.writeFile(flags.out, exported.json);
    } else if (!flags.svg && !flags.py) {
      io.stdout(exported.json);
    } else {
      io.stdout(JSON.stringify({
        ok: true,
        documentRevision: exported.documentRevision,
        nodes: exported.project.graph.nodes.length,
        edges: exported.project.graph.edges.length,
      }, null, 2));
    }
    return 0;
  }

  const inputPath = typeof flags.in === 'string' ? flags.in : positional[0];
  const presetId = typeof flags.preset === 'string' ? flags.preset : undefined;

  if (command === 'validate') {
    if (!inputPath) {
      io.stderr('validate 需要提供 --in <project.flow.json>');
      return 1;
    }
    try {
      const parsed = deserializeFlowProject(io.readFile(inputPath));
      const imported = api.importProject(parsed);
      if (!imported.ok) {
        io.stderr(imported.error);
        return 1;
      }
      await refreshPipelineEvaluation();
      const summary = api.getGraphSummary();
      const evalErrors = summary.evaluation?.errors ?? [];
      io.stdout(JSON.stringify({
        ok: evalErrors.length === 0,
        documentRevision: summary.documentRevision,
        counts: summary.counts,
        evaluationErrors: evalErrors,
      }, null, 2));
      return evalErrors.length === 0 ? 0 : 1;
    } catch (error) {
      io.stderr(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  if (command === 'render-svg' || command === 'export-py') {
    if (presetId) {
      const loaded = api.loadPreset(presetId);
      if (!loaded.ok) {
        io.stderr(loaded.error);
        return 1;
      }
    } else if (inputPath) {
      const imported = api.importProject(io.readFile(inputPath));
      if (!imported.ok) {
        io.stderr(imported.error);
        return 1;
      }
    } else {
      io.stderr(`${command} 需要提供 --in <project.flow.json> 或 --preset <presetId>`);
      return 1;
    }

    await refreshPipelineEvaluation();

    if (command === 'render-svg') {
      const svgResult = api.exportSvg();
      writeOutput(svgResult.svg, flags.out, io);
      return 0;
    }

    const codeResult = await api.exportCode();
    if (!codeResult.ok) {
      io.stderr(codeResult.error);
      return 1;
    }
    writeOutput(codeResult.code, flags.out, io);
    return 0;
  }

  io.stderr(`未知命令: ${command}\n\n${usageText()}`);
  return 1;
}

const currentScriptPath = path.resolve(fileURLToPath(import.meta.url));
const isVitest = Boolean(process.env?.VITEST);
const matchedArgIndex = !isVitest
  ? [1, 2].find((idx) => {
      const arg = process.argv[idx];
      return typeof arg === 'string' && arg.length > 0 && path.resolve(arg) === currentScriptPath;
    })
  : undefined;

if (matchedArgIndex !== undefined) {
  void runAgentCli(process.argv.slice(matchedArgIndex + 1)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
