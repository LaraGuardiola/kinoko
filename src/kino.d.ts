/// <reference lib="esnext" />

/**
 * Official TypeScript type definitions for the **Kino** & **Mycelium** runtimes.
 *
 * Covers:
 * - `import.meta` (`dir`, `path`, `file`, `url`, `main`) & `fetch()` TLS options
 * - Asset module imports (`*.html`, `*.svg`, `*.txt`, `*.css`, `*.md`, `*.json`)
 * - Global `Kino` namespace (HTTP/WS server, TCP/UDP/Unix sockets, FS, spawn, build, Glob, CryptoHasher, Image, Database, pq)
 * - Global `Mycelium` namespace (`gc`, `memory`, `serve`, `env`, `args`, `version`, `workerId`, `workerCount`)
 * - Built-in modules: `kino:db`, `kino:sqlite`, `bun:sqlite`, `kino:pq`, `kino:code`, `kino:test`, `bun:test`
 *
 * @see https://github.com/kino-runtime/kino
 */

// =============================================================================
// 1. Module Metadata, Fetch Extensions & Asset Imports
// =============================================================================

interface ImportMeta {
  /**
   * Absolute path to the directory containing the current module.
   *
   * @example
   * ```ts
   * const configPath = `${import.meta.dir}/config.json`;
   * ```
   */
  readonly dir: string;

  /**
   * Absolute file path of the current module.
   *
   * @example
   * ```ts
   * console.log(import.meta.path); // "/app/src/index.ts"
   * ```
   */
  readonly path: string;

  /**
   * Base file name (including extension) of the current module.
   *
   * @example
   * ```ts
   * console.log(import.meta.file); // "index.ts"
   * ```
   */
  readonly file: string;

  /**
   * `file://` URL of the current module.
   *
   * @example
   * ```ts
   * const assetUrl = new URL("./logo.svg", import.meta.url);
   * ```
   */
  url: string;

  /**
   * `true` when this module is the entry-point script executed by `kino run` or `mycelium`.
   *
   * @example
   * ```ts
   * if (import.meta.main) {
   *   main();
   * }
   * ```
   */
  main: boolean;
}

interface RequestInit {
  /**
   * Kino TLS configuration for `fetch()` requests (powered by `rustls`, TLS 1.2/1.3).
   *
   * @example
   * ```ts
   * const res = await fetch("https://127.0.0.1:8443/health", {
   *   tls: { rejectUnauthorized: false },
   * });
   * ```
   */
  tls?: {
    /**
     * When `false`, disables TLS certificate verification (useful for local self-signed certs).
     * @default true
     */
    rejectUnauthorized?: boolean;
  };
}

/**
 * Options passed to the global `new WebSocket(url, options)` client constructor.
 *
 * Supports `ws://` and `wss://` (TLS 1.2/1.3 via `rustls`), custom handshake headers,
 * subprotocol negotiation, and self-signed certificate opt-out for local development/testing.
 *
 * @example
 * ```ts
 * const ws = new WebSocket("wss://127.0.0.1:8443/chat", {
 *   protocols: ["chat.v1"],
 *   headers: { authorization: "Bearer token" },
 *   tls: { rejectUnauthorized: false },
 * });
 * ```
 */
interface KinoWebSocketClientOptions {
  /** Requested WebSocket subprotocol(s) sent via `Sec-WebSocket-Protocol`. */
  protocols?: string | string[];
  /** Custom HTTP headers sent during the WebSocket upgrade handshake. */
  headers?: Record<string, string>;
  /**
   * TLS configuration for `wss://` connections (powered by `rustls`, TLS 1.2/1.3).
   */
  tls?: {
    /**
     * When `false`, skips TLS certificate verification (useful for self-signed dev certs).
     * @default true
     */
    rejectUnauthorized?: boolean;
  };
}

/**
 * Fallback WebSocket client surface used when neither TypeScript's `DOM` lib nor
 * `@types/node` globals are loaded.
 */
interface KinoWebSocketBase {
  /** Resolved `ws://` or `wss://` endpoint URL. */
  readonly url: string;
  /** Connection state: `0` CONNECTING, `1` OPEN, `2` CLOSING, `3` CLOSED. */
  readonly readyState: number;
  /** Negotiated subprotocol selected by the server (or `""`). */
  readonly protocol: string;
  /** Negotiated WebSocket extensions (or `""`). */
  readonly extensions: string;
  /** Number of bytes queued by `send()` not yet written to the socket. */
  readonly bufferedAmount: number;
  /** Binary payload representation for incoming frames (`"blob"` or `"arraybuffer"`). */
  binaryType: "blob" | "arraybuffer";
  /** Ready state constant: handshake in progress (`0`). */
  readonly CONNECTING: 0;
  /** Ready state constant: connection open and ready (`1`). */
  readonly OPEN: 1;
  /** Ready state constant: close handshake in progress (`2`). */
  readonly CLOSING: 2;
  /** Ready state constant: connection closed (`3`). */
  readonly CLOSED: 3;
  /** Invoked when the WebSocket handshake completes and the connection opens. */
  onopen: ((ev: any) => any) | null;
  /** Invoked when a text or binary message arrives from the server. */
  onmessage: ((ev: { data: any }) => any) | null;
  /** Invoked when the connection closes. */
  onclose: ((ev: { code: number; reason: string; wasClean: boolean }) => any) | null;
  /** Invoked when a connection or protocol error occurs. */
  onerror: ((ev: any) => any) | null;

  /**
   * Send a UTF-8 text or binary WebSocket frame to the server.
   *
   * @param data - Message payload.
   */
  send(data: string | ArrayBufferLike | ArrayBufferView): void;

  /**
   * Initiate a WebSocket close handshake.
   *
   * @param code - Optional WebSocket close code (default `1000`).
   * @param reason - Optional UTF-8 close reason.
   */
  close(code?: number, reason?: string): void;

  /** Register an event listener (`"open"`, `"message"`, `"close"`, `"error"`, `"pong"`). */
  addEventListener(type: string, listener: (...args: any[]) => void, options?: any): void;
  /** Remove a previously registered event listener. */
  removeEventListener(type: string, listener: (...args: any[]) => void, options?: any): void;
}

type _KinoWebSocketFallback = typeof globalThis extends { onmessage: any }
  ? {}
  : typeof globalThis extends { process: any }
    ? {}
    : KinoWebSocketBase;

/**
 * Kino RFC 6455 WebSocket client instance (supports `ws://` and `wss://` via `rustls`).
 *
 * Augments standard DOM / Node `WebSocket` without conflicting when either library is active.
 */
interface WebSocket extends _KinoWebSocketFallback {
  /**
   * Send a WebSocket ping control frame (RFC 6455 opcode `0x9`).
   *
   * @param data - Optional application payload (up to 125 bytes).
   */
  ping(data?: string | Uint8Array | ArrayBuffer | ArrayBufferView): void;
}

/** Augments Node/undici `WebSocketInit` with Kino's `tls` option when `@types/node` is active. */
interface WebSocketInit {
  /** TLS configuration for `wss://` connections (powered by `rustls`, TLS 1.2/1.3). */
  tls?: {
    /**
     * When `false`, skips TLS certificate verification (useful for self-signed dev certs).
     * @default true
     */
    rejectUnauthorized?: boolean;
  };
}

/**
 * Global RFC 6455 `WebSocket` client constructor supporting `ws://` and `wss://` (`rustls`).
 *
 * @example
 * ```ts
 * const ws = new WebSocket("wss://127.0.0.1:8443/ws", {
 *   tls: { rejectUnauthorized: false },
 * });
 * ws.onopen = () => {
 *   ws.ping("keepalive");
 *   ws.send("hello");
 * };
 * ```
 */
declare var WebSocket: typeof globalThis extends { onmessage: any; WebSocket: infer T }
  ? T
  : typeof globalThis extends { process: any }
    ? {
        prototype: WebSocket;
        new (
          url: string | URL,
          protocols?: string | string[] | WebSocketInit,
        ): WebSocket;
        readonly CLOSED: number;
        readonly CLOSING: number;
        readonly CONNECTING: number;
        readonly OPEN: number;
      }
    : {
        prototype: WebSocket;
        new (
          url: string | URL,
          protocolsOrOptions?: string | string[] | KinoWebSocketClientOptions,
        ): WebSocket;
        readonly CONNECTING: 0;
        readonly OPEN: 1;
        readonly CLOSING: 2;
        readonly CLOSED: 3;
      };

/**
 * Bundled or imported HTML asset as a UTF-8 string.
 *
 * @example
 * ```ts
 * import html from "./index.html";
 * return new Response(html, { headers: { "content-type": "text/html" } });
 * ```
 */
declare module "*.html" {
  const html: string;
  export default html;
}

/**
 * Bundled or imported SVG asset as a UTF-8 string.
 *
 * @example
 * ```ts
 * import logoSvg from "./logo.svg";
 * ```
 */
declare module "*.svg" {
  const svg: string;
  export default svg;
}

/**
 * Bundled or imported plain-text asset as a UTF-8 string.
 *
 * @example
 * ```ts
 * import banner from "./banner.txt";
 * ```
 */
declare module "*.txt" {
  const text: string;
  export default text;
}

/**
 * Bundled or imported CSS stylesheet as a UTF-8 string.
 *
 * @example
 * ```ts
 * import styles from "./app.css";
 * ```
 */
declare module "*.css" {
  const css: string;
  export default css;
}

/**
 * Bundled or imported Markdown document as a UTF-8 string.
 *
 * @example
 * ```ts
 * import readme from "./README.md";
 * ```
 */
declare module "*.md" {
  const markdown: string;
  export default markdown;
}

/**
 * Imported JSON document fallback declaration.
 *
 * @example
 * ```ts
 * import data from "./data.json";
 * ```
 */
declare module "*.json" {
  const data: unknown;
  export default data;
}

// =============================================================================
// 2. Supporting Kino Interfaces
// =============================================================================

/**
 * Buffered writable sink returned by {@link KinoFile.writer} for incremental file writes.
 *
 * @example
 * ```ts
 * const sink = Kino.file("app.log").writer();
 * sink.write("line 1\n");
 * sink.write("line 2\n");
 * await sink.end();
 * ```
 */
interface KinoFileSink {
  /**
   * Append a string or binary chunk to the file sink buffer.
   *
   * @param data - UTF-8 string or binary bytes to write.
   * @returns Number of bytes written.
   */
  write(data: string | Uint8Array | ArrayBuffer): number;

  /**
   * Flush any buffered bytes to the underlying file descriptor.
   *
   * @returns Number of bytes flushed.
   */
  flush(): number | Promise<number>;

  /**
   * Flush remaining buffered bytes and close the file handle.
   *
   * @returns Total bytes flushed/written on close.
   */
  end(): Promise<number>;
}

/**
 * File metadata returned by {@link KinoFile.stat}, {@link KinoFs.stat}, and {@link KinoFs.statSync}.
 */
interface KinoStat {
  /** File size in bytes. */
  readonly size: number;
  /** Last modification time in milliseconds since the Unix epoch. */
  readonly mtimeMs: number;
  /** Last access time in milliseconds since the Unix epoch. */
  readonly atimeMs: number;
  /** Last status-change time in milliseconds since the Unix epoch. */
  readonly ctimeMs: number;
  /** Creation (birth) time in milliseconds since the Unix epoch. */
  readonly birthtimeMs: number;
  /** Last modification timestamp as a `Date` (when available). */
  readonly mtime?: Date;
  /** POSIX file mode bitfield. */
  readonly mode: number;
  /** Returns `true` if the entry is a regular file. */
  isFile(): boolean;
  /** Returns `true` if the entry is a directory. */
  isDirectory(): boolean;
  /** Returns `true` if the entry is a symbolic link. */
  isSymbolicLink(): boolean;
  /** Returns `true` if the entry is a Unix domain socket. */
  isSocket(): boolean;
}

/**
 * Lazy handle to a file on disk or an open file descriptor, created via {@link Kino.file}.
 *
 * @example
 * ```ts
 * const file = Kino.file("./config.json");
 * if (await file.exists()) {
 *   const cfg = await file.json();
 * }
 * ```
 */
interface KinoFile extends Blob {
  /** File path string or numeric file descriptor backing this handle. */
  readonly name: string | number;
  /** File size in bytes (`0` if the file does not exist). */
  readonly size: number;
  /** Inferred MIME content type based on file extension. */
  readonly type: string;
  /** Last modified timestamp in milliseconds since the Unix epoch. */
  readonly lastModified: number;

  /**
   * Check whether the file exists on disk.
   *
   * @returns Resolves to `true` if the file exists.
   */
  exists(): Promise<boolean>;

  /**
   * Retrieve POSIX file statistics for this handle.
   *
   * @returns Resolves to a {@link KinoStat} object.
   */
  stat(): Promise<KinoStat>;

  /**
   * Read the entire file as a UTF-8 string.
   *
   * @returns Resolves to the decoded text content.
   */
  text(): Promise<string>;

  /**
   * Read and parse the file as JSON.
   *
   * @returns Resolves to the parsed JSON value.
   */
  json(): Promise<unknown>;

  /**
   * Read the entire file as a `Uint8Array`.
   *
   * @returns Resolves to the raw file bytes.
   */
  bytes(): Promise<Uint8Array<ArrayBuffer>>;

