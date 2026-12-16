import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { Resvg } from '@resvg/resvg-js';

/** 默认输出像素总量上限（4096 x 4096），超过则拒绝栅格化，避免内存 / 磁盘被超大图撑爆。 */
export const DEFAULT_PNG_MAX_PIXELS = 16_777_216;
/** 默认缩放倍率。 */
export const DEFAULT_PNG_SCALE = 2;
/** 允许的最大缩放倍率。 */
export const MAX_PNG_SCALE = 8;

export type PngDiagnosticCode =
  | 'EMPTY_SVG'
  | 'INVALID_OPTIONS'
  | 'PIXEL_LIMIT_EXCEEDED'
  | 'MISSING_CJK_FONT'
  | 'FONT_FILE_MISSING'
  | 'EXTERNAL_RESOURCE_BLOCKED'
  | 'RASTER_FAILED';

export interface PngDiagnostic {
  code: PngDiagnosticCode;
  severity: 'warning' | 'error';
  message: string;
  detail?: Record<string, unknown>;
}

export class PngRenderError extends Error {
  readonly code: PngDiagnosticCode;
  readonly detail: Record<string, unknown> | undefined;

  constructor(code: PngDiagnosticCode, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'PngRenderError';
    this.code = code;
    this.detail = detail;
  }
}

export interface PngRenderOptions {
  /** 待栅格化的 SVG 文本（通常来自 `api.exportSvg()`）。 */
  svg: string;
  /** 缩放倍率，默认 2，上限 8。 */
  scale?: number;
  /** 背景色（CSS 颜色）；`transparent` 或缺省表示透明背景。 */
  background?: string;
  /** 显式指定的本地字体文件（.ttf/.otf/.ttc），仅允许本地已存在文件。 */
  fontFiles?: string[];
  /** 额外的字体目录（会在其中递归探测中文字体）。 */
  fontDirs?: string[];
  /** 是否加载系统字体，默认 true。 */
  loadSystemFonts?: boolean;
  /** 是否自动探测系统中文字体（用于诊断与实际加载），默认 true。 */
  detectSystemFonts?: boolean;
  /** 输出像素总量上限，默认 {@link DEFAULT_PNG_MAX_PIXELS}。 */
  maxPixels?: number;
  /** 兜底字体族（透传给 resvg 的 `defaultFontFamily`）。 */
  defaultFontFamily?: string;
  /** 是否允许 SVG 引用本地文件资源（默认 false，防任意文件读取）。 */
  allowLocalImageFiles?: boolean;
  /** 环境变量读取入口，默认 `process.env`（便于测试注入）。 */
  env?: Record<string, string | undefined>;
}

export interface PngRenderResult {
  png: Uint8Array;
  /** 实际输出像素宽度。 */
  width: number;
  /** 实际输出像素高度。 */
  height: number;
  scale: number;
  byteLength: number;
  /** PNG 原始字节的 SHA-256（64 位小写十六进制）。 */
  sha256: string;
  background: string | null;
  fonts: {
    /** 传给 resvg 的字体文件。 */
    files: string[];
    /** 是否允许加载系统字体。 */
    systemFonts: boolean;
    /** 是否探测到可用的中文字体。 */
    cjkAvailable: boolean;
    /** 探测过的目录。 */
    searchedDirs: string[];
  };
  diagnostics: PngDiagnostic[];
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const FONT_FILE_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.otc']);
const CJK_FONT_FILE_PATTERN = /(noto.*(cjk|sans[-_ ]?sc|sans[-_ ]?tc|sans[-_ ]?jp|sans[-_ ]?kr)|source[-_ ]?han|wqy|wenquanyi|droid[-_ ]?sans[-_ ]?fallback|msyh|simhei|simsun|pingfang|hiragino[-_ ]?sans[-_ ]?gb|stheiti|arial[-_ ]?unicode|sarasa[-_ ]?(gothic|mono)|dengxian|fangsong|kaiti)/i;

let cachedSystemCjkFonts: string[] | null = null;

/** 返回当前平台常见的字体目录（存在的才会返回）。 */
export function discoverFontDirs(): string[] {
  const home = os.homedir();
  const platform = os.platform();
  const candidates: string[] = [];
  if (platform === 'darwin') {
    candidates.push('/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library/Fonts'));
  } else if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    candidates.push('C:\\Windows\\Fonts');
    if (localAppData) candidates.push(path.join(localAppData, 'Microsoft', 'Windows', 'Fonts'));
  } else {
    candidates.push('/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.local/share/fonts'), path.join(home, '.fonts'));
  }
  return candidates.filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

