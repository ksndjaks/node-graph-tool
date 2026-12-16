declare module 'node:buffer' {
  export class Buffer extends Uint8Array {
    static from(value: string, encoding?: string): Buffer;
    static from(value: Uint8Array | ArrayBuffer | readonly number[]): Buffer;
    static alloc(size: number): Buffer;
    static isBuffer(obj: unknown): obj is Buffer;
    static concat(list: readonly Uint8Array[]): Buffer;
    toString(encoding?: string): string;
  }
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: 'hex'): string;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: string): Hash;
  export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string };
  export function randomUUID(): string;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  const cryptoDefault: {
    createHash: typeof createHash;
    randomBytes: typeof randomBytes;
    randomUUID: typeof randomUUID;
    timingSafeEqual: typeof timingSafeEqual;
  };
  export default cryptoDefault;
}

declare module 'node:fs' {
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface Stats {
    mode: number;
    size: number;
    mtimeMs: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export function existsSync(filePath: string): boolean;
  export function readFileSync(filePath: string): Uint8Array;
  export function readFileSync(filePath: string, encoding: 'utf8'): string;
  export function readFileSync(fd: number, encoding: 'utf8'): string;
  export function readdirSync(dirPath: string): string[];
  export function readdirSync(dirPath: string, options: { withFileTypes: true }): Dirent[];
  export function writeFileSync(
    filePath: string,
    data: string | Uint8Array,
    options?: { encoding?: string; mode?: number } | string,
  ): void;
  export function openSync(filePath: string, flags: string | number, mode?: number): number;
  export function closeSync(fd: number): void;
  export function writeSync(fd: number, buffer: Uint8Array, offset?: number, length?: number, position?: number): number;
  export function fsyncSync(fd: number): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function realpathSync(filePath: string): string;
  export function lstatSync(filePath: string): Stats;
  export function symlinkSync(target: string, linkPath: string, type?: string): void;
  export function readlinkSync(linkPath: string): string;
  export function copyFileSync(source: string, target: string): void;
  export function chmodSync(filePath: string, mode: number): void;
  export function unlinkSync(filePath: string): void;
  export function mkdirSync(dirPath: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function statSync(filePath: string): Stats;
  export function rmSync(targetPath: string, options?: { recursive?: boolean; force?: boolean }): void;
  const fsDefault: {
    existsSync: typeof existsSync;
    readFileSync: typeof readFileSync;
    readdirSync: typeof readdirSync;
    writeFileSync: typeof writeFileSync;
    openSync: typeof openSync;
    closeSync: typeof closeSync;
    writeSync: typeof writeSync;
    fsyncSync: typeof fsyncSync;
    renameSync: typeof renameSync;
    realpathSync: typeof realpathSync;
    lstatSync: typeof lstatSync;
    symlinkSync: typeof symlinkSync;
    readlinkSync: typeof readlinkSync;
    copyFileSync: typeof copyFileSync;
    chmodSync: typeof chmodSync;
    unlinkSync: typeof unlinkSync;
    mkdirSync: typeof mkdirSync;
    mkdtempSync: typeof mkdtempSync;
    statSync: typeof statSync;
    rmSync: typeof rmSync;
  };
  export default fsDefault;
}

declare module 'node:http' {
  export interface IncomingHttpHeaders {
    host?: string;
    origin?: string;
    authorization?: string;
    [key: string]: string | string[] | undefined;
  }

  export interface IncomingMessage extends AsyncIterable<Uint8Array | string> {
    url?: string;
    method?: string;
    headers: IncomingHttpHeaders;
    socket?: { remoteAddress?: string };
    once(event: string, listener: (...args: unknown[]) => void): this;
  }

  export interface ServerResponse {
    statusCode: number;
    setHeader(name: string, value: string | number | readonly string[]): void;
    writeHead(statusCode: number, headers?: Record<string, string | number | readonly string[]>): this;
    end(chunk?: string | Uint8Array): void;
  }

  export interface Server {
    listen(port: number, host?: string, cb?: () => void): this;
    address(): { address: string; port: number } | string | null;
    close(cb?: (err?: Error) => void): this;
  }

  export function createServer(
    requestListener: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;

  const httpDefault: {
    createServer: typeof createServer;
  };
  export default httpDefault;
}

declare module 'node:os' {
  export function tmpdir(): string;
  export function homedir(): string;
  export function platform(): string;
  const osDefault: { tmpdir: typeof tmpdir; homedir: typeof homedir; platform: typeof platform };
  export default osDefault;
}

declare module 'node:path' {
  export function resolve(...segments: string[]): string;
  export function join(...segments: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string, suffix?: string): string;
  export function extname(p: string): string;
  export function isAbsolute(p: string): boolean;
  export function relative(from: string, to: string): string;
  export const sep: string;
  export const delimiter: string;
  const pathDefault: {
    resolve: typeof resolve;
    join: typeof join;
    dirname: typeof dirname;
    basename: typeof basename;
    extname: typeof extname;
    isAbsolute: typeof isAbsolute;
    relative: typeof relative;
    sep: string;
    delimiter: string;
  };
  export default pathDefault;
}

declare module 'node:process' {
  export interface StdinStream {
    destroyed: boolean;
    readableEnded: boolean;
    setEncoding(encoding: string): void;
    on(event: 'data', listener: (chunk: string) => void): void;
    on(event: 'end', listener: () => void): void;
    on(event: 'error', listener: (error: Error) => void): void;
    resume(): void;
  }
  export const stdin: StdinStream;
  export const pid: number;
  export const argv: string[];
  export const env: Record<string, string | undefined>;
  export const platform: string;
  export const execPath: string;
  export let exitCode: number | undefined;
  export function cwd(): string;
  export const stdout: { write(chunk: string): boolean };
  export const stderr: { write(chunk: string): boolean };
  const processDefault: {
    stdin: typeof stdin;
    pid: number;
    argv: string[];
    env: Record<string, string | undefined>;
    platform: string;
    execPath: string;
    exitCode: number | undefined;
    cwd: typeof cwd;
    stdout: typeof stdout;
    stderr: typeof stderr;
  };
  export default processDefault;
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}

declare module 'node:child_process' {
  export interface ChildProcess {
    pid?: number;
    exitCode: number | null;
    kill(signal?: string): boolean;
    on(event: 'error', listener: (error: Error) => void): this;
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): this;
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): this;
    stdin: {
      write(chunk: string | Uint8Array): boolean;
      end(chunk?: string): void;
      on(event: 'error', listener: (error: Error) => void): void;
    } | null;
    stdout: { on(event: 'data', listener: (chunk: Uint8Array) => void): void } | null;
    stderr: { on(event: 'data', listener: (chunk: Uint8Array) => void): void } | null;
  }
  export function spawn(
    command: string,
    args?: readonly string[],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdio?: 'ignore' | 'inherit' | 'pipe' | Array<'ignore' | 'inherit' | 'pipe'>;
    },
  ): ChildProcess;
}

// @resvg/resvg-js 的声明依赖全局 Buffer（本仓库未安装 @types/node），这里补齐最小可用声明。
declare interface Buffer extends Uint8Array {
  toString(encoding?: string): string;
}
declare const Buffer: {
  from(value: string, encoding?: string): Buffer;
  from(value: Uint8Array | ArrayBuffer | readonly number[]): Buffer;
  alloc(size: number): Buffer;
  isBuffer(obj: unknown): obj is Buffer;
  concat(list: readonly Uint8Array[]): Buffer;
};