  /**
   * Read the entire file into an `ArrayBuffer`.
   *
   * @returns Resolves to a new `ArrayBuffer` containing the file contents.
   */
  arrayBuffer(): Promise<ArrayBuffer>;

  /**
   * Create a lazy byte-range slice of the file.
   *
   * @param start - Inclusive start byte offset (default `0`).
   * @param end - Exclusive end byte offset (default `size`).
   * @param type - Optional MIME type override for the returned slice.
   * @returns A `Blob` slice supporting `.size`, `.type`, `.text()`, `.arrayBuffer()`, `.bytes()`, `.stream()`, and `.slice()`.
   */
  slice(start?: number, end?: number, type?: string): Blob;

  /**
   * Open a web `ReadableStream<Uint8Array<ArrayBuffer>>` over the file's contents.
   *
   * @returns A readable byte stream of the file.
   */
  stream(): ReadableStream<Uint8Array<ArrayBuffer>>;

  /**
   * Open a buffered writable sink for this file or file descriptor.
   *
   * @returns A {@link KinoFileSink} instance.
   */
  writer(): KinoFileSink;
}

/**
 * Writable standard input pipe attached to a spawned subprocess when `stdin: "pipe"`.
 */
interface KinoSpawnStdin {
  /**
   * Write a chunk of data to the child process's stdin pipe.
   *
   * @param data - String or binary bytes to write.
   * @returns Number of bytes written.
   */
  write(data: string | Uint8Array | ArrayBuffer): number;

  /**
   * Flush buffered writes to the child process's stdin pipe.
   */
  flush(): number | Promise<number>;

  /**
   * Close the stdin pipe (sending EOF to the child process), optionally writing a final chunk.
   *
   * @param data - Optional final chunk to write before closing.
   */
  end(data?: string | Uint8Array | ArrayBuffer): Promise<void> | void;
}

/** Standard I/O redirection mode or initial stdin payload for {@link Kino.spawn} and {@link Kino.spawnSync}. */
type KinoStdioOption = "pipe" | "inherit" | "ignore" | Blob | Uint8Array | null;

/**
 * Options for spawning a child process via {@link Kino.spawn} or {@link Kino.spawnSync}.
 */
interface KinoSpawnOptions<
  In extends KinoStdioOption | undefined = KinoStdioOption | undefined,
  Out extends KinoStdioOption | undefined = KinoStdioOption | undefined,
  Err extends KinoStdioOption | undefined = KinoStdioOption | undefined,
> {
  /** Command and arguments when using the single-object form `Kino.spawn({ cmd: [...] })`. */
  cmd?: string[];
  /** Working directory for the spawned process. */
  cwd?: string;
  /** Environment variables for the child process (replaces inherited environment when set). */
  env?: Record<string, string | undefined>;
  /** Standard input mode (`"pipe"`, `"inherit"`, `"ignore"`, or initial bytes). Default: `"ignore"`. */
  stdin?: In;
  /** Standard output mode (`"pipe"`, `"inherit"`, `"ignore"`). Default: `"pipe"`. */
  stdout?: Out;
  /** Standard error mode (`"pipe"`, `"inherit"`, `"ignore"`). Default: `"pipe"`. */
  stderr?: Err;
  /** `AbortSignal` that terminates the child process with `SIGTERM` when aborted. */
  signal?: AbortSignal;
  /** Spawn the child in a new session/process group detached from the parent. */
  detached?: boolean;
  /** Optional callback invoked when the child process exits. */
  onExit?(proc: KinoSubprocess, exitCode: number, signalCode: number | null, error: Error | null): void;
}

/**
 * Handle to an asynchronous child process spawned via {@link Kino.spawn}.
 */
interface KinoSubprocess<
  In = KinoSpawnStdin | number | undefined,
  Out = ReadableStream<Uint8Array> | number | undefined,
  Err = ReadableStream<Uint8Array> | number | undefined,
> {
  /** OS process ID of the spawned child. */
  readonly pid: number;
  /** Writable stdin pipe when `stdin: "pipe"`, otherwise `undefined`. */
  readonly stdin: In;
  /** Readable stdout stream when `stdout: "pipe"`, otherwise `undefined` or `null`. */
  readonly stdout: Out;
  /** Readable stderr stream when `stderr: "pipe"`, otherwise `undefined` or `null`. */
  readonly stderr: Err;
  /** Promise that resolves with the child process exit code once terminated. */
  readonly exited: Promise<number>;
  /** Exit code of the child process, or `null` if it is still running. */
  readonly exitCode: number | null;
  /** `true` after {@link kill} has been called on this handle. */
  readonly killed: boolean;

  /**
   * Send a signal to the child process.
   *
   * @param signal - POSIX signal name (e.g. `"SIGTERM"`, `"SIGKILL"`, `"SIGINT"`) or numeric signal. Default: `"SIGTERM"`.
   */
  kill(signal?: string | number): void;
}

/**
 * Result returned by synchronous subprocess execution via {@link Kino.spawnSync}.
 */
interface KinoSyncSubprocess {
  /** Numeric exit status returned by the process (`-1` if terminated by signal). */
  readonly exitCode: number;
  /** `true` when `exitCode === 0`. */
  readonly success: boolean;
  /** Captured standard output bytes. */
  readonly stdout: Buffer;
  /** Captured standard error bytes. */
  readonly stderr: Buffer;
}

/**
 * Server-side RFC 6455 WebSocket connection passed to {@link KinoWebSocketHandler} callbacks.
 *
 * Supports text/binary frames, control pings, typed per-connection `data`, and
 * zero-copy topic pub/sub (`subscribe`, `unsubscribe`, `isSubscribed`, `publish`)
 * across both `ws://` and `wss://` (`rustls`) listeners.
 *
 * @example
 * ```ts
 * websocket: {
 *   open(ws) {
 *     ws.subscribe("room:general");
 *     ws.send(JSON.stringify({ joined: ws.data.userId }));
 *   },
 *   message(ws, msg) {
 *     ws.publish("room:general", msg);
 *   },
 * }
 * ```
 */
interface KinoServerWebSocket<T = undefined> {
  /**
   * Custom per-connection state supplied to {@link KinoServer.upgrade}.
   *
   * @example
   * ```ts
   * // Inside fetch: server.upgrade(req, { data: { userId: "u_1" } })
   * console.log(ws.data.userId);
   * ```
   */
  data: T;
  /**
   * Current RFC 6455 WebSocket connection state (`0` = CONNECTING, `1` = OPEN, `2` = CLOSING, `3` = CLOSED).
   */
  readonly readyState: number;

  /**
   * Send a UTF-8 text or binary WebSocket frame to this client.
   *
   * @param data - Text or binary message payload.
   * @param compress - Optional per-message compression hint.
   * @returns Number of bytes queued or sent (`-1` if closed).
   * @example
   * ```ts
   * ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
   * ```
   */
  send(data: string | Uint8Array | ArrayBuffer, compress?: boolean): number;

  /**
   * Send a UTF-8 text WebSocket frame to this client.
   *
   * @param text - Text message to send.
   * @returns Number of bytes queued or sent.
   */
  sendText?(text: string): number;

  /**
   * Send a binary WebSocket frame to this client.
   *
   * @param data - Binary payload to send.
   * @returns Number of bytes queued or sent.
   */
  sendBinary?(data: Uint8Array | ArrayBuffer): number;

  /**
   * Initiate an RFC 6455 WebSocket close handshake.
   *
   * @param code - WebSocket close code (default `1000` normal closure).
   * @param reason - Optional UTF-8 close reason string.
   * @example
   * ```ts
   * ws.close(1000, "Session ended");
   * ```
   */
  close(code?: number, reason?: string): void;

  /**
   * Send a WebSocket ping control frame (opcode `0x9`).
   *
   * @param data - Optional application payload (up to 125 bytes).
   * @example
   * ```ts
   * ws.ping("heartbeat");
   * ```
   */
  ping(data?: string | Uint8Array | ArrayBuffer): void;

  /**
   * Subscribe this socket to a pub/sub topic on its owning {@link KinoServer}.
   *
   * @param topic - Topic name to subscribe to.
   * @example
   * ```ts
   * ws.subscribe("chat:lobby");
   * ```
   */
  subscribe(topic: string): void;

  /**
   * Unsubscribe this socket from a pub/sub topic.
   *
   * @param topic - Topic name to leave.
   * @example
   * ```ts
   * ws.unsubscribe("chat:lobby");
   * ```
   */
  unsubscribe(topic: string): void;

  /**
   * Check whether this socket is currently subscribed to `topic`.
   *
   * @param topic - Topic name to inspect.
   * @returns `true` if currently subscribed.
   * @example
   * ```ts
   * if (ws.isSubscribed("chat:lobby")) ws.send("welcome back");
   * ```
   */
  isSubscribed(topic: string): boolean;

  /**
   * Publish a message to all other sockets subscribed to `topic` (excludes `ws` itself).
   *
   * To include the sender or broadcast from outside a WS callback, use {@link KinoServer.publish}.
   *
   * @param topic - Pub/sub topic name.
   * @param data - Text or binary message payload.
   * @returns Number of recipient sockets or bytes published.
   * @example
   * ```ts
   * ws.publish("chat:lobby", `${ws.data.user}: ${message}`);
   * ```
   */
  publish(topic: string, data: string | Uint8Array | ArrayBuffer): number;

  /**
   * Publish a text message to all other sockets subscribed to `topic`.
   *
   * @param topic - Topic name.
   * @param text - Text payload.
   */
  publishText?(topic: string, text: string): number;

  /**
   * Publish a binary message to all other sockets subscribed to `topic`.
   *
   * @param topic - Topic name.
   * @param data - Binary payload.
   */
  publishBinary?(topic: string, data: Uint8Array | ArrayBuffer): number;
}

/**
 * WebSocket lifecycle callbacks for {@link KinoServeOptions.websocket}.
 */
interface KinoWebSocketHandler<T = undefined> {
  /** Maximum incoming payload size in bytes. */
  maxPayloadLength?: number;
  /** Idle timeout in seconds before closing inactive sockets. */
  idleTimeout?: number;
  /** Whether to automatically send periodic ping frames. */
  sendPings?: boolean;
  /** Called when a WebSocket connection finishes upgrading and opens. */
  open?(ws: KinoServerWebSocket<T>): void | Promise<void>;
  /** Called when a text or binary message arrives from the client. */
  message(ws: KinoServerWebSocket<T>, message: string | Buffer): void | Promise<void>;
  /** Called when the WebSocket connection closes. */
  close?(ws: KinoServerWebSocket<T>, code: number, reason: string): void | Promise<void>;
  /** Called when socket backpressure drains and writing can resume. */
  drain?(ws: KinoServerWebSocket<T>): void;
}

/**
 * Live HTTP/HTTPS & WebSocket server instance returned by {@link Kino.serve}.
 */
interface KinoServer<T = undefined> {
  /** Bound interface address (e.g. `"0.0.0.0"` or `"127.0.0.1"`). */
  readonly hostname: string;
  /** Actual bound TCP port (useful when passing `port: 0`). */
  readonly port: number;
  /** Full base `URL` for reaching the server locally. */
  readonly url: URL;
  /** Internal numeric server identifier. */
  readonly id: number;
  /** Detected LAN IPv4 address when `lan: true` is enabled, otherwise `null`. */
  readonly lanIp: string | null;
  /** HTTPS LAN URL when `lan: true` is enabled, otherwise `null`. */
  readonly lanUrl: string | null;
  /** `.local` mDNS HTTPS URL when `lan: true` is enabled, otherwise `null`. */
  readonly mdnsUrl: string | null;
  /** Unicode terminal QR code for `lanUrl` when `lan: true` is enabled, otherwise `null`. */
  readonly qr: string | null;

  /**
   * Upgrade an incoming HTTP `Request` to an RFC 6455 WebSocket connection handled by
   * {@link KinoServeOptions.websocket} (supports both `ws://` and `wss://` TLS connections).
   *
   * When `upgrade()` returns `true`, return `undefined` from `fetch()` so Kino takes over
   * the connection and invokes `websocket.open(ws)`.
   *
   * @param req - Incoming HTTP `Request` passed to `fetch`.
   * @param options - Optional per-socket `data` (accessible via `ws.data`) and extra `101` response `headers`.
   * @returns `true` if the request was upgraded to a WebSocket; `false` otherwise.
   * @example
   * ```ts
   * fetch(req, server) {
   *   if (server.upgrade(req, { data: { room: "lobby" } })) return undefined;
   *   return new Response("Expected WebSocket upgrade", { status: 426 });
   * }
   * ```
   */
  upgrade(
    req: Request,
    options?: {
      data?: T;
      headers?: Headers | Record<string, string> | ReadonlyArray<readonly [string, string]>;
    },
  ): boolean;

  /**
   * Broadcast a text or binary message to every WebSocket client subscribed to `topic`
   * via {@link KinoServerWebSocket.subscribe}.
   *
   * @param topic - Pub/sub topic name.
   * @param data - Text or binary payload to broadcast.
   * @returns Number of subscribed clients or bytes published.
   * @example
   * ```ts
   * server.publish("notifications", JSON.stringify({ event: "deploy" }));
   * ```
   */
  publish(topic: string, data: string | Uint8Array | ArrayBuffer): number;