function collectFontFiles(dir: string, depth: number, output: string[]): void {
  if (depth < 0) return;
  let entries: ReturnType<typeof fs.readdirSync>;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (typeof entry === 'string') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFontFiles(fullPath, depth - 1, output);
      continue;
    }
    if (!entry.isFile()) continue;
    if (FONT_FILE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) output.push(fullPath);
  }
}

/** 探测系统中可用中文字体文件（按文件名启发式匹配），结果缓存于进程内。 */
export function findCjkFontFiles(extraDirs: string[] = []): string[] {
  const explicitDirs = extraDirs.filter((dir) => typeof dir === 'string' && dir.length > 0);
  if (explicitDirs.length === 0 && cachedSystemCjkFonts !== null) return cachedSystemCjkFonts;
  const dirs = [...discoverFontDirs(), ...explicitDirs];
  const files: string[] = [];
  for (const dir of dirs) collectFontFiles(dir, 2, files);
  const cjkFiles = files
    .filter((file) => CJK_FONT_FILE_PATTERN.test(path.basename(file)))
    .sort((a, b) => a.localeCompare(b));
  if (explicitDirs.length === 0) cachedSystemCjkFonts = cjkFiles;
  return cjkFiles;
}

/** 仅供测试重置缓存。 */
export function resetCjkFontCache(): void {
  cachedSystemCjkFonts = null;
}

export function hasCjkText(text: string): boolean {
  // 中日韩统一表意文字、扩展 A、兼容表意文字、假名、韩文音节
  return /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function splitEnvFontFiles(env: Record<string, string | undefined>): string[] {
  const raw = env.NODE_GRAPH_FONT_FILES;
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  const separator = os.platform() === 'win32' ? ';' : ':';
  return raw
    .split(separator)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

interface ResolvedFonts {
  files: string[];
  systemFonts: boolean;
  cjkAvailable: boolean;
  searchedDirs: string[];
  diagnostics: PngDiagnostic[];
}

function resolveFonts(options: PngRenderOptions): ResolvedFonts {
  const diagnostics: PngDiagnostic[] = [];
  const env = options.env ?? process.env;
  const requested = [...(options.fontFiles ?? []), ...splitEnvFontFiles(env)];
  const usable: string[] = [];
  for (const candidate of requested) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) continue;
    const resolved = path.resolve(candidate.trim());
    let isFile = false;
    try {
      isFile = fs.statSync(resolved).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) {
      usable.push(resolved);
    } else {
      diagnostics.push({
        code: 'FONT_FILE_MISSING',
        severity: 'warning',
        message: `指定的字体文件不存在或不可读，已忽略: ${resolved}`,
        detail: { file: resolved },
      });
    }
  }

  const detect = options.detectSystemFonts !== false;
  const searchedDirs = detect ? [...discoverFontDirs(), ...(options.fontDirs ?? [])] : [...(options.fontDirs ?? [])];
  const detected = detect ? findCjkFontFiles(options.fontDirs ?? []) : [];
  // 未显式指定字体时才自动注入探测到的中文字体，且限制数量避免加载过慢。
  const autoFiles = usable.length === 0 ? detected.slice(0, 12) : [];
  const files = [...new Set([...usable, ...autoFiles])];
  const systemFonts = options.loadSystemFonts !== false;
  return {
    files,
    systemFonts,
    // 只有在字体确实能被渲染器使用时才算可用：关闭系统字体后，仅显式字体生效。
    cjkAvailable: usable.length > 0 || (systemFonts && detected.length > 0),
    searchedDirs,
    diagnostics,
  };
}

