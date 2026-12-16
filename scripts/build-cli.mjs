#!/usr/bin/env node
/**
 * V2.4 独立分发打包脚本。
 *
 * - 用 esbuild 把两个薄入口打成自包含 ESM：dist-cli/agent-cli.mjs、dist-cli/mcp-server.mjs；
 * - 仅外部化 @resvg/resvg-js（原生依赖无法打包）；Node 内置模块由 esbuild 自动外部化；
 * - 生成精简分发包 dist-package/：只含两个 bin、文档与精简 package.json（不带 Three/Monaco/React/Vite）。
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_CLI = path.join(ROOT, 'dist-cli');
const DIST_PACKAGE = path.join(ROOT, 'dist-package');
const EXTERNAL_DEPENDENCIES = ['@resvg/resvg-js'];
const ENTRIES = [
  { name: 'cli', source: 'scripts/bin-cli.ts', outfile: 'agent-cli.mjs' },
  { name: 'mcp', source: 'scripts/bin-mcp.ts', outfile: 'mcp-server.mjs' },
];

function parseArgs(argv) {
  const pack = argv.includes('--pack');
  const index = argv.indexOf('--only');
  if (index === -1) return { only: 'all', pack };
  const value = argv[index + 1];
  if (!['all', 'cli', 'mcp'].includes(value)) {
    throw new Error(`--only 仅支持 all | cli | mcp，收到: ${String(value)}`);
  }
  return { only: value, pack };
}

function ensureShebang(outfile) {
  const code = readFileSync(outfile, 'utf8');
  if (!code.startsWith('#!')) writeFileSync(outfile, `#!/usr/bin/env node\n${code}`);
  chmodSync(outfile, 0o755);
}

async function bundle(entry) {
  const outfile = path.join(DIST_CLI, entry.outfile);
  await build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, entry.source)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: EXTERNAL_DEPENDENCIES,
    logLevel: 'warning',
    sourcemap: false,
    legalComments: 'none',
    charset: 'utf8',
  });
  ensureShebang(outfile);
  const size = (readFileSync(outfile).byteLength / 1024).toFixed(1);
  process.stdout.write(`bundled ${entry.source} -> ${path.relative(ROOT, outfile)} (${size} kB)\n`);
  return outfile;
}

function stagePackage() {
  rmSync(DIST_PACKAGE, { recursive: true, force: true });
  mkdirSync(path.join(DIST_PACKAGE, 'bin'), { recursive: true });
  for (const entry of ENTRIES) {
    const target = path.join(DIST_PACKAGE, 'bin', entry.outfile);
    copyFileSync(path.join(DIST_CLI, entry.outfile), target);
    chmodSync(target, 0o755);
  }
  mkdirSync(path.join(DIST_PACKAGE, 'docs'), { recursive: true });
  const docs = [
    ['SKILL.md', 'SKILL.md'],
    ['README.md', 'README.md'],
    ['LICENSE', 'LICENSE'],
    ['docs/AGENT_API.md', 'docs/AGENT_API.md'],
  ];
  for (const [from, to] of docs) {
    const source = path.join(ROOT, from);
    if (!existsSync(source)) {
      process.stderr.write(`skip missing doc: ${from}\n`);
      continue;
    }
    copyFileSync(source, path.join(DIST_PACKAGE, to));
  }

  const rootPackage = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const resvgRange = rootPackage.dependencies?.['@resvg/resvg-js'];
  if (typeof resvgRange !== 'string') throw new Error('package.json 缺少 @resvg/resvg-js 依赖');
  const distributionPackage = {
    name: rootPackage.name,
    version: rootPackage.version,
    private: true,
    description: 'Node Graph Tool — headless CLI and stdio MCP server for AI agents',
    type: 'module',
    license: rootPackage.license ?? 'MIT',
    engines: { node: '>=20' },
    bin: {
      'node-graph-cli': 'bin/agent-cli.mjs',
      'node-graph-mcp': 'bin/mcp-server.mjs',
    },
    files: ['bin', 'SKILL.md', 'README.md', 'LICENSE', 'docs'],
    dependencies: { '@resvg/resvg-js': resvgRange },
  };
  writeFileSync(path.join(DIST_PACKAGE, 'package.json'), `${JSON.stringify(distributionPackage, null, 2)}\n`);
  process.stdout.write(`staged ${path.relative(ROOT, DIST_PACKAGE)}/ (bin + docs + minimal package.json)\n`);
}

/**
 * 生成 tarball。npm pack 会写缓存与日志；这里默认使用临时缓存目录，
 * 避免只读 HOME 环境下 EROFS（可用 npm_config_cache 覆盖）。
 */
function packDistribution() {
  // 注意：不要直接读 npm_config_cache——`npm run` 会把用户只读的 ~/.npm 注进来。
  const cacheDir = process.env.NODE_GRAPH_NPM_CACHE ?? path.join(os.tmpdir(), 'node-graph-npm-cache');
  const env = { ...process.env, npm_config_cache: cacheDir };
  // npm 11：项目级 install/pack 不接受 --allow-scripts，父进程注入时必须剔除。
  delete env.npm_config_allow_scripts;
  delete env.NPM_CONFIG_ALLOW_SCRIPTS;
  const result = spawnSync('npm', ['pack', DIST_PACKAGE, '--pack-destination', ROOT, '--cache', cacheDir], {
    cwd: ROOT,
    stdio: 'inherit',
    env,
  });
  if (result.status !== 0) throw new Error(`npm pack 失败（退出码 ${String(result.status)}）`);
}

async function main() {
  const { only, pack } = parseArgs(process.argv.slice(2));
  rmSync(DIST_CLI, { recursive: true, force: true });
  mkdirSync(DIST_CLI, { recursive: true });
  const selected = ENTRIES.filter((entry) => only === 'all' || only === entry.name);
  for (const entry of selected) await bundle(entry);
  if (only === 'all') {
    stagePackage();
    if (pack) packDistribution();
  }
}

main().catch((error) => {
  process.stderr.write(`build-cli 失败: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