  /**
   * Hot-reload routes, `fetch`, `error`, or `websocket` handlers without dropping connections.
   *
   * @param opts - Updated handler fields to replace live.
   */
  reload(opts?: {
    fetch?: KinoServeOptions<T>["fetch"];
    error?: KinoServeOptions<T>["error"];
    websocket?: KinoWebSocketHandler<T>;
    routes?: KinoServeOptions<T>["routes"];
  }): void;

  /**
   * Stop the server and stop accepting new connections.
   *
   * @param closeActiveConnections - When `true`, immediately closes open keep-alive/WS connections.
   */
  stop(closeActiveConnections?: boolean): void | Promise<void>;
}

/**
 * Configuration options passed to {@link Kino.serve}.
 *
 * @example
 * ```ts
 * const server = Kino.serve({
 *   port: 3000,
 *   fetch(req) {
 *     return Response.json({ url: req.url });
 *   },
 * });
 * ```
 */
interface KinoServeOptions<T = undefined> {
  /** Interface IP or hostname to bind. Default: `"0.0.0.0"`. */
  hostname?: string;
  /** TCP port to listen on (`0` chooses an ephemeral port). Default: `3000`. */
  port?: number;
  /** Enable `SO_REUSEPORT` for multi-worker scaling. */
  reusePort?: boolean;
  /** Enable development diagnostics. */
  development?: boolean;
  /**
   * Enable TLS 1.2 / 1.3 via `rustls` so the server accepts `https://` and `wss://` connections.
   *
   * Both `cert` and `key` accept inline PEM strings or filesystem paths to PEM files
   * (as well as raw bytes or {@link KinoFile}).
   *
   * @example
   * ```ts
   * const server = Kino.serve({
   *   port: 8443,
   *   tls: { cert: "./certs/cert.pem", key: "./certs/key.pem" },
   *   fetch: () => new Response("Secure OK"),
   * });
   * ```
   */
  tls?: {
    /** Server certificate chain as a PEM string, file path, bytes, or {@link KinoFile}. */
    cert: string | Uint8Array | KinoFile;
    /** Private key (PKCS#8, RSA, or EC) as a PEM string, file path, bytes, or {@link KinoFile}. */
    key: string | Uint8Array | KinoFile;
  };
  /**
   * Enable zero-config HTTPS + mDNS + QR code on your local network.
   * Pass `{ name: "myapp", silent: true }` to customize the `.local` name or suppress banner logs.
   */
  lan?: boolean | { name?: string; silent?: boolean };
  /** Shorthand `.local` hostname when `lan: true`. */
  lanName?: string;
  /** Suppress startup banner output when `lan: true`. */
  silent?: boolean;
  /**
   * Route table mapping URL paths (static paths, `:param` segments, or wildcards)
   * to static `Response` values or dynamic `(req, server) => Response | Promise<Response>` handlers.
   */
  routes?: Record<
    string,
    | Response
    | string
    | ((req: Request, server: KinoServer<T>) => Response | Promise<Response>)
    | Record<string, (req: Request, server: KinoServer<T>) => Response | Promise<Response>>
  >;
  /**
   * Request handler invoked for non-static HTTP requests.
   * Return a `Response` (or `Promise<Response>`), or `undefined` after calling `server.upgrade(req)`.
   */
  fetch(this: KinoServer<T>, req: Request, server: KinoServer<T>): Response | undefined | Promise<Response | undefined>;
  /** Optional error handler invoked when `fetch` throws or rejects. */
  error?(error: Error): Response | Promise<Response>;
  /**
   * RFC 6455 WebSocket lifecycle handler configuration (`open`, `message`, `close`, `drain`)
   * with built-in topic pub/sub (`ws.subscribe`, `ws.publish`, `server.publish`) over `ws://` & `wss://`.
   *
   * @example
   * ```ts
   * websocket: {
   *   open(ws) { ws.subscribe("chat"); },
   *   message(ws, msg) { ws.publish("chat", msg); },
   * }
   * ```
   */
  websocket?: KinoWebSocketHandler<T>;
}

/**
 * Connected TCP or Unix domain socket passed to {@link KinoSocketHandler} callbacks.
 */
interface KinoSocket<T = undefined> {
  /** User-defined per-socket state. */
  data: T;
  /** Local bound IP address (TCP sockets). */
  readonly localAddress?: string;
  /** Local bound port (TCP sockets). */
  readonly localPort?: number;
  /** Remote peer IP address (TCP sockets). */
  readonly remoteAddress?: string;
  /** Remote peer port (TCP sockets). */
  readonly remotePort?: number;
  /** Socket state (`1` = open, `0` = closed). */
  readonly readyState?: number;

  /**
   * Write data to the socket.
   *
   * @param data - String or binary bytes to transmit.
   * @returns Number of bytes accepted (or `0` if backpressured; wait for `drain`).
   */
  write(data: string | Uint8Array | ArrayBuffer): number;

  /** Flush buffered outbound bytes. */
  flush(): number | void;

  /**
   * Gracefully close the write side of the socket, optionally writing a final payload.
   *
   * @param data - Optional final bytes to send before FIN.
   */
  end(data?: string | Uint8Array | ArrayBuffer): void;

  /** Half-close the write side (`SHUT_WR`) while continuing to read peer data. */
  shutdown?(): void;
  /** Immediately destroy the socket. */
  terminate?(): void;
  /** Enable or disable `TCP_NODELAY` (Nagle's algorithm). */
  setNoDelay?(enabled?: boolean): void;
  /** Enable or disable `SO_KEEPALIVE`. */
  setKeepAlive?(enabled?: boolean): void;
  /** Keep the event loop alive while this socket is open. */
  ref?(): void;
  /** Allow the event loop to exit if this socket is the only remaining handle. */
  unref?(): void;
  /** Replace socket event handlers at runtime. */
  reload?(opts: { socket: KinoSocketHandler<T> }): void;
}

/**
 * Event handler callbacks for TCP and Unix domain sockets ({@link Kino.listen} / {@link Kino.connect}).
 */
interface KinoSocketHandler<T = undefined> {
  /** Called once the socket connection is established. */
  open?(socket: KinoSocket<T>): void;
  /** Called whenever incoming bytes arrive on the socket. */
  data?(socket: KinoSocket<T>, data: Buffer): void;
  /** Called when socket write buffer space becomes available after backpressure. */
  drain?(socket: KinoSocket<T>): void;
  /** Called when the remote peer sends EOF (half-close). */
  end?(socket: KinoSocket<T>): void;
  /** Called when the socket has fully closed. */
  close?(socket: KinoSocket<T>): void;
  /** Called when a socket I/O error occurs. */
  error?(socket: KinoSocket<T>, error: Error): void;
  /** Called when an outbound {@link Kino.connect} attempt fails before opening. */
  connectError?(socket: KinoSocket<T> | undefined, error: Error): void;
}

/**
 * Listening Unix domain socket handle returned by `Kino.listen({ unix, socket })`.
 */
interface KinoUnixListener {
  /** Filesystem path of the bound Unix domain socket. */
  readonly unix: string;
  /** Stop listening and close the Unix socket. */
  stop(closeActiveConnections?: boolean): void;
}

/**
 * Listening TCP server handle returned by `Kino.listen({ hostname, port, socket })`.
 */
interface KinoTcpListener {
  /** Bound IP or hostname. */
  readonly hostname: string;
  /** Actual bound TCP port. */
  readonly port: number;
  /** Stop listening and optionally close active client sockets. */
  stop(closeActiveConnections?: boolean): void;
  /** Keep the event loop alive while listening. */
  ref(): void;
  /** Allow the event loop to exit even while listening. */
  unref(): void;
  /** Hot-swap the socket handler callbacks for future/active connections. */
  reload(opts: { socket: KinoSocketHandler<unknown> }): void;
}

/** Item in the flat stride-3 `sendMany` array: data, port (number), address (string). */
type KinoUdpSendManyPacket = string | Uint8Array | ArrayBuffer | number;

/**
 * High-performance UDP socket backed by `recvmmsg` / `sendmmsg`, created via {@link Kino.udpSocket}.
 */
interface KinoUdpSocket {
  /** Bound local hostname/IP. */
  readonly hostname: string;
  /** Bound local UDP port. */
  readonly port: number;
  /** Socket address descriptor. */
  readonly address: { address: string; port: number; family: "IPv4" | "IPv6" };
  /** Binary buffer representation delivered to `data` callbacks. */
  readonly binaryType: "buffer" | "uint8array";
  /** `true` after {@link close} has been called. */
  readonly closed: boolean;

  /**
   * Send a single UDP datagram.
   *
   * @param data - Payload bytes or string.
   * @param port - Destination port (omit if socket was created with `connect`).
   * @param address - Destination IP/hostname (omit if socket was created with `connect`).
   * @returns `true` if queued/sent successfully.
   */
  send(data: string | Uint8Array | ArrayBuffer, port?: number, address?: string): boolean;

  /**
   * Batched `sendmmsg`. For an unconnected socket the array is a flat sequence of
   * triples `[data, port, address, data, port, address, ...]` (stride 3).
   * For a connected socket it is `[data, data, ...]` (stride 1).
   *
   * @param packets - Flat packet array.
   * @returns Number of datagrams accepted by the kernel.
   */
  sendMany(packets: Array<KinoUdpSendManyPacket>): number;

  /** Close the UDP socket. */
  close(): void;
  /** Keep the event loop alive while this socket is open. */
  ref(): void;
  /** Allow the event loop to exit if this socket is the only remaining handle. */
  unref(): void;
  /** Enable or disable `SO_BROADCAST`. */
  setBroadcast(enabled: boolean): void;
  /** Set IP unicast TTL (`IP_TTL`). */
  setTTL(ttl: number): void;
  /** Set IP multicast TTL (`IP_MULTICAST_TTL`). */
  setMulticastTTL(ttl: number): void;
  /** Enable or disable native multicast loopback delivery to local joined sockets. */
  setMulticastLoopback(enabled: boolean): void;
  /** Set `IP_MULTICAST_IF` (IPv4 interface address, or IPv6 interface/scope). */
  setMulticastInterface(interfaceAddress: string): void;
  /**
   * Join a multicast group. When `multicastInterface` is omitted on IPv4, Kino joins
   * every UP multicast-capable interface plus loopback (instead of the kernel default).
   */
  addMembership(multicastAddr: string, multicastInterface?: string): void;
  /** Leave a previously joined multicast group. */
  dropMembership(multicastAddr: string, multicastInterface?: string): void;
  /** Hot-swap UDP socket event handlers. */
  reload(opts: { socket: KinoUdpSocketHandler }): void;
}

/**
 * Callback handlers for {@link Kino.udpSocket}.
 */
interface KinoUdpSocketHandler {
  /**
   * Called when a datagram arrives.
   * `buf` may be a view (`byteOffset > 0`) into Kino's shared packet slab; copy it if retained.
   */
  data?(socket: KinoUdpSocket, buf: Buffer, port: number, addr: string): void;
  /** Called when send buffer space is available after backpressure. */
  drain?(socket: KinoUdpSocket): void;
  /** Called when a socket error occurs. */
  error?(socket: KinoUdpSocket, error: Error): void;
}

/**
 * Options for {@link Kino.udpSocket}.
 */
interface KinoUdpSocketOptions {
  /** Local address to bind. */
  hostname?: string;
  /** Local port to bind (`0` for ephemeral). */
  port?: number;
  /** Defaults to `true` for `Kino.udpSocket` (allows overlapping binds). */
  reuseAddr?: boolean;
  /** Payload type passed to `data` callbacks. Default: `"buffer"`. */
  binaryType?: "buffer" | "uint8array";
  /** Optional connected peer address so `send(data)` can omit `port` and `address`. */
  connect?: { hostname: string; port: number };
  /** Event callbacks for received datagrams and errors. */
  socket?: KinoUdpSocketHandler;
}

/**
 * Filesystem watcher handle returned by {@link Kino.watch}.
 */
interface KinoFsWatcher {
  /** Register a `"change"` or `"close"` event listener. */
  on(event: "change", listener: (eventType: string, filename: string | null) => void): this;
  on(event: "close", listener: () => void): this;
  /** Remove a previously registered listener. */
  off(event: "change", listener: (eventType: string, filename: string | null) => void): this;
  off(event: "close", listener: () => void): this;
  /** Stop watching and close the underlying OS watcher. */
  close(): void;
  /** Keep the event loop alive while watching. */
  ref(): this;
  /** Allow the event loop to exit while watching. */
  unref(): this;
}

/**
 * Image dimensions returned by {@link KinoImage.metadata}.
 */
interface KinoImageMetadata {
  /** Image width in pixels. */
  width: number;
  /** Image height in pixels. */
  height: number;
}

/**
 * Image metadata & format returned by {@link KinoImageConstructor.info}.
 */
interface KinoImageInfo {
  /** Image width in pixels. */
  width: number;
  /** Image height in pixels. */
  height: number;
  /** Detected image format (e.g. `"png"`, `"jpeg"`, `"webp"`, `"gif"`, `"bmp"`, `"ico"`, `"tiff"`). */
  format: string;
}

/**
 * Options for resizing and re-encoding an image via {@link Kino.Image.resize}.
 */
