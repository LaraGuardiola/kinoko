// Hub-First readiness helpers for locating, checking, persisting state, and auto-starting `kinoko serve`.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { userHome } from "../home.ts";

export interface HubStatus {
  alive: boolean;
  pid?: number;
  url?: string;
}

export interface HubState {
  pid: number;
  port: number;
  socket: string;
  startedAt: number;
  url?: string;
}

export interface HubUrlOptions {
  host?: string;
  port?: number;
  home?: string;
  protocol?: "http" | "https" | "ws" | "wss";
}

export interface EnsureHubOptions {
  port?: number;
  host?: string;
  socketPath?: string;
  home?: string;
  timeoutMs?: number;
  autoStart?: boolean;
  command?: string[];
  probe?: (url: string) => Promise<boolean>;
}

export interface EnsureHubResult {
  alive: boolean;
  socketPath: string;
  url?: string;
  pid?: number;
  started?: boolean;
}

interface ServeInfo {
  pid?: number;
  url?: string;
}

const DEFAULT_HUB_PORT = 7878;
const DEFAULT_HUB_HOST = "127.0.0.1";

function resolveHome(home?: string): string {
  return home ?? userHome();
}

/**
 * Resolve the hub IPC socket path: prefers `$XDG_RUNTIME_DIR/kinoko/hub.sock` when present,
 * falling back to `~/.kinoko/serve.sock` (or a named pipe on Windows).
 */
export function hubSocketPath(home?: string): string {
  const baseHome = resolveHome(home);
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\kinoko-serve-${Kino.hash(baseHome.toLowerCase()).toString(36)}`;
  }
  const xdgRuntimeDir = process.env.XDG_RUNTIME_DIR;
  if (xdgRuntimeDir) {
    const xdgSock = join(xdgRuntimeDir, "kinoko", "hub.sock");
    if (existsSync(xdgSock)) return xdgSock;
  }
  return join(baseHome, ".kinoko", "serve.sock");
}

/** Path to the hub's PID file (`~/.kinoko/serve.pid`). */
export function hubPidPath(home?: string): string {
  return join(resolveHome(home), ".kinoko", "serve.pid");
}

/** Path to the hub's structured state file (`~/.kinoko/hub.json`). */
export function hubStatePath(home?: string): string {
  return join(resolveHome(home), ".kinoko", "hub.json");
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number.parseInt(trimmed, 10);
  return pid > 0 ? pid : undefined;
}

function parseHubState(raw: string): HubState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<HubState>;
    if (
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.port !== "number" ||
      !Number.isInteger(parsed.port) ||
      parsed.port < 0 ||
      typeof parsed.socket !== "string" ||
      typeof parsed.startedAt !== "number" ||
      !Number.isFinite(parsed.startedAt)
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      port: parsed.port,
      socket: parsed.socket,
      startedAt: parsed.startedAt,
      ...(typeof parsed.url === "string" && parsed.url !== "" ? { url: parsed.url } : {}),
    };
  } catch {
    return null;
  }
}

function readHubStateSync(home?: string): HubState | null {
  try {
    const raw = readFileSync(hubStatePath(home), "utf8");
    return parseHubState(raw);
  } catch {
    return null;
  }
}

/** Read `~/.kinoko/hub.json` if present and valid; otherwise returns `null`. */
export async function readHubState(home?: string): Promise<HubState | null> {
  const raw = await readFile(hubStatePath(home), "utf8").catch(() => undefined);
  if (!raw) return null;
  return parseHubState(raw);
}

/** Atomically write `~/.kinoko/hub.json` with strict `0o600` permissions. */
export async function writeHubState(state: HubState): Promise<string>;
export async function writeHubState(home: string | undefined, state: HubState): Promise<string>;
export async function writeHubState(
  homeOrState: string | HubState | undefined,
  maybeState?: HubState,
): Promise<string> {
  const hasHome = typeof homeOrState === "string" || maybeState !== undefined;
  const home = hasHome ? (homeOrState as string | undefined) : undefined;
  const state = (hasHome ? maybeState : homeOrState) as HubState;
  const path = hubStatePath(home);
  const dir = dirname(path);

  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(dir, 0o700);

  const payload: HubState = {
    pid: state.pid,
    port: state.port,
    socket: state.socket,
    startedAt: state.startedAt,
    ...(typeof state.url === "string" && state.url !== "" ? { url: state.url } : {}),
  };

  const tmpPath = `${path}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") await chmod(tmpPath, 0o600);
  await rename(tmpPath, path);
  if (process.platform !== "win32") await chmod(path, 0o600);
  return path;
}

