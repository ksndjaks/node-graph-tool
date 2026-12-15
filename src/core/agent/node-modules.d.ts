declare module 'node:buffer' {
  export class Buffer extends Uint8Array {
    static from(value: string, encoding?: string): Buffer;
    static from(value: Uint8Array | ArrayBuffer | readonly number[]): Buffer;
    static isBuffer(obj: unknown): obj is Buffer;
    static concat(list: readonly Uint8Array[]): Buffer;
    toString(encoding?: string): string;
  }
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string };
  export function randomUUID(): string;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  const cryptoDefault: {
    randomBytes: typeof randomBytes;
    randomUUID: typeof randomUUID;
    timingSafeEqual: typeof timingSafeEqual;
  };
  export default cryptoDefault;
}

declare module 'node:fs' {
  export function existsSync(filePath: string): boolean;
  export function readFileSync(filePath: string, encoding: 'utf8'): string;
  export function writeFileSync(
    filePath: string,
    data: string | Uint8Array,
    options?: { encoding?: string; mode?: number } | string,
  ): void;
  export function chmodSync(filePath: string, mode: number): void;
  export function unlinkSync(filePath: string): void;
  export function mkdirSync(dirPath: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function statSync(filePath: string): { mode: number };
  export function rmSync(targetPath: string, options?: { recursive?: boolean; force?: boolean }): void;
  const fsDefault: {
    existsSync: typeof existsSync;
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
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
    setHeader(name: string, value: string): void;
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
  const osDefault: { tmpdir: typeof tmpdir };
  export default osDefault;
}

declare module 'node:path' {
  export function resolve(...segments: string[]): string;
  export function join(...segments: string[]): string;
  export function dirname(p: string): string;
  const pathDefault: {
    resolve: typeof resolve;
    join: typeof join;
    dirname: typeof dirname;
  };
  export default pathDefault;
}

declare module 'node:process' {
  export const pid: number;
  export const argv: string[];
  export const env: Record<string, string | undefined>;
  export let exitCode: number | undefined;
  export function cwd(): string;
  export const stdout: { write(chunk: string): boolean };
  export const stderr: { write(chunk: string): boolean };
  const processDefault: {
    pid: number;
    argv: string[];
    env: Record<string, string | undefined>;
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