interface KinoImageResizeOptions {
  /** Exact target width in pixels (preserves aspect ratio if `height` is omitted). */
  width?: number;
  /** Exact target height in pixels (preserves aspect ratio if `width` is omitted). */
  height?: number;
  /** Maximum width bounding box (aspect-preserving downscale if exceeded). */
  maxWidth?: number;
  /** Maximum height bounding box (aspect-preserving downscale if exceeded). */
  maxHeight?: number;
  /** Output image format (defaults to input format, or `"png"` if unsupported). */
  format?: "png" | "jpeg" | "jpg" | "webp" | "gif";
  /** Output quality `1..100` for lossy formats such as JPEG (default `80`). */
  quality?: number;
}

/**
 * Raw decoded RGBA8888 pixel buffer returned by {@link Kino.Image.decode}.
 */
interface KinoImageDecodeResult {
  /** Decoded image width in pixels. */
  width: number;
  /** Decoded image height in pixels. */
  height: number;
  /** Raw RGBA8888 pixel bytes (`width * height * 4` bytes). */
  data: Uint8Array<ArrayBuffer>;
}

/**
 * Encoded image output handle returned by {@link KinoImage.png}.
 */
interface KinoImageEncoder {
  /**
   * Encode the image and return its compressed bytes.
   *
   * @returns Resolves to the encoded PNG bytes.
   */
  bytes(): Promise<Uint8Array<ArrayBuffer>>;
}

/**
 * Chainable native image instance created with `new Kino.Image(bytes)`.
 *
 * @example
 * ```ts
 * const img = new Kino.Image(await Kino.file("avatar.jpg").bytes());
 * const meta = await img.metadata();
 * const thumb = await img.resize(128, 128).png().bytes();
 * ```
 */
interface KinoImage {
  /**
   * Read the image's width and height without fully encoding output.
   *
   * @returns Resolves to `{ width, height }`.
   */
  metadata(): Promise<KinoImageMetadata>;

  /**
   * Create a new {@link KinoImage} scheduled to resize to `width x height`.
   *
   * @param width - Target width in pixels.
   * @param height - Target height in pixels.
   * @returns A new {@link KinoImage} instance with the target dimensions applied.
   */
  resize(width: number, height: number): KinoImage;

  /**
   * Prepare a PNG encoder for this image (applying any pending `resize()`).
   *
   * @returns A {@link KinoImageEncoder} with `.bytes()`.
   */
  png(): KinoImageEncoder;

  /**
   * Raw decoded RGBA8888 pixels (`width * height * 4` bytes), resized if `resize()` was applied.
   */
  rgba(): Uint8Array<ArrayBuffer>;

  /** Alias of {@link rgba}. */
  pixels(): Uint8Array<ArrayBuffer>;

  /** Alias of {@link rgba}. */
  decode(): Uint8Array<ArrayBuffer>;
}

/**
 * `Kino.Image` constructor and static image utility API.
 *
 * Supports both:
 * - Instance pipeline: `new Kino.Image(bytes).resize(64, 64).png().bytes()`
 * - Direct static ops: `Kino.Image.info(bytes)`, `Kino.Image.resize(bytes, opts)`, `Kino.Image.decode(bytes)`
 */
interface KinoImageConstructor {
  /**
   * Construct a chainable {@link KinoImage} from encoded image bytes.
   *
   * @param input - Encoded PNG, JPEG, WebP, GIF, or other supported image bytes.
   */
  new (input: Uint8Array | ArrayBuffer | Buffer): KinoImage;

  /**
   * Inspect image dimensions and format from a file path or encoded bytes without full pixel decode.
   *
   * @param input - File path string or encoded image bytes.
   * @returns `{ width, height, format }`.
   * @example
   * ```ts
   * const info = Kino.Image.info("./icon.png");
   * console.log(`${info.format}: ${info.width}x${info.height}`);
   * ```
   */
  info(input: string | Uint8Array | ArrayBuffer | Buffer): KinoImageInfo;

  /**
   * Synchronously resize and re-encode an image using Lanczos3 filtering.
   *
   * @param input - File path string or encoded image bytes.
   * @param options - Target dimensions, bounding box, format, and quality.
   * @returns Re-encoded image bytes as a `Buffer`.
   * @example
   * ```ts
   * const thumb = Kino.Image.resize(rawBytes, { maxWidth: 512, format: "webp" });
   * ```
   */
  resize(input: string | Uint8Array | ArrayBuffer | Buffer, options?: KinoImageResizeOptions): Buffer;

  /**
   * Synchronously decode an image into raw RGBA8888 pixel bytes.
   *
   * @param input - File path string or encoded image bytes.
   * @returns `{ width, height, data }` where `data.length === width * height * 4`.
   * @example
   * ```ts
   * const { width, height, data } = Kino.Image.decode("./sprite.png");
   * ```
   */
  decode(input: string | Uint8Array | ArrayBuffer | Buffer): KinoImageDecodeResult;
}

/**
 * Options for {@link KinoGlob.scan} and {@link KinoGlob.scanSync}.
 */
interface KinoGlobScanOptions {
  /** Base directory to scan from. Default: `"."`. */
  cwd?: string;
  /** Include dotfiles and dot-directories. Default: `false`. */
  dot?: boolean;
  /** Yield only regular files. Default: `true`. */
  onlyFiles?: boolean;
  /** Return absolute paths instead of paths relative to `cwd`. */
  absolute?: boolean;
}

/**
 * Native glob pattern matcher and directory scanner, instantiated via `new Kino.Glob(pattern)`.
 *
 * @example
 * ```ts
 * const glob = new Kino.Glob("src/**\/*.ts");
 * for (const file of glob.scanSync()) {
 *   console.log(file);
 * }
 * ```
 */
interface KinoGlob {
  /**
   * Test whether an input path string matches the glob pattern.
   *
   * @param input - Path string to test.
   * @returns `true` if `input` matches the pattern.
   */
  match(input: string): boolean;

  /**
   * Asynchronously iterate over files matching the glob pattern.
   *
   * @param options - Working directory string or {@link KinoGlobScanOptions}.
   * @returns Async iterator of matching file paths.
   */
  scan(options?: string | KinoGlobScanOptions): AsyncIterableIterator<string>;

  /**
   * Synchronously iterate over files matching the glob pattern.
   *
   * @param options - Working directory string or {@link KinoGlobScanOptions}.
   * @returns Iterator of matching file paths.
   */
  scanSync(options?: string | KinoGlobScanOptions): IterableIterator<string>;
}

/**
 * Streaming cryptographic hash / HMAC builder, instantiated via `new Kino.CryptoHasher(algorithm, key?)`.
 *
 * @example
 * ```ts
 * const hex = new Kino.CryptoHasher("sha256").update("hello").digest("hex");
 * ```
 */
interface KinoCryptoHasher {
  /**
   * Feed additional bytes or UTF-8 text into the hasher state.
   *
   * @param data - Input chunk.
   * @returns `this` for chaining.
   */
  update(data: string | Uint8Array | ArrayBuffer): this;

  /**
   * Finalize the hash and return the digest encoded as a string.
   *
   * @param encoding - Output string encoding (`"hex"`, `"base64"`, or `"base64url"`).
   * @returns Encoded digest string.
   */
  digest(encoding: "hex" | "base64" | "base64url"): string;

  /**
   * Finalize the hash and return the raw digest bytes.
   *
   * @returns Raw digest as a `Uint8Array`.
   */
  digest(): Uint8Array<ArrayBuffer>;
}

/**
 * High-speed native filesystem utilities exposed on {@link Kino.fs}.
 */
