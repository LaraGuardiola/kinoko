// Places Kinoko's mushroom mark in Omarchy's Agents plugin (`assets/kinoko.svg`).
// The SVG is imported from assets/kinoko.svg so the compiled binary carries it with no extra download.

import { access, constants, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import kinokoSvg from "../assets/kinoko.svg" with { type: "text" };
import { userHome } from "./home.ts";

export const KINOKO_ICON_SVG = kinokoSvg;

export interface OmarchyIconOptions {
  home?: string;
  /** Clone built-in `omarchy.agents` when Omarchy is present and no user clone exists yet. */
  allowClone?: boolean;
  /** Override the built-in Omarchy agents plugin path (for tests). */
  stockDir?: string;
  /** Override how `omarchy plugin clone omarchy.agents` runs (for tests). */
  cloneAgents?: (signal?: AbortSignal) => Promise<boolean>;
  signal?: AbortSignal;
}

export interface OmarchyIconResult {
  installed: string[];
  unchanged: string[];
  cloned: boolean;
  note?: string;
}

const AGENTS_PLUGIN_ID = "omarchy.agents";
const CLONE_TIMEOUT_MS = 15_000;

const configHome = (home: string): string =>
  home === userHome() && process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : join(home, ".config");
const stateHome = (home: string): string =>
  home === userHome() && process.env.XDG_STATE_HOME ? process.env.XDG_STATE_HOME : join(home, ".local", "state");
const defaultStockDir = (): string =>
  join(process.env.OMARCHY_PATH || "/usr/share/omarchy", "shell", "plugins", "agents");

const isDir = (path: string): Promise<boolean> =>
  stat(path).then((s) => s.isDirectory()).catch(() => false);

const isWritableDir = async (path: string): Promise<boolean> => {
  if (!(await isDir(path))) return false;
  return access(path, constants.W_OK).then(() => true).catch(() => false);
};

async function isAgentsPlugin(dir: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as {
      id?: unknown;
      omarchy?: { clonedFrom?: unknown };
    };
    return manifest.omarchy?.clonedFrom === AGENTS_PLUGIN_ID || manifest.id === AGENTS_PLUGIN_ID;
  } catch {
    return false;
  }
}

async function findUserAgentsPlugins(configDir: string): Promise<string[]> {
  const pluginsDir = join(configDir, "omarchy", "plugins");
  const entries = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
  const checked = await Promise.all(
    entries.map(async (entry) => {
      if (entry.name.startsWith(".")) return undefined;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) return undefined;
      const dir = join(pluginsDir, entry.name);
      return (await isAgentsPlugin(dir)) ? dir : undefined;
    }),
  );
  return checked.filter((dir): dir is string => dir !== undefined).toSorted();
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, content, "utf8");
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function defaultCloneAgents(home: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  const bin = Kino.which("omarchy");
  if (!bin) return false;
  try {
    const proc = Kino.spawn([bin, "plugin", "clone", AGENTS_PLUGIN_ID], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      env: home === userHome() ? process.env : { ...process.env, HOME: home },
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, CLONE_TIMEOUT_MS);
    const onAbort = () => proc.kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const code = await proc.exited;
      return code === 0 && !timedOut && !signal?.aborted;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  } catch {
    return false;
  }
}

/** Ensures `assets/kinoko.svg` is placed in Omarchy's Agents plugin when Omarchy is installed. */
export async function installOmarchyIcon(options: OmarchyIconOptions = {}): Promise<OmarchyIconResult> {
  const home = options.home ?? userHome();
  const configDir = configHome(home);
  const omarchyPresent = (await isDir(join(configDir, "omarchy"))) || (await isDir(join(stateHome(home), "omarchy")));
  if (!omarchyPresent) return { installed: [], unchanged: [], cloned: false };

  const stockDir = options.stockDir ?? (home === userHome() ? defaultStockDir() : undefined);
  let targets = await findUserAgentsPlugins(configDir);
  if (stockDir && (await isWritableDir(join(stockDir, "assets"))) && !targets.includes(stockDir)) {
    targets.push(stockDir);
  }

  let cloned = false;
  if (targets.length === 0 && options.allowClone && stockDir && (await isDir(stockDir))) {
    const clone = options.cloneAgents ?? ((signal) => defaultCloneAgents(home, signal));
    const ok = await clone(options.signal);
    if (ok) {
      cloned = true;
      targets = await findUserAgentsPlugins(configDir);
    }
    if (targets.length === 0) {
      return {
        installed: [],
        unchanged: [],
        cloned,
        note: "could not clone omarchy.agents right now; run `omarchy plugin clone omarchy.agents` once Omarchy is running, then run `kinoko --install-omarchy-icon`",
      };
    }
  }

  const installed: string[] = [];
  const unchanged: string[] = [];
  const outcomes = await Promise.all(
    targets.map(async (dir) => {
      const dest = join(dir, "assets", "kinoko.svg");
      const existing = await readFile(dest, "utf8").catch(() => undefined);
      if (existing === KINOKO_ICON_SVG) return { dest, status: "unchanged" as const };
      await writeAtomic(dest, KINOKO_ICON_SVG);
      return { dest, status: "installed" as const };
    }),
  );
  for (const outcome of outcomes) {
    if (outcome.status === "installed") installed.push(outcome.dest);
    else unchanged.push(outcome.dest);
  }
  return { installed, unchanged, cloned };
}