/** Resolve the HTTP or WebSocket base URL for the local Kinoko hub. */
export function hubUrl(opts?: HubUrlOptions): string {
  const protocol = opts?.protocol ?? "http";
  const host = opts?.host ?? DEFAULT_HUB_HOST;
  if (opts?.port !== undefined) {
    return `${protocol}://${host}:${opts.port}`;
  }
  const state = readHubStateSync(opts?.home);
  if (state) {
    if (state.url && opts?.protocol === undefined && opts?.host === undefined) {
      return state.url;
    }
    return `${protocol}://${host}:${state.port}`;
  }
  const envPort = Number.parseInt(process.env.KINOKO_HUB_PORT ?? "", 10);
  const port = Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_HUB_PORT;
  return `${protocol}://${host}:${port}`;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function probeHubHealth(url: string, timeoutMs: number): Promise<boolean> {
  const base = url.replace(/\/+$/, "");
  for (const endpoint of ["/api/hub/status", "/v1/health"]) {
    try {
      const res = await fetch(`${base}${endpoint}`, {
        signal: AbortSignal.timeout(Math.max(100, timeoutMs)),
      });
      if (res.ok) return true;
    } catch {
      // Try next endpoint or report unreachable.
    }
  }
  return false;
}

function defaultHubCommand(port: number): string[] {
  const main = typeof Kino !== "undefined" ? Kino.main : "";
  const isSource = main.endsWith(".ts");
  const base = isSource ? [process.execPath, "run", main] : [process.execPath];
  return [...base, "serve", "--local", "--no-lan", "--no-tailscale", "--port", String(port)];
}

/**
 * Check whether the `kinoko serve` hub is alive using `serve.pid`, `serve-info.json`,
 * `hub.json`, and `process.kill(pid, 0)`.
 */
export async function isHubAlive(home?: string): Promise<HubStatus> {
  const baseHome = resolveHome(home);
  const [pidText, infoText, hubState] = await Promise.all([
    readFile(hubPidPath(baseHome), "utf8").catch(() => undefined),
    readFile(join(baseHome, ".kinoko", "serve-info.json"), "utf8").catch(() => undefined),
    readHubState(baseHome),
  ]);

  let info: ServeInfo | undefined;
  if (infoText) {
    try {
      info = JSON.parse(infoText) as ServeInfo;
    } catch {
      info = undefined;
    }
  }

  const pidFromFile = parsePositiveInt(pidText);
  const pidFromInfo = typeof info?.pid === "number" && Number.isInteger(info.pid) && info.pid > 0 ? info.pid : undefined;
  const pid = pidFromFile ?? pidFromInfo ?? hubState?.pid;
  if (pid === undefined || !processAlive(pid)) {
    return { alive: false };
  }

  const url =
    typeof info?.url === "string" && info.url !== ""
      ? info.url
      : hubState
        ? (hubState.url ?? `http://${DEFAULT_HUB_HOST}:${hubState.port}`)
        : undefined;

  return {
    alive: true,
    pid,
    ...(url !== undefined ? { url } : {}),
  };
}

/**
 * Ensure the local Kinoko hub is reachable. Checks `isHubAlive`, `hub.json`, and HTTP health;
 * when `autoStart: true`, launches the hub daemon detached in the background and waits until
 * ready or `timeoutMs` elapses.
 */
export async function ensureHubRunning(opts?: EnsureHubOptions): Promise<EnsureHubResult> {
  const baseHome = resolveHome(opts?.home);
  const timeoutMs = opts?.timeoutMs ?? 1500;
  const host = opts?.host ?? DEFAULT_HUB_HOST;
  const [status, state] = await Promise.all([isHubAlive(baseHome), readHubState(baseHome)]);
  const socketPath = opts?.socketPath ?? state?.socket ?? hubSocketPath(baseHome);
  const resolvedPort = opts?.port ?? state?.port;
  const candidateUrl =
    opts?.port !== undefined
      ? hubUrl({ host, port: opts.port })
      : (status.url ?? (state ? (state.url ?? hubUrl({ host, port: state.port })) : undefined));

  if (status.alive) {
    return {
      alive: true,
      socketPath,
      ...(candidateUrl !== undefined ? { url: candidateUrl } : {}),
      ...(status.pid !== undefined ? { pid: status.pid } : {}),
      started: false,
    };
  }

  const checkHealth = opts?.probe ?? ((url: string) => probeHubHealth(url, Math.min(timeoutMs, 500)));
  if (candidateUrl !== undefined && (await checkHealth(candidateUrl))) {
    return {
      alive: true,
      socketPath,
      url: candidateUrl,
      started: false,
    };
  }

  if (opts?.autoStart !== true) {
    return {
      alive: false,
      socketPath,
      ...(candidateUrl !== undefined ? { url: candidateUrl } : {}),
      started: false,
    };
  }

  const targetPort = resolvedPort ?? DEFAULT_HUB_PORT;
  const targetUrl = hubUrl({ host, port: targetPort });
  const cmd = opts.command ?? defaultHubCommand(targetPort);
  const [exe, ...args] = cmd;
  if (!exe) {
    return { alive: false, socketPath, url: targetUrl, started: false };
  }

  try {
    const child = spawn(exe, args, {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, HOME: baseHome },
    });
    child.unref();
  } catch {
    return { alive: false, socketPath, url: targetUrl, started: false };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const nextStatus = await isHubAlive(baseHome);
    if (nextStatus.alive) {
      return {
        alive: true,
        socketPath,
        url: nextStatus.url ?? targetUrl,
        ...(nextStatus.pid !== undefined ? { pid: nextStatus.pid } : {}),
        started: true,
      };
    }
    if (await checkHealth(targetUrl)) {
      return {
        alive: true,
        socketPath,
        url: targetUrl,
        started: true,
      };
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  return { alive: false, socketPath, url: targetUrl, started: false };
}