interface KinoFs {
  /** Asynchronously read a file as a UTF-8 string. */
  readText(path: string): Promise<string>;
  /** Asynchronously read a file as raw bytes. */
  readBytes(path: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Asynchronously write data to a file, returning bytes written. */
  write(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
  /** Asynchronously write to a temporary file and atomically rename into place. */
  writeAtomic(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
  /** Asynchronously append data to a file, returning bytes appended. */
  append(path: string, data: string | Uint8Array | ArrayBuffer): Promise<number>;
  /** Asynchronously retrieve {@link KinoStat} metadata for `path`. */
  stat(path: string): Promise<KinoStat>;
  /** Asynchronously list entry names in a directory. */
  readdir(path: string): Promise<string[]>;
  /** Asynchronously create a directory (and parents if `recursive` is `true`). */
  mkdir(path: string, recursive?: boolean): Promise<void>;
  /** Asynchronously remove a file or directory. */
  rm(path: string, recursive?: boolean, force?: boolean): Promise<void>;
  /** Asynchronously unlink (delete) a file. */
  unlink(path: string): Promise<void>;
  /** Asynchronously rename or move a file or directory. */
  rename(oldPath: string, newPath: string): Promise<void>;
  /** Asynchronously copy `src` to `dest`. */
  copyFile(src: string, dest: string): Promise<void>;

  /** Synchronously read a file as a UTF-8 string. */
  readTextSync(path: string): string;
  /** Synchronously read a file as raw bytes. */
  readBytesSync(path: string): Uint8Array<ArrayBuffer>;
  /** Synchronously write data to a file, returning bytes written. */
  writeSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
  /** Synchronously write atomically via temp file + rename. */
  writeAtomicSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
  /** Synchronously append data to a file, returning bytes appended. */
  appendSync(path: string, data: string | Uint8Array | ArrayBuffer): number;
  /** Synchronously test whether `path` exists. */
  existsSync(path: string): boolean;
  /** Synchronously retrieve {@link KinoStat} metadata for `path`. */
  statSync(path: string): KinoStat;
  /** Synchronously list entry names in a directory. */
  readdirSync(path: string): string[];
  /** Synchronously create a directory. */
  mkdirSync(path: string, recursive?: boolean): void;
  /** Synchronously remove a file or directory. */
  rmSync(path: string, recursive?: boolean, force?: boolean): void;
  /** Synchronously unlink a file. */
  unlinkSync(path: string): void;
  /** Synchronously rename or move a file or directory. */
  renameSync(oldPath: string, newPath: string): void;
  /** Synchronously copy `src` to `dest`. */
  copyFileSync(src: string, dest: string): void;

  /**
   * Read multiple text files in parallel in native Rust.
   *
   * @param paths - Array of file paths to read.
   * @returns Array of UTF-8 contents aligned with `paths`.
   */
  readManyText(paths: string[]): string[];

  /**
   * Read multiple binary files in parallel in native Rust.
   *
   * @param paths - Array of file paths to read.
   * @returns Array of byte arrays aligned with `paths`.
   */
  readManyBytes(paths: string[]): Uint8Array<ArrayBuffer>[];

  /**
   * Recursively walk a directory tree in native Rust.
   *
   * @param dir - Root directory to walk.
   * @param opts - Optional directory ignore names and allowed file extensions.
   * @returns Discovered file paths.
   */
  walkSync(dir: string, opts?: { ignore?: string[]; extensions?: string[] }): string[];
}

/**
 * Bundler & compiler options for {@link Kino.build}.
 */
interface KinoBuildOptions {
  /** Entrypoint file paths (the primary entry is `entrypoints[0]`). */
  entrypoints: string[];
  /** Output bundle or standalone executable path. */
  outfile: string;
  /** Minify bundled JavaScript output. Default: `false`. */
  minify?: boolean;
  /** Compile into a self-contained native executable binary. Default: `false`. */
  compile?: boolean;
  /** Inject `globalThis.Bun = globalThis.Kino` compatibility shim. Default: `false`. */
  compatBun?: boolean;
  /** Output module format (`"iife"` or `"esm"`). Default: `"iife"`. */
  format?: "iife" | "esm";
}

/**
 * Build statistics returned by {@link Kino.build}.
 */
interface KinoBuildResult {
  /** Path to the generated bundle or executable. */
  outfile: string;
  /** Number of modules bundled into the output. */
  modules: number;
  /** Size of the output file in bytes. */
  bytes: number;
  /** Total build duration in milliseconds. */
  elapsedMs: number;
}

type KinoStdinResult<T> = T extends "pipe" ? KinoSpawnStdin : undefined;
type KinoStdioReadable<T> = T extends "pipe" ? ReadableStream<Uint8Array> : undefined;

// =============================================================================
// 3. Global `Kino` Namespace
// =============================================================================

/**
 * Global **Kino** runtime namespace providing native HTTP/WebSocket servers,
 * TCP/UDP/Unix sockets, file I/O, process spawning, Oxc bundling, cryptography,
 * image processing, and embedded post-quantum SQLite (`Database` & `pq`).
 *
 * @example
 * ```ts
 * const db = new Kino.Database(":memory:");
 * Kino.serve({
 *   port: 3000,
 *   fetch: () => Response.json({ version: Kino.version }),
 * });
 * ```
 */
declare namespace Kino {
  /** Kino runtime semantic version string. */
  const version: string;
  /** Command-line arguments passed to the runtime and script. */
  const argv: string[];
  /** Live read/write proxy over the process environment variables. */
  const env: Record<string, string | undefined>;
  /** Absolute path of the entry-point script (empty string in REPL/eval). */
  const main: string;
  /** Zero-based worker index in multi-worker mode (`0` for single-process). */
  const workerId: number;
  /** Total number of active worker threads/processes (`1` for single-process). */
  const workerCount: number;
  /** High-speed native async, sync, and parallel batch filesystem APIs. */
  const fs: KinoFs;

  /** Typed subprocess handle parameterized by stdio configuration. */
  type Subprocess<
    In extends KinoStdioOption | undefined = KinoStdioOption | undefined,
    Out extends KinoStdioOption | undefined = KinoStdioOption | undefined,
    Err extends KinoStdioOption | undefined = KinoStdioOption | undefined,
  > = KinoSubprocess<KinoStdinResult<In>, KinoStdioReadable<Out>, KinoStdioReadable<Err>>;

  /**
   * Create a lazy {@link KinoFile} handle for a path, file descriptor, or `file://` URL.
   *
   * @param pathOrFd - File path, numeric file descriptor, or `URL`.
   * @returns A {@link KinoFile} handle (does not perform I/O until a method is called).
   * @example
   * ```ts
   * const text = await Kino.file("./README.md").text();
   * ```
   */
  function file(pathOrFd: string | number | URL): KinoFile;

  /**
   * Write a string, binary buffer, `Blob`, `Response`, or another `KinoFile` to `dest`,
   * automatically creating parent directories if needed.
   *
   * @param dest - Destination path, `URL`, or {@link KinoFile}.
   * @param data - Data payload to write.
   * @returns Resolves to the number of bytes written.
   * @example
   * ```ts
   * await Kino.write("./out/hello.txt", "Hello, Kino!");
   * ```
   */
  function write(
    dest: string | URL | KinoFile,
    data: string | Uint8Array | ArrayBuffer | Blob | Response | KinoFile,
  ): Promise<number>;

  /**
   * Start a high-performance native HTTP/HTTPS & WebSocket server.
   *
   * @param options - Server configuration including `port`, `fetch`, `routes`, `tls`, `lan`, and `websocket`.
   * @returns Live {@link KinoServer} handle.
   * @example
   * ```ts
   * const server = Kino.serve({
   *   port: 3000,
   *   fetch: () => new Response("Hello from Kino!"),
   * });
   * ```
   */
  function serve<T = undefined>(options: KinoServeOptions<T>): KinoServer<T>;

  /**
   * Listen on a Unix domain socket path.
   *
   * @param options - Unix socket path and connection handler.
   * @returns A {@link KinoUnixListener} handle.
   */
  function listen<T = undefined>(options: {
    unix: string;
    socket: KinoSocketHandler<T>;
  }): KinoUnixListener;

  /**
   * Listen on a raw TCP socket backed by `mio`.
   *
   * @param options - Hostname, port, socket options, and connection handler.
   * @returns A {@link KinoTcpListener} handle.
   */
  function listen<T = undefined>(options: {
    hostname?: string;
    port?: number;
    reusePort?: boolean;
    data?: T;
    binaryType?: "buffer" | "uint8array";
    socket: KinoSocketHandler<T>;
  }): KinoTcpListener;

  /**
   * Connect to a Unix domain socket.
   *
   * @param options - Unix socket path and event handler.
   * @returns Resolves to the connected {@link KinoSocket}.
   */
  function connect<T = undefined>(options: {
    unix: string;
    data?: T;
    socket: KinoSocketHandler<T>;
  }): Promise<KinoSocket<T>>;

  /**
   * Open an outbound TCP connection.
   *
   * @param options - Remote `hostname`, `port`, and socket event handler.
   * @returns Resolves to the connected {@link KinoSocket}.
   */
  function connect<T = undefined>(options: {
    hostname: string;
    port: number;
    data?: T;
    binaryType?: "buffer" | "uint8array";
    socket: KinoSocketHandler<T>;
  }): Promise<KinoSocket<T>>;

  /**
   * Create and optionally bind/connect a native UDP socket with batched `sendmmsg` support.
   *
   * @param options - Bind address, port, reuse flags, and datagram handler.
   * @returns Resolves to a {@link KinoUdpSocket}.
   */
  function udpSocket(options?: KinoUdpSocketOptions): Promise<KinoUdpSocket>;

  /**
   * Watch a file or directory for filesystem changes.
   *
   * @param path - File or directory path to watch.
   * @param optionsOrListener - Watch options (`{ recursive, signal }`) or change listener callback.
   * @param maybeListener - Optional change listener when options are provided as the second argument.
   * @returns A {@link KinoFsWatcher} handle.
   */
  function watch(
    path: string,
    optionsOrListener?:
      | { recursive?: boolean; signal?: AbortSignal }
      | ((eventType: string, filename: string | null) => void),
    maybeListener?: (eventType: string, filename: string | null) => void,
  ): KinoFsWatcher;

  /** Spawn an async child process with piped `stdin`, `stdout`, and `stderr`. */
  function spawn(
    cmd: string[],
    options: KinoSpawnOptions<"pipe", "pipe", "pipe">,
  ): KinoSubprocess<KinoSpawnStdin, ReadableStream<Uint8Array>, ReadableStream<Uint8Array>>;

  /** Spawn an async child process with piped `stdin` and `stdout`. */
  function spawn(
    cmd: string[],
    options: KinoSpawnOptions<"pipe", "pipe", "ignore" | "inherit" | undefined>,
  ): KinoSubprocess<KinoSpawnStdin, ReadableStream<Uint8Array>, undefined>;

  /** Spawn an async child process with piped `stdout` and `stderr`. */
  function spawn(
    cmd: string[],
    options: KinoSpawnOptions<"ignore" | "inherit" | Blob | Uint8Array | undefined, "pipe", "pipe">,
  ): KinoSubprocess<undefined, ReadableStream<Uint8Array>, ReadableStream<Uint8Array>>;

  /** Spawn an async child process with piped `stdout`. */
  function spawn(
    cmd: string[],
    options: KinoSpawnOptions<
      "ignore" | "inherit" | Blob | Uint8Array | undefined,
      "pipe",
      "ignore" | "inherit" | undefined
    >,
  ): KinoSubprocess<undefined, ReadableStream<Uint8Array>, undefined>;

  /**
   * Spawn an asynchronous child process.
   *
   * @param cmd - Command array `[executable, ...args]`.
   * @param options - Subprocess options (`cwd`, `env`, `stdin`, `stdout`, `stderr`, `signal`, `detached`).
   * @returns A {@link KinoSubprocess} handle.
   * @example
   * ```ts
   * const proc = Kino.spawn(["echo", "hello"], { stdout: "pipe" });
   * const code = await proc.exited;
   * ```
   */
  function spawn(
    cmd: string[],
    options?: KinoSpawnOptions,
  ): KinoSubprocess<
    KinoSpawnStdin | undefined,
    ReadableStream<Uint8Array> | undefined,
    ReadableStream<Uint8Array> | undefined
  >;

  /**
   * Spawn an asynchronous child process using a single options object `{ cmd: [...] }`.
   *
   * @param options - Spawn options including `cmd`.
   * @returns A {@link KinoSubprocess} handle.
   */
  function spawn(
    options: KinoSpawnOptions & { cmd: string[] },
  ): KinoSubprocess<
    KinoSpawnStdin | undefined,
    ReadableStream<Uint8Array> | undefined,
    ReadableStream<Uint8Array> | undefined
  >;

  /**
   * Synchronously execute a child process and capture its `stdout`, `stderr`, and `exitCode`.
   *
   * @param cmd - Command array `[executable, ...args]`.
   * @param options - Optional spawn options.
   * @returns {@link KinoSyncSubprocess} result object.
   * @example
   * ```ts
   * const res = Kino.spawnSync(["git", "rev-parse", "--short", "HEAD"]);
   * console.log(res.stdout.toString().trim());
   * ```
   */
  function spawnSync(cmd: string[], options?: KinoSpawnOptions): KinoSyncSubprocess;

  /**
   * Synchronously execute a child process using a single options object `{ cmd: [...] }`.
   *
   * @param options - Spawn options including `cmd`.
   * @returns {@link KinoSyncSubprocess} result object.
   */
  function spawnSync(options: KinoSpawnOptions & { cmd: string[] }): KinoSyncSubprocess;

  /**
   * Search `PATH` (or verify a path containing `/`) for an executable binary.
   *
   * @param command - Executable name or path.
   * @returns Resolved executable path, or `null` if not found / not executable.
   * @example
   * ```ts
   * const git = Kino.which("git");
   * ```
   */
  function which(command: string): string | null;

  /**
   * Compute a fast non-cryptographic 64-bit FNV-1a hash of the input.
   *
   * @param input - String or binary bytes to hash.
   * @returns 64-bit unsigned hash value as a `bigint` (or `number`).
   * @example
   * ```ts
   * const id = Kino.hash("my-cache-key").toString(36);
   * ```
   */
  function hash(input: string | Uint8Array | ArrayBuffer): number | bigint;

  /**
   * Asynchronously pause execution for at least `ms` milliseconds.
   *
   * @param ms - Delay duration in milliseconds.
   * @returns Promise that resolves after `ms` milliseconds.
   * @example
   * ```ts
   * await Kino.sleep(250);
   * ```
   */
  function sleep(ms: number): Promise<void>;

  /**
   * Read a high-resolution monotonic timestamp in nanoseconds.
   *
   * @returns Monotonic clock value in nanoseconds.
   * @example
   * ```ts
   * const t0 = Kino.nanoseconds();
   * doWork();
   * console.log(`took ${(Kino.nanoseconds() - t0) / 1e6} ms`);
   * ```
   */
  function nanoseconds(): number;

  /**
   * Bundle or compile a TypeScript/JavaScript project using Kino's native Oxc bundler.
   *
   * @param options - Entrypoint, outfile, minification, and compilation options.
   * @returns {@link KinoBuildResult} summary.
   * @example
   * ```ts
   * const res = Kino.build({
   *   entrypoints: ["src/index.ts"],
   *   outfile: "dist/app.js",
   *   minify: true,
   * });
   * ```
   */
  function build(options: KinoBuildOptions): KinoBuildResult;

  /**
   * Glob pattern matcher and filesystem walker constructor.
   *
   * @example
   * ```ts
   * const files = [...new Kino.Glob("src/**\/*.ts").scanSync()];
   * ```
   */
  const Glob: {
    new (pattern: string): KinoGlob;
  };

  /**
   * Streaming cryptographic hash and HMAC builder (`sha256`, `sha384`, `sha512`, `sha1`, `md5`).
   *
   * @example
   * ```ts
   * const sig = new Kino.CryptoHasher("sha256", secret).update(payload).digest("hex");
   * ```
   */
  const CryptoHasher: {
    new (algorithm: string, key?: string | Uint8Array): KinoCryptoHasher;
  };

  /**
   * Native image processing API supporting both `new Kino.Image(buf)` chaining
   * and static `Kino.Image.info` / `resize` / `decode` operations.
   *
   * @example
   * ```ts
   * const info = Kino.Image.info(bytes);
   * const thumb = Kino.Image.resize(bytes, { width: 128, format: "png" });
   * ```
   */
  const Image: KinoImageConstructor;

  /**
   * Native SQLite engine with optional page-level AEAD & post-quantum encryption.
   * Same class exported by `"kino:db"`.
   */
  const Database: typeof import("kino:db").Database;

  /**
   * Post-quantum hybrid cryptography module (`X25519-ML-KEM-768`).
   * Same namespace exported by `"kino:pq"`.
   */
  const pq: typeof import("kino:pq");
}

// =============================================================================
// 4. Global `Mycelium` Namespace
// =============================================================================

/**
 * Heap and garbage-collector telemetry returned by {@link Mycelium.memory} and {@link Mycelium.gc}.
 */
interface MyceliumMemoryStats {
  /** Total managed JS heap bytes (`youngBytes + oldBytes`). */
  heapBytes: number;
  /** Bytes currently allocated in the young (nursery) generation. */
  youngBytes: number;
  /** Bytes currently held in the tenured (old) generation. */
  oldBytes: number;
  /** Number of live managed heap objects. */
  liveObjects: number;
  /** Cumulative number of minor (young-generation) garbage collections. */
  minorGCs: number;
  /** Cumulative number of major (full) garbage collections. */
  majorGCs: number;
  /** Cumulative number of heap allocations since runtime startup. */
  allocations: number;
  /** Cumulative number of freed heap objects. */
  freedObjects: number;
  /** Cumulative number of objects promoted from young to old generation. */
  promotedObjects: number;
  /** Peak managed heap usage in bytes observed so far. */
  peakHeapBytes: number;
  /** Current process resident set size (RSS) in bytes. */
  rssBytes: number;
}

/**
 * Fast-path HTTP request object passed to {@link Mycelium.serve} handlers.
 */
interface MyceliumIncomingRequest {
  /** Full reconstructed request URL (e.g. `"http://127.0.0.1:3000/hello"`). */
  readonly url: string;
  /** HTTP request method (e.g. `"GET"`, `"POST"`). */
  readonly method: string;
  /** Raw request path and query string (e.g. `"/hello?x=1"`). */
  readonly path: string;
  /** Request headers object containing `host`. */
  readonly headers: {
    readonly host: string;
    readonly [header: string]: string | undefined;
  };
}

/**
 * Request handler callback for {@link Mycelium.serve}.
 */
type MyceliumFetchHandler = (req: MyceliumIncomingRequest) => Response | string;

/**
 * Configuration options for {@link Mycelium.serve}.
 */
interface MyceliumServeOptions {
  /** TCP port to bind (defaults to `process.env.PORT` or `3000`). */
  port?: number;
  /** Hostname or IP to bind. Default: `"127.0.0.1"`. */
  hostname?: string;
  /** HTTP request handler function. */
  fetch: MyceliumFetchHandler;
}

/**
 * Global **Mycelium** AOT/bytecode runtime namespace for memory telemetry,
 * manual GC control, environment inspection, and the mio HTTP server.
 *
 * @example
 * ```ts
 * console.log(Mycelium.version, Mycelium.memory());
 * Mycelium.serve({
 *   port: 3000,
 *   fetch: (req) => Response.json({ path: req.path }),
 * });
 * ```
 */
declare namespace Mycelium {
  /** Mycelium runtime version string (e.g. `"0.1.0-mycelium"`). */
  const version: string;
  /** Process environment variable map. */
  const env: Record<string, string | undefined>;
  /** Command-line arguments passed to the Mycelium executable. */
  const args: string[];
  /** Zero-based worker ID (`0` in single-worker mode). */
  const workerId: number;
  /** Active worker count (`1` in single-worker mode). */
  const workerCount: number;

  /**
   * Trigger an immediate major (full) garbage collection cycle and return updated memory stats.
   *
   * @returns Post-collection {@link MyceliumMemoryStats}.
   * @example
   * ```ts
   * const stats = Mycelium.gc();
   * console.log(`Heap after GC: ${stats.heapBytes} bytes`);
   * ```
   */
  function gc(): MyceliumMemoryStats;

  /**
   * Snapshot current Mycelium heap, GC, allocation, and RSS memory counters.
   *
   * @returns Current {@link MyceliumMemoryStats}.
   * @example
   * ```ts
   * const mem = Mycelium.memory();
   * console.log(`RSS=${mem.rssBytes}, live=${mem.liveObjects}`);
   * ```
   */
  function memory(): MyceliumMemoryStats;

  /**
   * Start Mycelium's non-blocking `mio` HTTP/1.1 server loop.
   *
   * @param options - Server configuration object or direct `fetch(req)` handler function.
   * @example
   * ```ts
   * Mycelium.serve({
   *   port: 8080,
   *   fetch(req) {
   *     return Response.json({ ok: true, path: req.path });
   *   },
   * });
   * ```
   */
  function serve(options: MyceliumServeOptions | MyceliumFetchHandler): void;
}

// =============================================================================
// 5. `kino:pq` — Post-Quantum Hybrid Cryptography (X25519-ML-KEM-768)
// =============================================================================

/**
 * Post-Quantum hybrid cryptography module combining **X25519** (RFC 7748) and
 * **FIPS 203 ML-KEM-768** (`"X25519-ML-KEM-768"`), plus authenticated encryption (`seal` / `open`).
 *
 * @example
 * ```ts
 * import * as pq from "kino:pq";
 *
 * const kp = pq.generateKeyPair();
 * const sealed = pq.seal("top secret", kp.publicKey, "context-aad");
 * const plaintext = pq.open(sealed, kp.secretKey, "context-aad").toString("utf8");
 * ```
 */
declare module "kino:pq" {
  /** Hybrid KEM algorithm identifier (`"X25519-ML-KEM-768"`). */
  export const ALGORITHM: "X25519-ML-KEM-768";

  /** Supported AEAD ciphers for {@link seal}. */
  export type PqCipher = "aes-256-gcm" | "chacha20-poly1305";

  /**
   * Hybrid X25519 + ML-KEM-768 key pair generated by {@link generateKeyPair}.
   */
  export interface HybridKeyPair {
    /** Algorithm identifier (`"X25519-ML-KEM-768"`). */
    readonly algorithm: "X25519-ML-KEM-768";
    /** 1,216-byte hybrid public key (32-byte X25519 || 1,184-byte ML-KEM-768 ek). */
    readonly publicKey: Buffer;
    /** 2,464-byte hybrid secret key (zeroized in Rust on drop). */
    readonly secretKey: Buffer;
  }

  /**
   * Key encapsulation output returned by {@link encapsulate}.
   */
  export interface EncapsulateResult {
    /** 1,120-byte hybrid ciphertext to send to the secret-key holder. */
    readonly ciphertext: Buffer;
    /** 32-byte derived shared secret. */
    readonly sharedSecret: Buffer;
  }

  /**
   * Generate a fresh X25519 + ML-KEM-768 hybrid key pair.
   *
   * @returns A new {@link HybridKeyPair}.
   * @example
   * ```ts
   * const kp = generateKeyPair();
   * ```
   */
  export function generateKeyPair(): HybridKeyPair;

  /**
   * Encapsulate a fresh 32-byte shared secret against a recipient's hybrid public key.
   *
   * @param publicKey - Recipient's 1,216-byte hybrid public key.
   * @returns `{ ciphertext, sharedSecret }`.
   * @example
   * ```ts
   * const { ciphertext, sharedSecret } = encapsulate(recipient.publicKey);
   * ```
   */
  export function encapsulate(publicKey: Uint8Array | ArrayBuffer | Buffer): EncapsulateResult;

  /**
   * Decapsulate a hybrid ciphertext using the recipient's hybrid secret key.
   *
   * @param ciphertext - 1,120-byte ciphertext produced by {@link encapsulate}.
   * @param secretKey - Recipient's 2,464-byte hybrid secret key.
   * @returns The 32-byte shared secret `Buffer`.
   * @example
   * ```ts
   * const shared = decapsulate(ciphertext, recipient.secretKey);
   * ```
   */
  export function decapsulate(
    ciphertext: Uint8Array | ArrayBuffer | Buffer,
    secretKey: Uint8Array | ArrayBuffer | Buffer,
  ): Buffer;

  /**
   * Hybrid-encrypt and authenticate `plaintext` to a recipient's `publicKey`.
   *
   * @param plaintext - Message string or raw bytes to encrypt.
   * @param publicKey - Recipient's 1,216-byte hybrid public key.
   * @param aad - Optional additional authenticated data bound to the AEAD tag.
   * @param cipher - AEAD cipher (`"aes-256-gcm"` default, or `"chacha20-poly1305"`).
   * @returns Sealed binary envelope (`KPQ1` header + ciphertext + AEAD tag).
   * @example
   * ```ts
   * const sealed = seal("hello", kp.publicKey, "v1", "chacha20-poly1305");
   * ```
   */
  export function seal(
    plaintext: string | Uint8Array | ArrayBuffer | Buffer,
    publicKey: Uint8Array | ArrayBuffer | Buffer,
    aad?: string | Uint8Array | ArrayBuffer | Buffer | null,
    cipher?: PqCipher,
  ): Buffer;

  /**
   * Verify and decrypt a payload produced by {@link seal}.
   *
   * @param sealed - Sealed binary envelope returned by {@link seal}.
   * @param secretKey - Recipient's 2,464-byte hybrid secret key.
   * @param aad - Optional additional authenticated data (must match the `aad` passed to `seal`).
   * @returns Decrypted plaintext `Buffer`.
   * @example
   * ```ts
   * const plain = open(sealed, kp.secretKey, "v1").toString("utf8");
   * ```
   */
  export function open(
    sealed: Uint8Array | ArrayBuffer | Buffer,
    secretKey: Uint8Array | ArrayBuffer | Buffer,
    aad?: string | Uint8Array | ArrayBuffer | Buffer | null,
  ): Buffer;

  const pqDefault: {
    readonly ALGORITHM: typeof ALGORITHM;
    readonly generateKeyPair: typeof generateKeyPair;
    readonly encapsulate: typeof encapsulate;
    readonly decapsulate: typeof decapsulate;
    readonly seal: typeof seal;
    readonly open: typeof open;
  };
  export default pqDefault;
}

// =============================================================================
// 6. `kino:db` — Native SQLite + Vector Similarity + PQ Encryption
// =============================================================================

/**
 * Native SQLite database engine with LRU statement caching, FTS5, JSON1,
 * SIMD vector similarity SQL functions (`vec_cosine`, `vec_dims`), and
 * page-level AEAD / Post-Quantum (`X25519-ML-KEM-768`) encryption.
 *
 * @example
 * ```ts
 * import { Database, packVector } from "kino:db";
 *
 * const db = new Database(":memory:");
 * db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, vec BLOB)");
 * db.run("INSERT INTO items (name, vec) VALUES (?, ?)", "hello", packVector([1, 0, 0]));
 * const row = db.query<{ id: number; name: string }>("SELECT id, name FROM items").get();
 * ```
 */
declare module "kino:db" {
  import type {
    EncapsulateResult,
    HybridKeyPair,
    PqCipher,
  } from "kino:pq";

  export {
    ALGORITHM,
    decapsulate,
    encapsulate,
    generateKeyPair,
    open,
    seal,
    type EncapsulateResult,
    type HybridKeyPair,
    type PqCipher,
  } from "kino:pq";

  /** Supported page-level AEAD ciphers for encrypted SQLite databases. */
  export type DbCipher = "aes-256-gcm" | "chacha20-poly1305";

  /**
   * Encryption configuration accepted by `new Database(path, { encryption })` and {@link Database.rekey}.
   *
   * Supports:
   * - Passphrase string shorthand: `"my-secret"`
   * - 32-byte raw key shorthand: `Uint8Array` / `Buffer` / `ArrayBuffer`
   * - Post-Quantum hybrid key pair: `{ keyPair, cipher? }` or `{ publicKey, secretKey, cipher? }`
   * - Passphrase with options: `{ passphrase, cipher?, iterations? }`
   * - Raw 32-byte key (or 64-char hex) with options: `{ key, cipher? }`
   */
  export type DbEncryptionConfig =
    | false
    | string
    | Uint8Array
    | ArrayBuffer
    | Buffer
    | {
        /** Hybrid key pair produced by `pq.generateKeyPair()`. */
        keyPair: Pick<HybridKeyPair, "publicKey" | "secretKey">;
        /** AEAD page cipher (default `"aes-256-gcm"`). */
        cipher?: DbCipher;
      }
    | {
        /** Hybrid public key bytes (1,216 bytes). */
        publicKey: Uint8Array | ArrayBuffer | Buffer;
        /** Hybrid secret key bytes (2,464 bytes). */
        secretKey: Uint8Array | ArrayBuffer | Buffer;
        /** AEAD page cipher (default `"aes-256-gcm"`). */
        cipher?: DbCipher;
      }
    | {
        /** PBKDF2 passphrase. */
        passphrase: string;
        /** AEAD page cipher (default `"aes-256-gcm"`). */
        cipher?: DbCipher;
        /** PBKDF2-HMAC-SHA256 iteration count (default `100_000`). */
        iterations?: number;
      }
    | {
        /** 32-byte binary key or 64-character hex string. */
        key: string | Uint8Array | ArrayBuffer | Buffer;
        /** AEAD page cipher (default `"aes-256-gcm"`). */
        cipher?: DbCipher;
      };

  /**
   * Options for opening a {@link Database} instance.
   */
  export interface DbOpenOptions {
    /** Open the database in read-only mode. Default: `false`. */
    readonly?: boolean;
    /** Create the database file if it does not exist. Default: `true`. */
    create?: boolean;
    /** Enable Write-Ahead Logging (`PRAGMA journal_mode = WAL`). Default: `true`. */
    wal?: boolean;
    /** Optional page-level AEAD or Post-Quantum encryption configuration. */
    encryption?: DbEncryptionConfig;
  }

  /**
   * Result returned by {@link Database.run} and {@link Statement.run}.
   */
  export interface DbRunResult {
    /** Number of rows inserted, updated, or deleted by the statement. */
    changes: number;
    /** RowID of the most recent successful `INSERT`. */
    lastInsertRowid: number;
  }

  /**
   * Runtime diagnostics and encryption status returned by {@link Database.stats}.
   */
  export interface DbStats {
    /** `true` if the database uses page-level AEAD encryption. */
    encrypted: boolean;
    /** Active cipher display name (e.g. `"AES-256-GCM"`, `"ChaCha20-Poly1305"`, or `"none"`). */
    cipher: string;
    /** Key mode (`"X25519-ML-KEM-768"`, `"passphrase"`, `"raw_key"`, or `"none"`). */
    keyMode: string;
    /** Post-quantum algorithm name if PQ-encrypted, otherwise `null`. */
    pqAlgorithm: string | null;
    /** Current number of cached prepared statements in the LRU cache. */
    stmtCacheLen: number;
    /** Total LRU statement cache hits. */
    stmtCacheHits: number;
    /** Total LRU statement cache misses. */
    stmtCacheMisses: number;
    /** Embedded SQLite library version string. */
    sqliteVersion: string;
  }

  /** JavaScript values accepted as SQLite bind parameters. */
  export type SqlBindValue =
    | string
    | number
    | bigint
    | boolean
    | Uint8Array
    | ArrayBuffer
    | Buffer
    | null
    | undefined;

  /** Positional array or named-parameter object (`$name`, `:name`, `@name`, or `name`). */
  export type SqlBindParams = readonly SqlBindValue[] | Record<string, SqlBindValue>;

  /** Values materialized by SQLite result columns. */
  export type SqlColumnValue = string | number | Buffer | null;

  /**
   * Callable transaction wrapper returned by {@link Database.transaction},
   * with `.deferred`, `.immediate`, and `.exclusive` isolation variants.
   */
  export type TransactionFn<F extends (...args: any[]) => any> = ((
    ...args: Parameters<F>
  ) => ReturnType<F>) & {
    /** Run the transaction using `BEGIN DEFERRED`. */
    deferred: (...args: Parameters<F>) => ReturnType<F>;
    /** Run the transaction using `BEGIN IMMEDIATE`. */
    immediate: (...args: Parameters<F>) => ReturnType<F>;
    /** Run the transaction using `BEGIN EXCLUSIVE`. */
    exclusive: (...args: Parameters<F>) => ReturnType<F>;
  };

  /**
   * Compiled prepared SQLite statement returned by {@link Database.query} or {@link Database.prepare}.
   *
   * @typeParam Row - Row object type returned by `.all()`, `.get()`, and `.iterate()`.
   * @typeParam Params - Positional or named bind parameters accepted on execution.
   * @example
   * ```ts
   * const stmt = db.query<{ id: number; email: string }, [string]>(
   *   "SELECT id, email FROM users WHERE role = ?",
   * );
   * const admins = stmt.all("admin");
   * ```
   */
  export class Statement<
    Row = Record<string, any>,
    Params extends readonly any[] = SqlBindValue[] | [SqlBindParams],
  > {
    private constructor();

    /** Column names in result order for this prepared statement. */
    readonly columnNames: string[];

    /**
     * Execute the statement and return all matching rows as objects.
     *
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns Array of materialized row objects.
     */
    all(...params: Params): Row[];

    /**
     * Execute the statement and return the first matching row, or `null` if none matched.
     *
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns First matching row object, or `null`.
     */
    get(...params: Params): Row | null;

    /**
     * Execute the statement and return all rows as positional column arrays.
     *
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns Matrix of column values per row.
     */
    values(...params: Params): SqlColumnValue[][];

    /**
     * Execute a write/DDL statement and return `{ changes, lastInsertRowid }`.
     *
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns {@link DbRunResult} summary.
     */
    run(...params: Params): DbRunResult;

    /**
     * Execute the statement and return an iterator over the resulting row objects.
     *
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns Iterable iterator of rows.
     */
    iterate(...params: Params): IterableIterator<Row>;

    /**
     * Explicitly release the underlying SQLite prepared statement handle.
     */
    finalize(): void;
  }

  /**
   * Embedded SQLite database connection supporting FTS5, JSON1, vector similarity,
   * WAL mode, online backup, and optional Post-Quantum (`X25519-ML-KEM-768`) page encryption.
   *
   * @example
   * ```ts
   * import { Database } from "kino:db";
   * import * as pq from "kino:pq";
   *
   * const kp = pq.generateKeyPair();
   * const db = new Database("./vault.kdb", { encryption: { keyPair: kp } });
   * db.exec("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)");
   * db.run("INSERT INTO notes (body) VALUES (?)", "encrypted at rest");
   * db.close();
   * ```
   */
  export class Database {
    /**
     * Open a SQLite database file (or `":memory:"` when omitted).
     *
     * @param filename - File path or `":memory:"` (default `":memory:"`).
     * @param options - Open flags and optional page-level encryption config.
     */
    constructor(filename?: string, options?: DbOpenOptions);

    /**
     * Static alias for `new Database(filename, options)`.
     *
     * @param filename - File path or `":memory:"` (default `":memory:"`).
     * @param options - Open flags and optional page-level encryption config.
     */
    static open(filename?: string, options?: DbOpenOptions): Database;

    /** Filename or `":memory:"` passed when opening this database. */
    readonly filename: string;

    /**
     * Execute one or more semicolon-separated SQL statements without returning rows.
     *
     * @param sql - SQL script string.
     * @returns `this` for chaining.
     */
    exec(sql: string): this;

    /**
     * Execute a single SQL statement with optional bound parameters and return change metadata.
     *
     * @param sql - SQL statement string.
     * @param params - Positional bind values, an array, or a named parameter object.
     * @returns {@link DbRunResult} containing `changes` and `lastInsertRowid`.
     */
    run(sql: string, ...params: SqlBindValue[] | [SqlBindParams]): DbRunResult;

    /**
     * Prepare a single SQL statement for repeated execution.
     *
     * @param sql - Single SQL statement string.
     * @returns A compiled {@link Statement}.
     */
    query<
      Row = Record<string, any>,
      Params extends readonly any[] = SqlBindValue[] | [SqlBindParams],
    >(sql: string): Statement<Row, Params>;

    /**
     * Prepare a single SQL statement (alias of {@link query}).
     *
     * @param sql - Single SQL statement string.
     * @returns A compiled {@link Statement}.
     */
    prepare<
      Row = Record<string, any>,
      Params extends readonly any[] = SqlBindValue[] | [SqlBindParams],
    >(sql: string): Statement<Row, Params>;

    /**
     * Wrap a function in an automatic `BEGIN ... COMMIT` (or `ROLLBACK` on throw) transaction.
     *
     * @param fn - Transactional callback.
     * @returns Callable wrapper with `.deferred`, `.immediate`, and `.exclusive` variants.
     * @example
     * ```ts
     * const insertMany = db.transaction((items: string[]) => {
     *   for (const item of items) db.run("INSERT INTO t (v) VALUES (?)", item);
     * });
     * insertMany.immediate(["a", "b"]);
     * ```
     */
    transaction<F extends (...args: any[]) => any>(fn: F): TransactionFn<F>;

    /**
     * Execute a SQLite `PRAGMA` statement (with or without the leading `PRAGMA ` keyword).
     *
     * @param pragmaSql - Pragma expression (e.g. `"journal_mode"`, `"PRAGMA table_info(users)"`).
     * @returns Array of result rows (empty if the pragma produces no rows).
     */
    pragma(pragmaSql: string): Record<string, SqlColumnValue>[];

    /**
     * Re-encrypt an open encrypted database in place with a new key, passphrase, or PQ key pair.
     *
     * @param encryption - New encryption configuration.
     */
    rekey(encryption: DbEncryptionConfig): void;

    /**
     * Perform an online backup of this database to `destPath`.
     *
     * @param destPath - Destination database file path.
     */
    backup(destPath: string): void;

    /**
     * Return encryption, cache, and SQLite engine statistics for this connection.
     *
     * @returns {@link DbStats} object.
     */
    stats(): DbStats;

    /**
     * Finalize all active statements for this handle and close the database connection.
     */
    close(): void;
  }

  /**
   * Pack a numeric vector into a compact little-endian IEEE-754 `float32` `Buffer`
   * for use with Mycelium's built-in SQL vector functions (`vec_cosine`, `vec_l2`, `vec_dims`, etc.).
   *
   * @param values - Array of numbers or `Float32Array` embedding vector.
   * @returns Binary `Buffer` of `values.length * 4` bytes.
   * @example
   * ```ts
   * const blob = packVector([0.1, 0.9, 0.0]);
   * db.run("INSERT INTO docs (vec) VALUES (?)", blob);
   * ```
   */
  export function packVector(values: readonly number[] | Float32Array): Buffer;

  /** Re-exported Post-Quantum cryptography namespace from `"kino:pq"`. */
  export const pq: typeof import("kino:pq");

  export default Database;
}

// =============================================================================
// 7. `kino:sqlite` & `bun:sqlite` — Drop-in SQLite Module Aliases
// =============================================================================

/**
 * Drop-in SQLite module exporting Kino's native {@link Database} class.
 *
 * @example
 * ```ts
 * import { Database } from "kino:sqlite";
 * const db = new Database(":memory:");
 * ```
 */
declare module "kino:sqlite" {
  export {
    Database,
    Statement,
    type DbCipher,
    type DbEncryptionConfig,
    type DbOpenOptions,
    type DbRunResult,
    type DbStats,
    type SqlBindParams,
    type SqlBindValue,
    type SqlColumnValue,
    type TransactionFn,
  } from "kino:db";
  import { Database } from "kino:db";
  export default Database;
}

/**
 * `bun:sqlite`-compatible module alias backed by Kino's native SQLite engine.
 *
 * @example
 * ```ts
 * import { Database } from "bun:sqlite";
 * const db = new Database(":memory:");
 * ```
 */
declare module "bun:sqlite" {
  export {
    Database,
    Statement,
    type DbCipher,
    type DbEncryptionConfig,
    type DbOpenOptions,
    type DbRunResult,
    type DbStats,
    type SqlBindParams,
    type SqlBindValue,
    type SqlColumnValue,
    type TransactionFn,
  } from "kino:db";
  import { Database } from "kino:db";
  export default Database;
}

// =============================================================================
// 8. `kino:code` — Native Rust Source Intelligence (Rayon + Oxc AST)
// =============================================================================

/**
 * Native source-code search, Oxc AST symbol extraction, and span-accurate patching
 * exposed by `kino:code`.
 *
 * @example
 * ```ts
 * import code from "kino:code";
 *
 * const hits = code.grep("TODO", "./src", { extensions: ["ts"] });
 * const syms = code.symbols("./src");
 * ```
 */
declare module "kino:code" {
  /** Options for {@link grep}. */
  export interface CodeGrepOptions {
    /** Case-insensitive search. Default: `false`. */
    ignoreCase?: boolean;
    /** Escape regex metacharacters and match `pattern` literally. Default: `false`. */
    literal?: boolean;
    /** Restrict search to files with these extensions (without leading dot). */
    extensions?: string[];
    /** Maximum number of matches to return. Default: `500`. */
    maxResults?: number;
  }

  /** Single source match returned inside {@link CodeGrepResult.matches}. */
  export interface CodeGrepMatch {
    /** File path relative to `rootDir`. */
    file: string;
    /** 1-based line number. */
    line: number;
    /** 1-based column number. */
    column: number;
    /** Full source text of the matched line. */
    text: string;
  }

  /** Parallel ripgrep-style search result returned by {@link grep}. */
  export interface CodeGrepResult {
    /** Sorted array of matches (by file, line, column). */
    matches: CodeGrepMatch[];
    /** Total number of files scanned. */
    filesScanned: number;
    /** Elapsed time in milliseconds. */
    elapsedMs: number;
  }

  /** Top-level AST declarations extracted from a single file by {@link symbols}. */
  export interface CodeFileSymbols {
    /** File path relative to the scanned directory (or file basename). */
    file: string;
    /** Top-level and exported function names. */
    functions: string[];
    /** Top-level and exported class names. */
    classes: string[];
    /** Top-level and exported TypeScript interface names. */
    interfaces: string[];
    /** Top-level and exported TypeScript type alias names. */
    types: string[];
    /** Top-level and exported enum names. */
    enums: string[];
    /** Top-level and exported variable binding names. */
    variables?: string[];
    /** Exported symbol names (including `"default"`). */
    exports: string[];
    /** Module import specifier strings. */
    imports: string[];
  }

  /** AST symbol inventory returned by {@link symbols}. */
  export interface CodeSymbolsResult {
    /** Per-file symbol summaries. */
    files: CodeFileSymbols[];
    /** Number of source files parsed. */
    filesParsed: number;
    /** Elapsed parse time in milliseconds. */
    elapsedMs: number;
  }

  /** In-memory Oxc AST parse result returned by {@link parse}. */
  export interface CodeParseResult {
    /** `true` if Oxc reported zero syntax diagnostics. */
    ok: boolean;
    /** Human-readable parser diagnostic messages. */
    diagnostics: string[];
    /** Module import specifier strings. */
    imports: string[];
    /** Exported symbol names. */
    exports: string[];
    /** Sorted list of all discovered top-level declaration names. */
    symbols: string[];
    /** Elapsed parse time in milliseconds. */
    elapsedMs: number;
  }

  /** Span-accurate declaration replacement result returned by {@link patch}. */
  export interface CodePatchResult {
    /** `true` when the symbol was found and written to disk. */
    ok: boolean;
    /** Path of the patched file. */
    file: string;
    /** Name of the replaced top-level symbol (or `"default"`). */
    symbol: string;
    /** Byte length of the previous declaration span. */
    oldBytes: number;
    /** Byte length of `newCode`. */
    newBytes: number;
    /** Error message if patching failed. */
    error?: string;
  }

  /**
   * Search source files in parallel for a regex or literal pattern.
   *
   * @param pattern - Regular expression or literal search text.
   * @param rootDir - Directory or file path to search.
   * @param options - Search filtering and limit options.
   * @returns {@link CodeGrepResult} with matches, file count, and timing.
   * @example
   * ```ts
   * const res = grep("Kino\\.serve", "./src", { extensions: ["ts"], maxResults: 50 });
   * ```
   */
  export function grep(
    pattern: string,
    rootDir?: string,
    options?: CodeGrepOptions,
  ): CodeGrepResult;

  /**
   * Parse a file or directory tree with Oxc and extract top-level symbols, imports, and exports.
   *
   * @param pathOrDir - File or directory path to analyze.
   * @returns {@link CodeSymbolsResult}.
   * @example
   * ```ts
   * const { files } = symbols("./src");
   * ```
   */
  export function symbols(pathOrDir: string): CodeSymbolsResult;

  /**
   * Parse an in-memory TypeScript/JavaScript source string with Oxc.
   *
   * @param source - Source text to parse.
   * @param filename - Virtual filename used to infer JS/TS/JSX/TSX mode (default `"source.ts"`).
   * @returns {@link CodeParseResult}.
   * @example
   * ```ts
   * const parsed = parse("export const x: number = 1;", "sample.ts");
   * ```
   */
  export function parse(source: string, filename?: string): CodeParseResult;

  /**
   * Replace the exact AST byte span of a top-level declaration in a file on disk.
   *
   * @param filePath - Path to the target source file.
   * @param symbolName - Top-level symbol name (or `"default"`) to replace.
   * @param newCode - Replacement source code for that declaration.
   * @returns {@link CodePatchResult} with byte delta metrics.
   * @example
   * ```ts
   * patch("./src/math.ts", "add", "export function add(a: number, b: number) { return a + b; }");
   * ```
   */
  export function patch(filePath: string, symbolName: string, newCode: string): CodePatchResult;

  const codeDefault: {
    grep: typeof grep;
    symbols: typeof symbols;
    parse: typeof parse;
    patch: typeof patch;
  };
  export default codeDefault;
}

// =============================================================================
// 9. `kino:test` — Built-in Test Runner, Matchers, Mocks & Lifecycle Hooks
// =============================================================================

/**
 * Kino's built-in Jest/Bun-compatible test runner, assertion matchers,
 * lifecycle hooks, and mock/spy utilities.
 *
 * @example
 * ```ts
 * import { describe, test, expect, beforeEach } from "kino:test";
 *
 * describe("math", () => {
 *   test("adds numbers", () => {
 *     expect(1 + 2).toBe(3);
 *   });
 * });
 * ```
 */
declare module "kino:test" {
  /** Test or hook callback (sync, async Promise, or `done`-callback style). */
  export type TestFn =
    | (() => void | Promise<void>)
    | ((done: (err?: unknown) => void) => void);

  /**
   * Assertion matchers returned by `expect(value)` (and its `.not` negation).
   */
  export interface Matchers<T = unknown, R = void> {
    /** Negate the assertion of the following matcher. */
    readonly not: Matchers<T, R>;
    /** Unwrap a fulfilled Promise and apply the next matcher asynchronously. */
    readonly resolves: Matchers<Awaited<T>, Promise<void>>;
    /** Unwrap a rejected Promise and apply the next matcher asynchronously. */
    readonly rejects: Matchers<unknown, Promise<void>>;

    /** Assert strict identity equality via `Object.is(received, expected)`. */
    toBe(expected: unknown): R;
    /** Assert recursive structural deep equality. */
    toEqual(expected: unknown): R;
    /** Assert strict deep equality including prototype and sparse array slots. */
    toStrictEqual(expected: unknown): R;
    /** Assert `Boolean(received) === true`. */
    toBeTruthy(): R;
    /** Assert `!received`. */
    toBeFalsy(): R;
    /** Assert `received !== undefined`. */
    toBeDefined(): R;
    /** Assert `received === undefined`. */
    toBeUndefined(): R;
    /** Assert `received === null`. */
    toBeNull(): R;
    /** Assert `Number.isNaN(received)`. */
    toBeNaN(): R;
    /** Assert `received > expected`. */
    toBeGreaterThan(expected: number): R;
    /** Assert `received >= expected`. */
    toBeGreaterThanOrEqual(expected: number): R;
    /** Assert `received < expected`. */
    toBeLessThan(expected: number): R;
    /** Assert `received <= expected`. */
    toBeLessThanOrEqual(expected: number): R;
    /** Assert `|received - expected| < 10^-digits / 2` (default `digits = 2`). */
    toBeCloseTo(expected: number, digits?: number): R;
    /** Assert that a string, array, `Set`, or iterable contains `expected`. */
    toContain(expected: unknown): R;
    /** Assert that an array or iterable contains an item deeply equal to `expected`. */
    toContainEqual(expected: unknown): R;
    /** Assert `received.length === expected` (or `.size === expected`). */
    toHaveLength(expected: number): R;
    /** Assert that a string, array, collection, or object has zero length/keys. */
    toBeEmpty(): R;
    /** Assert that `String(received)` matches a `RegExp` or contains a substring. */
    toMatch(expected: string | RegExp): R;
    /** Assert that a string begins with `expected`. */
    toStartWith(expected: string): R;
    /** Assert that a string ends with `expected`. */
    toEndWith(expected: string): R;
    /** Assert that a string includes `expected`. */
    toInclude(expected: string): R;
    /** Assert `Array.isArray(received)`. */
    toBeArray(): R;
    /** Assert `typeof received === "string"`. */
    toBeString(): R;
    /** Assert `typeof received === "number" && !Number.isNaN(received)`. */
    toBeNumber(): R;
    /** Assert `typeof received === "boolean"`. */
    toBeBoolean(): R;
    /** Assert `typeof received === "function"`. */
    toBeFunction(): R;
    /** Assert that `received` equals at least one element of `expected` via `Object.is`. */
    toBeOneOf(expected: readonly unknown[]): R;
    /** Assert that `received` contains all properties/sub-objects present in `expected`. */
    toMatchObject(expected: Record<string, unknown> | readonly unknown[]): R;
    /**
     * Assert that `received` has property path `keyPath` (dot-separated string or path array),
     * optionally deep-equal to `value`.
     */
    toHaveProperty(
      keyPath: string | number | readonly (string | number)[],
      value?: unknown,
    ): R;
    /** Assert `received instanceof expected`. */
    toBeInstanceOf(expected: unknown): R;
    /** Assert that calling `received()` throws, optionally matching a message, regex, or Error class. */
    toThrow(
      expected?: string | RegExp | Error | (abstract new (...args: any[]) => Error),
    ): R;
    /** Assert that a mock/spy function was called at least once. */
    toHaveBeenCalled(): R;
    /** Assert that a mock/spy function was called exactly `expected` times. */
    toHaveBeenCalledTimes(expected: number): R;
    /** Assert that at least one mock call matched `expectedArgs`. */
    toHaveBeenCalledWith(...expectedArgs: unknown[]): R;
    /** Assert that the most recent mock call matched `expectedArgs`. */
    toHaveBeenLastCalledWith(...expectedArgs: unknown[]): R;
    /** Assert that at least one mock invocation returned a value deeply equal to `expected`. */
    toHaveReturnedWith(expected: unknown): R;
  }

  /**
   * Assertion entry point with asymmetric matcher helpers.
   */
  export interface Expect {
    /**
     * Create an assertion wrapper around `value`.
     *
     * @param value - Actual value to assert against.
     * @returns {@link Matchers} chain.
     */
    <T = unknown>(value: T): Matchers<T>;
    /** Matches any non-nullish value (`value !== null && value !== undefined`). */
    anything(): unknown;
    /** Matches any value that is an instance of or primitive matching `constructor`. */
    any(constructor: unknown): unknown;
    /** Asymmetric matcher for strings matching `pattern`. */
    stringMatching(pattern: string | RegExp): unknown;
    /** Asymmetric matcher for strings containing `substring`. */
    stringContaining(substring: string): unknown;
    /** Asymmetric matcher for objects containing the subset `value`. */
    objectContaining(value: Record<string, unknown>): unknown;
    /** Asymmetric matcher for arrays containing every element in `values`. */
    arrayContaining(values: readonly unknown[]): unknown;
  }

  /** Primary assertion function and asymmetric matcher namespace. */
  export const expect: Expect;

  /** Recorded mock invocation metadata on {@link MockFn.mock}. */
  export interface MockState<TArgs extends any[] = any[], TReturn = any> {
    /** Argument lists for every call made to this mock. */
    calls: TArgs[];
    /** Outcomes (`return` or `throw`) for every call. */
    results: Array<{ type: "return" | "throw"; value: TReturn | unknown }>;
    /** `this` binding values for every call. */
    instances: unknown[];
  }

  /**
   * Mock or spy function created via {@link mock}, {@link spyOn}, `jest.fn`, or `vi.fn`.
   */
  export interface MockFn<TArgs extends any[] = any[], TReturn = any> {
    (...args: TArgs): TReturn;
    /** Recorded call history, results, and `this` contexts. */
    readonly mock: MockState<TArgs, TReturn>;
    /** Set the default implementation used on subsequent calls. */
    mockImplementation(fn: (...args: TArgs) => TReturn): this;
    /** Queue a one-time implementation for the next call. */
    mockImplementationOnce(fn: (...args: TArgs) => TReturn): this;
    /** Set a constant return value for subsequent calls. */
    mockReturnValue(value: TReturn): this;
    /** Queue a one-time return value for the next call. */
    mockReturnValueOnce(value: TReturn): this;
    /** Set a resolved Promise return value for subsequent calls. */
    mockResolvedValue(value: Awaited<TReturn>): this;
    /** Queue a one-time resolved Promise return value for the next call. */
    mockResolvedValueOnce(value: Awaited<TReturn>): this;
    /** Set a rejected Promise return value for subsequent calls. */
    mockRejectedValue(error: unknown): this;
    /** Queue a one-time rejected Promise return value for the next call. */
    mockRejectedValueOnce(error: unknown): this;
    /** Clear recorded calls, results, and instances without resetting implementation. */
    mockClear(): this;
    /** Clear recorded history and reset implementation to `undefined`. */
    mockReset(): this;
    /** Restore the original method (for spies) and clear mock state. */
    mockRestore(): this;
  }

  /**
   * Create a standalone mock function, optionally backed by `impl`.
   *
   * @param impl - Optional default implementation function.
   * @returns A {@link MockFn} wrapper.
   */
  export function mock<TArgs extends any[] = any[], TReturn = any>(
    impl?: (...args: TArgs) => TReturn,
  ): MockFn<TArgs, TReturn>;

  /**
   * Spy on `obj[method]`, forwarding calls to the original method until overridden or restored.
   *
   * @param obj - Target object.
   * @param method - Property key of the method to spy on.
   * @returns A {@link MockFn} spy.
   */
  export function spyOn<T extends object, K extends keyof T>(
    obj: T,
    method: K,
  ): MockFn<
    T[K] extends (...args: infer A) => any ? A : any[],
    T[K] extends (...args: any[]) => infer R ? R : any
  >;

  /** Jest-compatible mock helper namespace. */
  export const jest: {
    fn: typeof mock;
    spyOn: typeof spyOn;
    restoreAllMocks(): void;
  };

  /** Vitest-compatible alias of {@link jest}. */
  export const vi: typeof jest;

  /**
   * Suite registration function (`describe`, `.skip`, `.only`, `.skipIf`, `.if`, `.each`).
   */
  export interface DescribeFunction {
    /** Register a test suite block. */
    (name: string, fn: () => void): void;
    /** Skip all tests in this suite. */
    skip(name: string, fn: () => void): void;
    /** Run only this suite (and any other `.only` tests/suites). */
    only(name: string, fn: () => void): void;
    /** Conditionally skip this suite when `condition` is truthy. */
    skipIf(condition: boolean): DescribeFunction;
    /** Conditionally run this suite when `condition` is truthy. */
    if(condition: boolean): DescribeFunction;
    /** Parameterize a suite over an array of test cases. */
    each<T extends readonly unknown[]>(
      cases: T,
    ): (name: string, fn: (...args: any[]) => void) => void;
  }

  /**
   * Test case registration function (`test`/`it`, `.skip`, `.only`, `.todo`, `.skipIf`, `.if`, `.each`).
   */
  export interface TestFunction {
    /**
     * Register a test case.
     *
     * @param name - Descriptive test name.
     * @param fn - Test implementation.
     * @param timeoutOrOpts - Timeout in milliseconds or `{ timeout }`. Default: `5000`.
     */
    (name: string, fn: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
    /** Skip this test case. */
    skip(name: string, fn?: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
    /** Run only this test case (alongside other `.only` entries). */
    only(name: string, fn: TestFn, timeoutOrOpts?: number | { timeout?: number }): void;
    /** Mark a planned test case as TODO without failing the suite. */
    todo(name: string): void;
    /** Conditionally skip this test when `condition` is truthy. */
    skipIf(condition: boolean): TestFunction;
    /** Conditionally run this test when `condition` is truthy. */
    if(condition: boolean): TestFunction;
    /** Parameterize a test over an array of input rows. */
    each<T extends readonly unknown[]>(
      cases: T,
    ): (
      name: string,
      fn: (...args: any[]) => void | Promise<void>,
      timeoutOrOpts?: number | { timeout?: number },
    ) => void;
  }

  /** Define a group of related tests. */
  export const describe: DescribeFunction;
  /** Define an individual test case. */
  export const test: TestFunction;
  /** Alias of {@link test}. */
  export const it: TestFunction;

  /** Register a hook to run once before any test in the current suite. */
  export function beforeAll(fn: TestFn): void;
  /** Register a hook to run once after all tests in the current suite complete. */
  export function afterAll(fn: TestFn): void;
  /** Register a hook to run before every test in the current suite and child suites. */
  export function beforeEach(fn: TestFn): void;
  /** Register a hook to run after every test in the current suite and child suites. */
  export function afterEach(fn: TestFn): void;

  const testDefault: {
    describe: typeof describe;
    test: typeof test;
    it: typeof it;
    expect: typeof expect;
    beforeAll: typeof beforeAll;
    afterAll: typeof afterAll;
    beforeEach: typeof beforeEach;
    afterEach: typeof afterEach;
    mock: typeof mock;
    spyOn: typeof spyOn;
    jest: typeof jest;
    vi: typeof vi;
  };
  export default testDefault;
}

/**
 * `bun:test`-compatible module alias backed by Kino's built-in test runner (`kino:test`).
 *
 * @example
 * ```ts
 * import { describe, test, expect } from "bun:test";
 *
 * describe("math", () => {
 *   test("adds numbers", () => {
 *     expect(1 + 2).toBe(3);
 *   });
 * });
 * ```
 */
declare module "bun:test" {
  export {
    describe,
    test,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach,
    afterEach,
    mock,
    spyOn,
    jest,
    vi,
    type TestFn,
    type Matchers,
    type Expect,
    type MockState,
    type MockFn,
    type DescribeFunction,
    type TestFunction,
  } from "kino:test";
  import testDefault from "kino:test";
  export default testDefault;
}
