import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { FlowProjectFile } from '../types/project';
import { deserializeFlowProject, serializeFlowProject } from '../store/persistence';

/**
 * 工作区文件系统（Node 专用；严禁经 `src/core/agent/index.ts` 导出）。
 *
 * 统一负责 CLI 与 MCP 的：路径沙箱、原始字节哈希、文件锁 + 原子写入、Bridge 配置读取。
 * 设计要点：
 * - 已有文件校验自身 `realpath`，新文件校验最近已存在祖先目录的 `realpath`，杜绝 `..` 与符号链接逃逸；
 * - 读取只取一次原始字节，`fileHash` 与正文来自同一快照；
 * - 写入走「同目录临时文件 → 锁内重算哈希 → fsync → 原子 rename」，`expectedHash` 校验在锁内完成；
 * - 新建文件可用 `createOnly` 拒绝覆盖（`FILE_EXISTS`），显式覆盖必须给匹配的 `expectedHash`；
 * - 业务错误一律以 `{ ok: false, code, error }` 返回（读配置等只读小工具直接抛 `WorkspaceFsError`，由调用方 try/catch）。
 */
export const BRIDGE_CONFIG_FILE_NAME = '.agent-bridge.json';

export const DEFAULT_LOCK_TIMEOUT_MS = 5000;
export const DEFAULT_LOCK_POLL_MS = 20;
export const DEFAULT_LOCK_STALE_MS = 30_000;

export type WorkspaceFsErrorCode =
  | 'INVALID_PATH'
  | 'PATH_OUTSIDE_WORKSPACE'
  | 'READ_FAILED'
  | 'INVALID_PROJECT'
  | 'FILE_EXISTS'
  | 'HASH_CONFLICT'
  | 'LOCK_TIMEOUT'
  | 'WRITE_FAILED'
  | 'BRIDGE_CONFIG_MISSING'
  | 'BRIDGE_CONFIG_INVALID'
  | 'BRIDGE_NOT_LOOPBACK';

export class WorkspaceFsError extends Error {
  readonly code: WorkspaceFsErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: WorkspaceFsErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'WorkspaceFsError';
    this.code = code;
    this.details = details;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function randomSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function isInsideRoot(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate.startsWith(prefix);
}

async function sleepAsync(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 解析工作区根的绝对真实路径；根目录必须已存在。 */
export function resolveWorkspaceRoot(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  try {
    return fs.realpathSync(resolved);
  } catch (error) {
    throw new WorkspaceFsError('INVALID_PATH', `工作区根目录不可访问: ${resolved}（${errorMessage(error)}）`, {
      workspaceRoot: resolved,
    });
  }
}

export interface ResolvePathOptions {
  /** 写入目标：已存在的目录不可作为写入目标。 */
  forWrite?: boolean;
}

/**
 * 把任意输入/输出路径解析成工作区内的安全绝对路径；违反沙箱时抛 `WorkspaceFsError`。
 *
 * - 已存在目标：校验自身 `realpath`，符号链接指向外部一律拒绝；
 * - 不存在目标：向上找到最近已存在祖先，校验其 `realpath` 后再拼回剩余片段。
 */
export function assertSafeWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
  options: ResolvePathOptions = {},
): string {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const absolute = path.resolve(root, targetPath);
  if (!isInsideRoot(root, absolute)) {
    throw new WorkspaceFsError('PATH_OUTSIDE_WORKSPACE', `路径越界，拒绝访问工作区之外的文件: ${absolute}`, {
      workspaceRoot: root,
      targetPath: absolute,
    });
  }

  if (fs.existsSync(absolute)) {
    let realTarget: string;
    try {
      realTarget = fs.realpathSync(absolute);
    } catch (error) {
      throw new WorkspaceFsError('READ_FAILED', `无法解析目标文件真实路径: ${absolute}（${errorMessage(error)}）`, {
        targetPath: absolute,
      });
    }
    if (!isInsideRoot(root, realTarget)) {
      throw new WorkspaceFsError('PATH_OUTSIDE_WORKSPACE', `目标文件经符号链接逃逸出工作区: ${absolute} -> ${realTarget}`, {
        workspaceRoot: root,
        targetPath: absolute,
        resolvedPath: realTarget,
      });
    }
    if (options.forWrite === true) {
      let isDirectory = false;
      try {
        isDirectory = fs.statSync(realTarget).isDirectory();
      } catch {
        isDirectory = false;
      }
      if (isDirectory) {
        throw new WorkspaceFsError('INVALID_PATH', `写入目标是一个目录: ${realTarget}`, { targetPath: absolute });
      }
    }
    return realTarget;
  }

  const segments: string[] = [path.basename(absolute)];
  let ancestor = path.dirname(absolute);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) {
      throw new WorkspaceFsError('INVALID_PATH', `无法定位已存在的祖先目录: ${absolute}`, { targetPath: absolute });
    }
    segments.unshift(path.basename(ancestor));
    ancestor = parent;
  }

  let realAncestor: string;
  try {
    realAncestor = fs.realpathSync(ancestor);
  } catch (error) {
    throw new WorkspaceFsError('READ_FAILED', `无法解析祖先目录真实路径: ${ancestor}（${errorMessage(error)}）`, {
      targetPath: absolute,
    });
  }
  if (!isInsideRoot(root, realAncestor)) {
    throw new WorkspaceFsError('PATH_OUTSIDE_WORKSPACE', `父目录经符号链接逃逸出工作区: ${ancestor} -> ${realAncestor}`, {
      workspaceRoot: root,
      targetPath: absolute,
      resolvedPath: realAncestor,
    });
  }

  const resolved = path.resolve(realAncestor, ...segments);
  if (!isInsideRoot(root, resolved)) {
    throw new WorkspaceFsError('PATH_OUTSIDE_WORKSPACE', `路径越界，拒绝访问工作区之外的文件: ${resolved}`, {
      workspaceRoot: root,
      targetPath: absolute,
      resolvedPath: resolved,
    });
  }
  return resolved;
}

