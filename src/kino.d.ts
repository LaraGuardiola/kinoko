/// <reference lib="esnext" />

interface ImportMeta {
  /** This module's absolute directory path (Kino runtime). */
  readonly dir: string;
}

interface RequestInit {
  /** Kino fetch TLS options. */
  tls?: { rejectUnauthorized?: boolean };
}

declare module "*.html" {
  const html: string;
  export default html;
}

interface KinoFileSink {
    write(data: string | Uint8Array | ArrayBuffer): number;
    flush(): number | Promise<number>;
    end(): Promise<number>;
  }

  interface KinoFile {
    readonly name: string | number;
    readonly size: number;
    readonly type: string;
    readonly lastModified: number;
    exists(): Promise<boolean>;
    stat(): Promise<KinoStat>;
    text(): Promise<string>;
    json(): Promise<unknown>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
    arrayBuffer(): Promise<ArrayBuffer>;
    slice(start?: number, end?: number, type?: string): Pick<Blob, "type" | "text" | "arrayBuffer" | "bytes">;
    stream(): ReadableStream<Uint8Array>;
    writer(): KinoFileSink;
  }

  interface KinoSpawnStdin {
    write(data: string | Uint8Array | ArrayBuffer): number;
    flush(): number | Promise<number>;
    end(): Promise<void> | void;
  }

  type KinoStdioOption = "pipe" | "inherit" | "ignore" | Blob | Uint8Array | null;

  interface KinoSpawnOptions<
    In extends KinoStdioOption | undefined = KinoStdioOption | undefined,
    Out extends KinoStdioOption | undefined = KinoStdioOption | undefined,
    Err extends KinoStdioOption | undefined = KinoStdioOption | undefined,
  > {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdin?: In;
    stdout?: Out;
    stderr?: Err;
    signal?: AbortSignal;
    detached?: boolean;
  }

  interface KinoSubprocess<
    In = KinoSpawnStdin | number | undefined,
    Out = ReadableStream<Uint8Array> | number | undefined,
    Err = ReadableStream<Uint8Array> | number | undefined,
  > {
    readonly pid: number;
    readonly stdin: In;
    readonly stdout: Out;
    readonly stderr: Err;
    readonly exited: Promise<number>;
    readonly exitCode: number | null;
    readonly killed: boolean;
    kill(signal?: string | number): void;
  }

  interface KinoSyncSubprocess {
    readonly exitCode: number;
    readonly success: boolean;
    readonly stdout: Buffer;
    readonly stderr: Buffer;
  }

  interface KinoServerWebSocket<T = undefined> {
    data: T;
    readonly readyState: number;
    send(data: string | Uint8Array | ArrayBuffer, compress?: boolean): number;
    close(code?: number, reason?: string): void;
    ping(data?: string | Uint8Array): void;
    subscribe(topic: string): void;
    unsubscribe(topic: string): void;
    isSubscribed(topic: string): boolean;
    publish(topic: string, data: string | Uint8Array | ArrayBuffer): number;
  }

  interface KinoWebSocketHandler<T = undefined> {
    maxPayloadLength?: number;
    idleTimeout?: number;
    sendPings?: boolean;
    open?(ws: KinoServerWebSocket<T>): void | Promise<void>;
    message(ws: KinoServerWebSocket<T>, message: string | Buffer): void | Promise<void>;
    close?(ws: KinoServerWebSocket<T>, code: number, reason: string): void | Promise<void>;
    drain?(ws: KinoServerWebSocket<T>): void;
  }

  interface KinoServer<T = undefined> {
    readonly hostname: string;
    readonly port: number;
    readonly url: URL;
    readonly id: number;
    upgrade(req: Request, options?: { data?: T; headers?: HeadersInit }): boolean;
    publish(topic: string, data: string | Uint8Array | ArrayBuffer): number;
    stop(closeActiveConnections?: boolean): void | Promise<void>;
  }

  interface KinoServeOptions<T = undefined> {
    hostname?: string;
    port?: number;
    reusePort?: boolean;
    development?: boolean;
    tls?: { cert: string; key: string };
    routes?: Record<string, Response | string | Uint8Array | object>;
    fetch(this: KinoServer<T>, req: Request, server: KinoServer<T>): Response | undefined | Promise<Response | undefined>;
    error?(error: Error): Response | Promise<Response>;
    websocket?: KinoWebSocketHandler<T>;
  }

  interface KinoSocket<T = undefined> {
    data: T;
    write(data: string | Uint8Array | ArrayBuffer): number;
    flush(): void;
    end(): void;
  }

  interface KinoSocketHandler<T = undefined> {
    open?(socket: KinoSocket<T>): void;
    data?(socket: KinoSocket<T>, data: Buffer): void;
    close?(socket: KinoSocket<T>): void;
    error?(socket: KinoSocket<T>, error: Error): void;
    drain?(socket: KinoSocket<T>): void;
  }

  interface KinoUnixListener {
    readonly unix: string;
    stop(closeActiveConnections?: boolean): void;
  }

  interface KinoImageMetadata {
    width: number;
    height: number;
  }

  interface KinoImageEncoder {
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
  }

  interface KinoImage {
    metadata(): Promise<KinoImageMetadata>;
    resize(width: number, height: number): KinoImage;
    png(): KinoImageEncoder;
  }

  interface KinoGlobScanOptions {
    cwd?: string;
    dot?: boolean;
    onlyFiles?: boolean;
    absolute?: boolean;
  }

  interface KinoGlob {
    match(input: string): boolean;
    scan(options?: string | KinoGlobScanOptions): AsyncIterableIterator<string>;
    scanSync(options?: string | KinoGlobScanOptions): IterableIterator<string>;
  }

  interface KinoCryptoHasher {
    update(data: string | Uint8Array | ArrayBuffer): this;
    digest(encoding: "hex" | "base64"): string;
    digest(): Uint8Array<ArrayBuffer>;
  }

  interface KinoStat {
    size: number;
    mtimeMs: number;
    atimeMs: number;
    ctimeMs: number;
    birthtimeMs: number;
    mode: number;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    isSocket(): boolean;
  }

  interface KinoFs {
    readText(path: string): Promise<string>;
    readBytes(path: string): Promise<Uint8Array<ArrayBuffer>>;
    write(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
    writeAtomic(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
    append(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
    stat(path: string): Promise<KinoStat>;
    readdir(path: string): Promise<string[]>;
    mkdir(path: string, recursive?: boolean): Promise<void>;
    rm(path: string, recursive?: boolean, force?: boolean): Promise<void>;
    unlink(path: string): Promise<void>;
    rename(oldPath: string, newPath: string): Promise<void>;
    copyFile(src: string, dest: string): Promise<void>;
    readTextSync(path: string): string;
    readBytesSync(path: string): Uint8Array<ArrayBuffer>;
    writeSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
    writeAtomicSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
    appendSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
    existsSync(path: string): boolean;
    statSync(path: string): KinoStat;
    readdirSync(path: string): string[];
    mkdirSync(path: string, recursive?: boolean): void;
    rmSync(path: string, recursive?: boolean, force?: boolean): void;
    unlinkSync(path: string): void;
    renameSync(oldPath: string, newPath: string): void;
    copyFileSync(src: string, dest: string): void;
    readManyText(paths: string[]): string[];
    readManyBytes(paths: string[]): Uint8Array<ArrayBuffer>[];
    walkSync(dir: string, opts?: { ignore?: string[]; extensions?: string[] }): string[];
  }

  interface KinoBuildOptions {
    entrypoints: string[];
    outfile: string;
    minify?: boolean;
    compile?: boolean;
    compatBun?: boolean;
  }

  interface KinoBuildResult {
    success: boolean;
    outfile: string;
    modules: number;
    bytes: number;
    ms: number;
  }

  type KinoStdinResult<T> = T extends "pipe" ? KinoSpawnStdin : undefined;
  type KinoStdioReadable<T> = T extends "pipe" ? ReadableStream<Uint8Array> : undefined;

  declare namespace Kino {
    const version: string;
    const argv: string[];
    const env: Record<string, string | undefined>;
    const main: string;
    const workerId: number;
    const workerCount: number;
    const fs: KinoFs;

    type Subprocess<
      In extends KinoStdioOption | undefined = KinoStdioOption | undefined,
      Out extends KinoStdioOption | undefined = KinoStdioOption | undefined,
      Err extends KinoStdioOption | undefined = KinoStdioOption | undefined,
    > = KinoSubprocess<KinoStdinResult<In>, KinoStdioReadable<Out>, KinoStdioReadable<Err>>;

    function file(pathOrFd: string | number | URL): KinoFile;
    function write(
      dest: string | URL | KinoFile,
      data: string | Uint8Array | ArrayBuffer | Blob | Response,
    ): Promise<number>;

    function serve<T = undefined>(options: KinoServeOptions<T>): KinoServer<T>;
    function listen<T = undefined>(options: {
      unix: string;
      socket: KinoSocketHandler<T>;
    }): KinoUnixListener;
    function connect<T = undefined>(options: {
      unix: string;
      socket: KinoSocketHandler<T>;
    }): Promise<KinoSocket<T>>;

    function spawn(
      cmd: string[],
      options: KinoSpawnOptions<"pipe", "pipe", "pipe">,
    ): KinoSubprocess<KinoSpawnStdin, ReadableStream<Uint8Array>, ReadableStream<Uint8Array>>;
    function spawn(
      cmd: string[],
      options: KinoSpawnOptions<"pipe", "pipe", "ignore" | "inherit" | undefined>,
    ): KinoSubprocess<KinoSpawnStdin, ReadableStream<Uint8Array>, undefined>;
    function spawn(
      cmd: string[],
      options: KinoSpawnOptions<"ignore" | "inherit" | Blob | Uint8Array | undefined, "pipe", "pipe">,
    ): KinoSubprocess<undefined, ReadableStream<Uint8Array>, ReadableStream<Uint8Array>>;
    function spawn(
      cmd: string[],
      options: KinoSpawnOptions<"ignore" | "inherit" | Blob | Uint8Array | undefined, "pipe", "ignore" | "inherit" | undefined>,
    ): KinoSubprocess<undefined, ReadableStream<Uint8Array>, undefined>;
    function spawn(
      cmd: string[],
      options?: KinoSpawnOptions,
    ): KinoSubprocess<KinoSpawnStdin | undefined, ReadableStream<Uint8Array> | undefined, ReadableStream<Uint8Array> | undefined>;

    function spawnSync(cmd: string[], options?: KinoSpawnOptions): KinoSyncSubprocess;

    function which(command: string): string | null;
    function hash(input: string | Uint8Array | ArrayBuffer): number | bigint;
    function sleep(ms: number): Promise<void>;
    function nanoseconds(): number;
    function build(options: KinoBuildOptions): KinoBuildResult;

    const Glob: {
      new (pattern: string): KinoGlob;
    };
    const CryptoHasher: {
      new (algorithm: string, key?: string | Uint8Array): KinoCryptoHasher;
    };
    const Image: {
      new (input: Uint8Array | ArrayBuffer | Buffer): KinoImage;
    };
  }

  declare module "kino:code" {
    export interface CodeGrepMatch {
      file: string;
      line: number;
      column: number;
      text: string;
    }
    export interface CodeGrepResult {
      matches: CodeGrepMatch[];
      filesScanned: number;
      elapsedMs: number;
    }
    export interface CodeFileSymbols {
      file: string;
      functions: string[];
      classes: string[];
      interfaces: string[];
      types: string[];
      enums: string[];
      variables?: string[];
      exports: string[];
      imports: string[];
    }
    export interface CodeSymbolsResult {
      files: CodeFileSymbols[];
      filesParsed: number;
      elapsedMs: number;
    }
    export function grep(
      pattern: string,
      rootDir?: string,
      options?: { ignoreCase?: boolean; literal?: boolean; extensions?: string[]; maxResults?: number },
    ): CodeGrepResult;
    export function symbols(pathOrDir: string): CodeSymbolsResult;
    export function patch(filePath: string, symbolName: string, newCode: string): { ok: boolean; file: string; symbol: string; oldBytes: number; newBytes: number };
    const codeDefault: { grep: typeof grep; symbols: typeof symbols; patch: typeof patch };
    export default codeDefault;
  }

  declare module "kino:test" {
    export type TestFn = () => void | Promise<void>;
    export interface Matchers<T = unknown> {
      not: Matchers<T>;
      resolves: Matchers<Awaited<T>>;
      rejects: Matchers<unknown>;
      toBe(expected: unknown): void;
      toEqual(expected: unknown): void;
      toMatchObject(expected: unknown): void;
      toContain(expected: unknown): void;
      toHaveLength(expected: number): void;
      toHaveProperty(key: string | number | readonly (string | number)[], value?: unknown): void;
      toMatch(expected: string | RegExp): void;
      toStartWith(expected: string): void;
      toEndWith(expected: string): void;
      toBeUndefined(): void;
      toBeDefined(): void;
      toBeNull(): void;
      toBeTruthy(): void;
      toBeFalsy(): void;
      toBeGreaterThan(expected: number): void;
      toBeGreaterThanOrEqual(expected: number): void;
      toBeLessThan(expected: number): void;
      toBeLessThanOrEqual(expected: number): void;
      toBeCloseTo(expected: number, digits?: number): void;
      toBeInstanceOf(expected: unknown): void;
      toThrow(expected?: string | RegExp): void;
    }
    export interface Expect {
      <T = unknown>(value: T): Matchers<T>;
      objectContaining(value: Record<string, unknown>): unknown;
      stringMatching(pattern: string | RegExp): unknown;
      arrayContaining(values: readonly unknown[]): unknown;
      any(constructor: unknown): unknown;
    }
    export const expect: Expect;
    export interface DescribeFunction {
      (name: string, fn: () => void): void;
      skip(name: string, fn: () => void): void;
      only(name: string, fn: () => void): void;
      skipIf(condition: boolean): DescribeFunction;
      if(condition: boolean): DescribeFunction;
      each(cases: readonly unknown[]): (name: string, fn: (...args: never[]) => void) => void;
    }
    export interface TestFunction {
      (name: string, fn: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
      skip(name: string, fn?: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
      only(name: string, fn: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
      todo(name: string): void;
      skipIf(condition: boolean): TestFunction;
      if(condition: boolean): TestFunction;
      each(cases: readonly unknown[]): (name: string, fn: (...args: never[]) => void | Promise<void>, timeoutOrOpts?: number | { timeout?: number }) => void;
    }
    export const describe: DescribeFunction;
    export const test: TestFunction;
    export const it: TestFunction;
    export function beforeAll(fn: TestFn): void;
    export function afterAll(fn: TestFn): void;
    export function beforeEach(fn: TestFn): void;
    export function afterEach(fn: TestFn): void;
  }