type BlockedResourceReason = 'remote' | 'local-file';

function classifyResourceUrl(url: string, allowLocalFiles: boolean): BlockedResourceReason | null {
  const value = url.trim();
  if (value.length === 0 || value.startsWith('#')) return null;
  if (/^data:/i.test(value)) return null;
  if (/^https?:/i.test(value) || value.startsWith('//')) return 'remote';
  if (/^file:/i.test(value)) return allowLocalFiles ? null : 'local-file';
  // 其它协议（javascript:、ftp: 等）一律按远程 / 非受信资源处理
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return 'remote';
  return allowLocalFiles ? null : 'local-file';
}

export interface SanitizedSvg {
  svg: string;
  blocked: Array<{ href: string; reason: BlockedResourceReason }>;
  diagnostics: PngDiagnostic[];
}

interface ResourceSpan {
  start: number;
  end: number;
  href: string;
  reason: BlockedResourceReason;
}

function decodeSvgDataUrl(url: string): string | null {
  const match = /^data:image\/svg\+xml(?:;[^,]*)?;base64,(.*)$/i.exec(url);
  if (!match) return null;
  try {
    return Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * 移除 SVG 中指向远程 URL 或未授权本地文件的资源引用。
 * resvg 只应解码内联 `data:` 资源，禁止 SSRF 与任意本地文件读取。
 */
export function sanitizeSvgResources(
  svg: string,
  options: { allowLocalImageFiles?: boolean } = {},
): SanitizedSvg {
  const allowLocalFiles = options.allowLocalImageFiles === true;
  const spans: ResourceSpan[] = [];
  const blocked: Array<{ href: string; reason: BlockedResourceReason }> = [];
  const attributePattern = /(?:xlink:href|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match: RegExpExecArray | null;
  while ((match = attributePattern.exec(svg)) !== null) {
    const raw = match[1] ?? match[2] ?? '';
    let reason = classifyResourceUrl(raw, allowLocalFiles);
    if (reason === null && /^data:image\/svg\+xml/i.test(raw.trim())) {
      // 嵌套 SVG data URL 可能再次引用远程资源，递归检查一层即可。
      const nested = decodeSvgDataUrl(raw.trim());
      if (nested && /(?:xlink:href|href|src)\s*=\s*["'](?:https?:|\/\/|file:)/i.test(nested)) {
        reason = 'remote';
      }
    }
    if (reason === null) continue;
    const tagStart = svg.lastIndexOf('<', match.index);
    const tagEnd = svg.indexOf('>', match.index);
    if (tagStart === -1 || tagEnd === -1) continue;
    spans.push({ start: tagStart, end: tagEnd + 1, href: raw.trim().slice(0, 200), reason });
  }

  // 每条被拦截的引用都要单独记录（同一元素可能有多个资源属性）。
  for (const span of spans) blocked.push({ href: span.href, reason: span.reason });

  // 同一元素内的多个属性只删除一次元素；相邻元素不能合并，否则会误删未拦截的标签。
  spans.sort((a, b) => a.start - b.start);
  const merged: ResourceSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      continue;
    }
    merged.push({ ...span });
  }

  let output = svg;
  for (let index = merged.length - 1; index >= 0; index -= 1) {
    const span = merged[index];
    output = output.slice(0, span.start) + output.slice(span.end);
  }

  const diagnostics: PngDiagnostic[] = blocked.map((item) => ({
    code: 'EXTERNAL_RESOURCE_BLOCKED' as const,
    severity: 'warning' as const,
    message: item.reason === 'remote'
      ? `已阻止 SVG 加载远程资源: ${item.href}`
      : `已阻止 SVG 读取未授权本地文件: ${item.href}`,
    detail: { href: item.href, reason: item.reason },
  }));

  return { svg: output, blocked, diagnostics };
}

/**
 * 将矢量 SVG 渲染为 PNG 原始字节（无 DOM、无浏览器依赖）。
 *
 * 安全约束：拒绝远程/未授权本地资源、限制输出像素总量、显式报告缺失中文字体。
 */
export function renderSvgToPng(options: PngRenderOptions): PngRenderResult {
  const svg = typeof options.svg === 'string' ? options.svg : '';
  if (svg.trim().length === 0) {
    throw new PngRenderError('EMPTY_SVG', 'SVG 内容为空，无法栅格化为 PNG');
  }
  const scale = options.scale ?? DEFAULT_PNG_SCALE;
  if (!Number.isFinite(scale) || scale <= 0 || scale > MAX_PNG_SCALE) {
    throw new PngRenderError('INVALID_OPTIONS', `scale 必须为 (0, ${MAX_PNG_SCALE}] 之间的数字，收到: ${String(scale)}`);
  }
  const maxPixels = options.maxPixels ?? DEFAULT_PNG_MAX_PIXELS;
  if (!Number.isFinite(maxPixels) || maxPixels <= 0) {
    throw new PngRenderError('INVALID_OPTIONS', `maxPixels 必须为正数，收到: ${String(maxPixels)}`);
  }

  const diagnostics: PngDiagnostic[] = [];
  const sanitized = sanitizeSvgResources(svg, {
    allowLocalImageFiles: options.allowLocalImageFiles === true,
  });
  diagnostics.push(...sanitized.diagnostics);

  const fonts = resolveFonts(options);
  diagnostics.push(...fonts.diagnostics);
  if (hasCjkText(svg) && !fonts.cjkAvailable) {
    diagnostics.push({
      code: 'MISSING_CJK_FONT',
      severity: 'warning',
      message: 'SVG 含中文字符但未找到可用中文字体，PNG 中的中文可能显示为空白或方框；请通过 --font-file 或 NODE_GRAPH_FONT_FILES 指定字体文件。',
      detail: { searchedDirs: fonts.searchedDirs },
    });
  }

  const background = options.background && options.background !== 'transparent' ? options.background : null;
  const resvgOptions: {
    fitTo: { mode: 'zoom'; value: number };
    font: {
      loadSystemFonts: boolean;
      fontFiles: string[];
      fontDirs: string[];
      defaultFontFamily?: string;
    };
    background?: string;
    logLevel: 'off';
  } = {
    fitTo: { mode: 'zoom', value: scale },
    font: {
      loadSystemFonts: fonts.systemFonts,
      fontFiles: fonts.files,
      fontDirs: options.fontDirs ?? [],
      ...(options.defaultFontFamily ? { defaultFontFamily: options.defaultFontFamily } : {}),
    },
    logLevel: 'off',
  };
  if (background !== null) resvgOptions.background = background;

  let resvg: Resvg;
  try {
    resvg = new Resvg(sanitized.svg, resvgOptions);
  } catch (error) {
    throw new PngRenderError(
      'RASTER_FAILED',
      `SVG 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const pixelWidth = Math.max(1, Math.round(resvg.width * scale));
  const pixelHeight = Math.max(1, Math.round(resvg.height * scale));
  if (pixelWidth * pixelHeight > maxPixels) {
    throw new PngRenderError(
      'PIXEL_LIMIT_EXCEEDED',
      `输出像素 ${pixelWidth}x${pixelHeight}（${pixelWidth * pixelHeight} px）超过上限 ${maxPixels} px，请降低 --scale 或缩小图幅`,
      { width: pixelWidth, height: pixelHeight, maxPixels, scale },
    );
  }

  let rendered: ReturnType<Resvg['render']>;
  try {
    rendered = resvg.render();
  } catch (error) {
    throw new PngRenderError(
      'RASTER_FAILED',
      `SVG 栅格化失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const png = new Uint8Array(rendered.asPng());
  return {
    png,
    width: rendered.width,
    height: rendered.height,
    scale,
    byteLength: png.length,
    sha256: sha256Hex(png),
    background,
    fonts: {
      files: fonts.files,
      systemFonts: fonts.systemFonts,
      cjkAvailable: fonts.cjkAvailable,
      searchedDirs: fonts.searchedDirs,
    },
    diagnostics,
  };
}