export interface SafePathSuccess {
  ok: true;
  /** 工作区内的安全绝对路径（已解析符号链接）。 */
  path: string;
  /** 与 `path` 相同的真实路径别名。 */
  realPath: string;
}

export interface SafePathFailure {
  ok: false;
  code: WorkspaceFsErrorCode;
  error: string;
}

export type SafePathResult = SafePathSuccess | SafePathFailure;

/** 结果联合版本（MCP/CLI 直接映射错误码，不抛异常）。 */
export function resolveSafeWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
  options: ResolvePathOptions = {},
): SafePathResult {
  try {
    const resolved = assertSafeWorkspacePath(workspaceRoot, targetPath, options);
    return { ok: true, path: resolved, realPath: resolved };
  } catch (error) {
    if (error instanceof WorkspaceFsError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: 'INVALID_PATH', error: errorMessage(error) };
  }
}

/** 原始字节 SHA-256（64 位小写十六进制）；传字符串时按 UTF-8 编码。 */
export function computeFileHash(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export interface LoadedProjectFile {
  /** 安全解析后的绝对真实路径。 */
  path: string;
  /** `path` 的兼容别名。 */
  filePath: string;
  project: FlowProjectFile;
  /** 与 `hash` 同一份快照解码出的 UTF-8 文本。 */
  text: string;
  /** 原始字节 SHA-256（64 位小写十六进制）。 */
  fileHash: string;
  /** `fileHash` 的兼容别名，便于 MCP 工具层直接读取。 */
  hash: string;
  bytes: number;
}

export interface LoadProjectFileSuccess extends LoadedProjectFile {
  ok: true;
}

export interface LoadProjectFileFailure {
  ok: false;
  code: WorkspaceFsErrorCode;
  error: string;
}

export type LoadProjectFileResult = LoadProjectFileSuccess | LoadProjectFileFailure;

export interface LoadProjectFileOptions {
  /** 提供后先做工作区沙箱校验。 */
  workspaceRoot?: string;
}

/** 读取一次原始字节 → 计算哈希 → 解析并校验项目结构（不抛业务异常）。 */
export function loadProjectFileWithHash(
  filePath: string,
  options: LoadProjectFileOptions = {},
): LoadProjectFileResult {
  let resolved: string;
  try {
    resolved = options.workspaceRoot
      ? assertSafeWorkspacePath(options.workspaceRoot, filePath)
      : path.resolve(filePath);
  } catch (error) {
    if (error instanceof WorkspaceFsError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: 'INVALID_PATH', error: errorMessage(error) };
  }

  let bytes: Uint8Array;
  try {
    bytes = fs.readFileSync(resolved);
  } catch (error) {
    return {
      ok: false,
      code: 'READ_FAILED',
      error: `无法读取文件: ${resolved}（${errorMessage(error)}）`,
    };
  }
  const fileHash = computeFileHash(bytes);
  const text = new TextDecoder('utf-8').decode(bytes);
  let project: FlowProjectFile;
  try {
    project = deserializeFlowProject(text);
  } catch (error) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      error: `文件不是合法的 .flow.json: ${resolved}（${errorMessage(error)}）`,
    };
  }
  return {
    ok: true,
    path: resolved,
    filePath: resolved,
    project,
    text,
    fileHash,
    hash: fileHash,
    bytes: bytes.byteLength,
  };
}

