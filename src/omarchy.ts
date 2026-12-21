// Omarchy's Agents panel reads one JSON record per agent from
// ~/.local/state/omarchy/agents/usage and draws whatever appears there. Kinoko
// keeps its own record from the append-only session logs: daily and all-time
// tokens per model, plus what they would cost on Qwen4 35B's online API.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { userHome } from "./home.ts";
import { installOmarchyIcon } from "./omarchy-icon.ts";

export interface TokenBucket {
  inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number;
}
interface DayUsage { prompts: number; models: Record<string, TokenBucket> }
interface FileUsage { size: number; mtimeMs: number; prompts: number; models: Record<string, TokenBucket>; days: Record<string, DayUsage> }
interface CacheFile { version: number; files: Record<string, FileUsage> }

const CACHE_VERSION = 1;
const SAVINGS_MODEL = "qwen4-35b-a3b";
// Alibaba Cloud Model Studio, Singapore (International), list price, Dec 2026.
const SAVINGS_RATES = { input: 0.06, output: 0.36, cacheRead: 0.003, cacheWrite: 0.075 };
const caches = new Map<string, Record<string, FileUsage>>();
const queues = new Map<string, Promise<void>>();

const stateHome = (home: string): string =>
  home === userHome() && process.env.XDG_STATE_HOME ? process.env.XDG_STATE_HOME : join(home, ".local", "state");
const cacheHome = (home: string): string =>
  home === userHome() && process.env.XDG_CACHE_HOME ? process.env.XDG_CACHE_HOME : join(home, ".cache");
const usageDir = (home: string): string => join(stateHome(home), "omarchy", "agents", "usage");
const cachePath = (home: string): string => join(cacheHome(home), "kinoko", "omarchy-usage-cache.json");

const emptyBucket = (): TokenBucket => ({ inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });

function addBucket(target: TokenBucket, bucket: TokenBucket): void {
  target.inputTokens += bucket.inputTokens;
  target.outputTokens += bucket.outputTokens;
  target.cacheReadInputTokens += bucket.cacheReadInputTokens;
  target.cacheCreationInputTokens += bucket.cacheCreationInputTokens;
}

const totalTokens = (b: TokenBucket): number =>
  b.inputTokens + b.outputTokens + b.cacheReadInputTokens + b.cacheCreationInputTokens;

function number(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function modelName(raw: unknown): string {
  const value = String(raw ?? "").trim();
  return value === "" ? "unknown" : ((value.split(/[\\/]/).at(-1) ?? value).replace(/\.gguf$/i, ""));
}

function dateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function recentDates(now: number): string[] {
  const d = new Date(now);
  return Array.from({ length: 7 }, (_, i) =>
    dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (6 - i)).getTime()));
}

const round = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits;

function costUsd(models: Record<string, TokenBucket>): number {
  let total = 0;
  for (const b of Object.values(models)) {
    total += (b.inputTokens * SAVINGS_RATES.input + b.outputTokens * SAVINGS_RATES.output +
      b.cacheReadInputTokens * SAVINGS_RATES.cacheRead + b.cacheCreationInputTokens * SAVINGS_RATES.cacheWrite) / 1_000_000;
  }
  return total;
}

function parseFile(text: string, fallbackAt: number): Omit<FileUsage, "size" | "mtimeMs"> {
  let created = fallbackAt;
  let model = "unknown";
  let prompts = 0;
  const models: Record<string, TokenBucket> = {};
  const days: Record<string, DayUsage> = {};
  for (const line of text.split("\n")) {
    if (!line.includes('"type":"session"') && !line.includes('"type":"model"') && !line.includes('"usage":')) continue;
    let record: Record<string, unknown>;
    try { record = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (record.type === "session") {
      const meta = record.meta as Record<string, unknown> | undefined;
      if (typeof meta?.created === "number" && Number.isFinite(meta.created)) created = meta.created;
      if (typeof meta?.model === "string") model = modelName(meta.model);
      continue;
    }
    if (record.type === "model") {
      if (typeof record.model === "string") model = modelName(record.model);
      continue;
    }
    if (record.type !== "message") continue;
    const message = record.message as Record<string, unknown> | undefined;
    const usage = message?.usage as Record<string, unknown> | undefined;
    if (message?.role !== "assistant" || !usage) continue;
    const input = number(usage.input);
    const output = number(usage.output);
    const cacheRead = number(usage.cacheRead);
    const cacheWrite = number(usage.cacheWrite);
    const bucket: TokenBucket = {
      inputTokens: Math.max(0, input - cacheRead - cacheWrite), outputTokens: output,
      cacheReadInputTokens: cacheRead, cacheCreationInputTokens: cacheWrite,
    };
    if (totalTokens(bucket) <= 0) continue;
    const at = typeof record.at === "number" && Number.isFinite(record.at) ? record.at : created;
    const day = dateKey(at);
    addBucket((models[model] ??= emptyBucket()), bucket);
    const dayUsage = (days[day] ??= { prompts: 0, models: {} });
    dayUsage.prompts++;
    addBucket((dayUsage.models[model] ??= emptyBucket()), bucket);
    prompts++;
  }
  return { prompts, models, days };
}

async function sessionFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sessionFiles(path);
    return entry.isFile() && entry.name.endsWith(".jsonl") ? [path] : [];
  }));
  return nested.flat();
}

