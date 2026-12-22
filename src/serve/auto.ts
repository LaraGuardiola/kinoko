// Hub-First readiness helpers for locating and checking a running `kinoko serve` hub.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { userHome } from "../home.ts";

export interface HubStatus {
  alive: boolean;
  pid?: number;
  url?: string;
}

interface ServeInfo {
  pid?: number;
  url?: string;
}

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

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const pid = Number.parseInt(trimmed, 10);
  return pid > 0 ? pid : undefined;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/**
 * Check whether the `kinoko serve` hub is alive using `serve.pid`, `process.kill(pid, 0)`,
 * and optional `serve-info.json` metadata.
 */
export async function isHubAlive(home?: string): Promise<HubStatus> {
  const baseHome = resolveHome(home);
  const pidText = await readFile(hubPidPath(baseHome), "utf8").catch(() => undefined);
  const infoText = await readFile(join(baseHome, ".kinoko", "serve-info.json"), "utf8").catch(() => undefined);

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
  const pid = pidFromFile ?? pidFromInfo;
  if (pid === undefined || !processAlive(pid)) {
    return { alive: false };
  }

  return {
    alive: true,
    pid,
    ...(typeof info?.url === "string" && info.url !== "" ? { url: info.url } : {}),
  };
}