interface LockHandle {
  fd: number;
  lockPath: string;
}

function tryAcquireLock(lockPath: string, staleMs: number, retried = false): LockHandle | null {
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      fs.writeSync(fd, new TextEncoder().encode(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })));
    } catch {
      // 锁内容仅用于排查，写入失败不影响互斥语义
    }
    return { fd, lockPath };
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    if (!retried && staleMs > 0) {
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          return tryAcquireLock(lockPath, staleMs, true);
        }
      } catch {
        // 锁可能刚被释放，交给下一轮轮询
      }
    }
    return null;
  }
}

function releaseLock(handle: LockHandle): void {
  try {
    fs.closeSync(handle.fd);
  } catch {
    // ignore
  }
  try {
    fs.unlinkSync(handle.lockPath);
  } catch {
    // ignore
  }
}

function readFileHash(filePath: string): string | null {
  try {
    return computeFileHash(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

export interface LockedWriteOptions {
  /** 期望的「修改前哈希」；锁内实测不一致时拒绝写入。 */
  expectedHash?: string;
  /** 目标已存在时直接拒绝（`FILE_EXISTS`）；MCP 新建文件默认不覆盖。 */
  createOnly?: boolean;
  lockTimeoutMs?: number;
  lockPollMs?: number;
  lockStaleMs?: number;
}

export interface AtomicWriteSuccess {
  ok: true;
  /** 写入后的绝对路径。 */
  path: string;
  /** 写入内容的原始字节 SHA-256。 */
  fileHash: string;
  /** `fileHash` 的兼容别名。 */
  hash: string;
  /** 写入前的实际哈希；文件原本不存在时为 null。 */
  previousHash: string | null;
  /** 写入后磁盘上的哈希，等同 `fileHash`。 */
  currentHash: string;
  created: boolean;
  bytes: number;
}

export interface AtomicWriteFailure {
  ok: false;
  code: WorkspaceFsErrorCode;
  error: string;
  expectedHash?: string;
  previousHash?: string | null;
  /** 冲突时磁盘上的实际哈希（等同 `previousHash`），供客户端刷新后再提交。 */
  currentHash?: string;
}

export type AtomicWriteResult = AtomicWriteSuccess | AtomicWriteFailure;

async function withFileLock<T>(
  lockPath: string,
  options: LockedWriteOptions,
  run: () => T | Promise<T>,
): Promise<{ ok: true; value: T } | AtomicWriteFailure> {
  const timeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const pollMs = options.lockPollMs ?? DEFAULT_LOCK_POLL_MS;
  const staleMs = options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS;
  const startedAt = Date.now();
  let handle: LockHandle | null = null;

  for (;;) {
    try {
      handle = tryAcquireLock(lockPath, staleMs);
    } catch (error) {
      return { ok: false, code: 'WRITE_FAILED', error: `无法创建锁文件: ${errorMessage(error)}` };
    }
    if (handle !== null) break;
    if (Date.now() - startedAt >= timeoutMs) {
      return {
        ok: false,
        code: 'LOCK_TIMEOUT',
        error: `等待文件锁超时（${timeoutMs}ms）: ${lockPath}`,
      };
    }
    await sleepAsync(Math.max(1, pollMs));
  }

  try {
    const value = await run();
    return { ok: true, value };
  } catch (error) {
    if (error instanceof WorkspaceFsError) {
      return { ok: false, code: error.code, error: error.message };
    }
    return { ok: false, code: 'WRITE_FAILED', error: `写入失败: ${errorMessage(error)}` };
  } finally {
    releaseLock(handle);
  }
}

async function writeBytesAtomic(
  targetPath: string,
  data: Uint8Array,
  options: LockedWriteOptions,
): Promise<AtomicWriteResult> {
  const target = path.resolve(targetPath);
  const lockPath = `${target}.lock`;

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  } catch (error) {
    return { ok: false, code: 'WRITE_FAILED', error: `无法创建目录: ${errorMessage(error)}` };
  }

  let tempPath: string | null = null;
  let previousHashBefore: string | null = null;
  const locked = await withFileLock(lockPath, options, () => {
    // 锁内重新读取并校验哈希，消除「读后比较」的并发覆盖窗口。
    const previousHash = readFileHash(target);
    previousHashBefore = previousHash;
    if (options.createOnly === true && previousHash !== null) {
      return {
        ok: false,
        code: 'FILE_EXISTS',
        error: `目标文件已存在，默认拒绝覆盖: ${target}`,
        previousHash,
        currentHash: previousHash,
      } satisfies AtomicWriteFailure;
    }
    if (options.expectedHash !== undefined) {
      const expected = options.expectedHash.toLowerCase();
      if (previousHash === null || previousHash !== expected) {
        return {
          ok: false,
          code: 'HASH_CONFLICT',
          error: `文件哈希与预期不一致，已拒绝写入: expected=${expected} previous=${previousHash ?? '<missing>'}`,
          expectedHash: expected,
          previousHash,
          ...(previousHash !== null ? { currentHash: previousHash } : {}),
        } satisfies AtomicWriteFailure;
      }
    }

    const directory = path.dirname(target);
    tempPath = path.join(directory, `.${path.basename(target)}.${process.pid}.${randomSuffix()}.tmp`);
    const fd = fs.openSync(tempPath, 'wx', 0o644);
    try {
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempPath, target);
    tempPath = null;
    return null;
  });

  if (tempPath !== null) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }

  if (!locked.ok) return locked;
  if (locked.value !== null) return locked.value;

  const fileHash = computeFileHash(data);
  return {
    ok: true,
    path: target,
    fileHash,
    hash: fileHash,
    previousHash: previousHashBefore,
    currentHash: fileHash,
    created: previousHashBefore === null,
    bytes: data.byteLength,
  };
}

export interface WriteProjectFileOptions extends LockedWriteOptions {
  /** 目标路径：绝对路径，或相对 `workspaceRoot` 的路径。 */
  path: string;
  project: FlowProjectFile;
  /** 提供后先做工作区沙箱校验。 */
  workspaceRoot?: string;
  /** JSON 缩进，默认沿用 `serializeFlowProject`（2 空格）。 */
  indent?: number;
}

/** 序列化 + 结构校验 + 锁内哈希守卫 + 原子写入 `.flow.json`。 */
export async function writeProjectFileAtomic(
  options: WriteProjectFileOptions,
): Promise<AtomicWriteResult> {
  let target: string;
  try {
    target = options.workspaceRoot
      ? assertSafeWorkspacePath(options.workspaceRoot, options.path, { forWrite: true })
      : path.resolve(options.path);
  } catch (error) {
    if (error instanceof WorkspaceFsError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: 'WRITE_FAILED', error: `路径解析失败: ${errorMessage(error)}` };
  }

  let text: string;
  try {
    text = options.indent === undefined
      ? serializeFlowProject(options.project)
      : JSON.stringify(options.project, null, options.indent);
  } catch (error) {
    return { ok: false, code: 'INVALID_PROJECT', error: `项目结构校验失败: ${errorMessage(error)}` };
  }
  const data = new TextEncoder().encode(text.endsWith('\n') ? text : `${text}\n`);
  return writeBytesAtomic(target, data, options);
}

export interface WriteBinaryFileOptions extends LockedWriteOptions {
  /** 目标路径：绝对路径，或相对 `workspaceRoot` 的路径。 */
  path: string;
  bytes: Uint8Array;
  /** 提供后先做工作区沙箱校验。 */
  workspaceRoot?: string;
}

/** 二进制（PNG 等）的锁 + 原子写入，语义与项目文件写入一致。 */
export async function writeBinaryFileAtomic(
  options: WriteBinaryFileOptions,
): Promise<AtomicWriteResult> {
  let target: string;
  try {
    target = options.workspaceRoot
      ? assertSafeWorkspacePath(options.workspaceRoot, options.path, { forWrite: true })
      : path.resolve(options.path);
  } catch (error) {
    if (error instanceof WorkspaceFsError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: 'WRITE_FAILED', error: `路径解析失败: ${errorMessage(error)}` };
  }
  return writeBytesAtomic(target, options.bytes, options);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** 只允许回环主机名，防止把令牌发往外部地址。 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/** 只允许回环 URL（http/https），其余一律视为不可信配置。 */
export function isLoopbackUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return isLoopbackHost(parsed.hostname);
}

export interface WorkspaceBridgeConfig {
  /** 配置文件绝对真实路径。 */
  filePath: string;
  host: string;
  port: number;
  /** 便于直接使用的回环基址，等同 `http://<host>:<port>`。 */
  url: string;
  /** 只给调用方内存使用；绝不可写入日志或工具响应。 */
  token: string;
  pid?: number;
  updatedAt?: string;
}

export interface ReadBridgeConfigOptions {
  /** 提供后把配置文件路径一并纳入工作区沙箱校验。 */
  workspaceRoot?: string;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * 读取 Vite dev Bridge 的发现文件（默认 `<workspace>/.agent-bridge.json`）。
 *
 * - 传入的是配置文件路径（绝对路径或相对 cwd），不再要求先给工作区根；
 * - 给了 `workspaceRoot` 就额外做沙箱校验（含符号链接逃逸）；
 * - 只接受回环 host/url，否则 `BRIDGE_NOT_LOOPBACK`；
 * - 文件缺失 / JSON 非法 / 字段缺失抛对应 `WorkspaceFsError`。
 */
export function readWorkspaceBridgeConfig(
  configPath: string,
  options: ReadBridgeConfigOptions = {},
): WorkspaceBridgeConfig {
  const filePath = options.workspaceRoot
    ? assertSafeWorkspacePath(options.workspaceRoot, configPath)
    : path.resolve(configPath);

  if (!fs.existsSync(filePath)) {
    throw new WorkspaceFsError('BRIDGE_CONFIG_MISSING', `未找到 Bridge 配置文件: ${filePath}，请先启动 npm run dev`, {
      filePath,
    });
  }

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new WorkspaceFsError('BRIDGE_CONFIG_INVALID', `无法读取 Bridge 配置: ${filePath}（${errorMessage(error)}）`, {
      filePath,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new WorkspaceFsError('BRIDGE_CONFIG_INVALID', `Bridge 配置不是合法 JSON: ${errorMessage(error)}`, {
      filePath,
    });
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new WorkspaceFsError('BRIDGE_CONFIG_INVALID', 'Bridge 配置必须是 JSON 对象', { filePath });
  }

  const record = parsed as Record<string, unknown>;
  const host = asString(record.host);
  const rawUrl = asString(record.url);
  const token = asString(record.token);
  const port = typeof record.port === 'number' && Number.isInteger(record.port) ? record.port : undefined;
  if (!host || !rawUrl || !token || port === undefined) {
    throw new WorkspaceFsError('BRIDGE_CONFIG_INVALID', 'Bridge 配置缺少 host/port/url/token 字段', { filePath });
  }
  if (!isLoopbackHost(host) || !isLoopbackUrl(rawUrl)) {
    throw new WorkspaceFsError('BRIDGE_NOT_LOOPBACK', `Bridge 地址不是回环地址，已拒绝: ${rawUrl}`, {
      filePath,
      host,
    });
  }

  const pid = typeof record.pid === 'number' && Number.isInteger(record.pid) ? record.pid : undefined;
  const updatedAt = asString(record.updatedAt);
  return {
    filePath,
    host,
    port,
    url: rawUrl,
    token,
    ...(pid !== undefined ? { pid } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}