async function readCache(file: string): Promise<Record<string, FileUsage>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as CacheFile;
    if (parsed.version === CACHE_VERSION && parsed.files && typeof parsed.files === "object") return parsed.files;
  } catch {
    // First run, or an older cache shape: rebuild from the sessions.
  }
  return {};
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

function usableCache(previous: Record<string, FileUsage>, path: string, stats: { size: number; mtimeMs: number }): FileUsage | undefined {
  const cached = previous[path];
  return cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs ? cached : undefined;
}

async function scanBatch(paths: string[], previous: Record<string, FileUsage>, next: Record<string, FileUsage>, start = 0): Promise<void> {
  if (start >= paths.length) return;
  const batch = paths.slice(start, start + 16);
  const found = await Promise.all(batch.map(async (path) => {
    const stats = await stat(path).catch(() => undefined);
    if (!stats) return undefined;
    const cached = usableCache(previous, path, stats);
    if (cached) return [path, cached] as const;
    try {
      const text = await readFile(path, "utf8");
      return [path, { size: stats.size, mtimeMs: stats.mtimeMs, ...parseFile(text, stats.mtimeMs) }] as const;
    } catch {
      return undefined;
    }
  }));
  for (const item of found) if (item) next[item[0]] = item[1];
  // A fresh scan over a large history yields now and then so the TUI keeps drawing.
  await new Promise((resolve) => setImmediate(resolve));
  return scanBatch(paths, previous, next, start + 16);
}

async function scanSessions(home: string): Promise<Record<string, FileUsage>> {
  const file = cachePath(home);
  const previous = caches.get(home) ?? (await readCache(file));
  const next: Record<string, FileUsage> = {};
  const paths = await sessionFiles(join(home, ".kinoko", "sessions"));
  await scanBatch(paths, previous, next);
  caches.set(home, next);
  await writeAtomic(file, `${JSON.stringify({ version: CACHE_VERSION, files: next })}\n`).catch(() => undefined);
  return next;
}

export function buildKinokoUsageRecord(files: Record<string, FileUsage>, now: number): Record<string, unknown> {
  const dates = recentDates(now);
  const today = dates.at(-1)!;
  const recent = new Map(dates.map((date) => [date, 0]));
  const todayModels: Record<string, TokenBucket> = {};
  const modelUsage: Record<string, TokenBucket> = {};
  const activeDates = new Set<string>();
  let todayPrompts = 0;
  let todaySessions = 0;
  let totalPrompts = 0;
  let totalSessions = 0;

  for (const file of Object.values(files)) {
    if (file.prompts <= 0) continue;
    totalPrompts += file.prompts;
    totalSessions++;
    for (const [model, bucket] of Object.entries(file.models)) addBucket((modelUsage[model] ??= emptyBucket()), bucket);
    for (const [date, day] of Object.entries(file.days)) {
      if (day.prompts <= 0) continue;
      activeDates.add(date);
      let tokens = 0;
      for (const bucket of Object.values(day.models)) tokens += totalTokens(bucket);
      if (recent.has(date)) recent.set(date, (recent.get(date) ?? 0) + tokens);
      if (date === today) {
        todayPrompts += day.prompts;
        todaySessions++;
        for (const [model, bucket] of Object.entries(day.models)) addBucket((todayModels[model] ??= emptyBucket()), bucket);
      }
    }
  }

  const todayTokensByModel: Record<string, number> = {};
  let todayTotalTokens = 0;
  for (const [model, bucket] of Object.entries(todayModels)) {
    const tokens = totalTokens(bucket);
    todayTokensByModel[model] = tokens;
    todayTotalTokens += tokens;
  }

  return {
    schemaVersion: 1, id: "kinoko", name: "Kinoko", updatedAt: new Date(now).toISOString(),
    ready: totalPrompts > 0, hasLocalStats: true, hasPromptStats: true,
    tierLabel: "Local · Qwen4 35B", usageStatusText: "", authHelpText: "", limits: [],
    todayPrompts, todaySessions, todayTotalTokens, todayTokensByModel,
    recentDays: dates.map((date) => ({ date, messageCount: Math.round(recent.get(date) ?? 0) })),
    modelUsage, totalPrompts, totalSessions, activeDays: activeDates.size, activeDates: [...activeDates].toSorted(),
    savings: {
      model: SAVINGS_MODEL, currency: "USD", savedUsd: round(costUsd(modelUsage), 4),
      savedTodayUsd: round(costUsd(todayModels), 4), rates: SAVINGS_RATES,
    },
  };
}

/** Writes Kinoko's Agents panel record, when Omarchy's state folder is present. */
export async function publishOmarchyUsage(home = userHome(), now = Date.now()): Promise<void> {
  const omarchy = join(stateHome(home), "omarchy");
  if (!(await stat(omarchy).then((s) => s.isDirectory()).catch(() => false))) return;
  const record = buildKinokoUsageRecord(await scanSessions(home), now);
  await writeAtomic(join(usageDir(home), "kinoko.json"), `${JSON.stringify(record)}\n`);
  await installOmarchyIcon({ home, allowClone: false }).catch(() => undefined);
}

/** Serializes writes per home so overlapping replies never race the cache or the record. */
export function queueOmarchyUsage(home = userHome(), now = Date.now()): Promise<void> {
  const previous = queues.get(home) ?? Promise.resolve();
  const next = previous.then(() => publishOmarchyUsage(home, now)).catch(() => undefined);
  queues.set(home, next);
  return next;
}
