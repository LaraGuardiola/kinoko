// CLI handlers for `kinoko db` and `kinoko memory` subcommands.

import { join } from "node:path";
import { userHome } from "../home.ts";
import type { KinokoDB } from "./store.ts";

const DB_USAGE = [
  "usage: kinoko db stats [--plain] [--db <path>]",
  "       kinoko db migrate [--wipe] [--plain] [--db <path>]",
  "       kinoko db rekey [--db <path>]",
  "       kinoko db backup <dest> [--plain] [--db <path>]",
  "       kinoko db studio [--port 4200] [--db <path>]",
].join("\n");

const MEMORY_USAGE = [
  "usage: kinoko memory list [--kind fact|preference|decision|code]",
  "       kinoko memory search <query> [--kind <kind>] [--limit <n>]",
  "       kinoko memory save <title> <content> [--kind fact] [--tags a,b]",
  "       kinoko memory delete <id>",
].join("\n");

const hasNativeDb = (): boolean =>
  typeof (globalThis as { Kino?: { Database?: unknown } }).Kino?.Database === "function";

function fail(msg: string): number {
  process.stderr.write(`${msg}\n`);
  return 1;
}

function requireNativeDb(cmd: "db" | "memory"): boolean {
  if (hasNativeDb()) return true;
  process.stderr.write(`kinoko ${cmd} requires the Mycelium AOT runtime (mycelium run / mycelium build).\n`);
  return false;
}

function flagValue(args: string[], name: string): string | undefined {
  const idx = args.indexOf(`--${name}`);
  const next = idx >= 0 ? args[idx + 1] : undefined;
  return next !== undefined && !next.startsWith("--") ? next : undefined;
}

function positionalArgs(args: string[], valueFlags: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg.startsWith("--")) {
      if (valueFlags.has(arg.slice(2)) && args[i + 1] !== undefined && !args[i + 1]!.startsWith("--")) i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function dbTarget(args: string[]): { home: string; path: string } {
  const home = flagValue(args, "home") ?? userHome();
  const path = flagValue(args, "db") ?? process.env.KINOKO_DB_PATH ?? join(home, ".kinoko", "kinoko.kdb");
  return { home, path };
}

async function openCliDb(args: string[]): Promise<{ db: KinokoDB; home: string }> {
  const { home, path } = dbTarget(args);
  const { KinokoDB } = await import("./store.ts");
  return { db: KinokoDB.open({ home, path, mode: args.includes("--plain") ? "plain" : "private-pq" }), home };
}

export async function runDbCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (!sub || sub === "--help" || sub === "-h") {
    process.stdout.write(`${DB_USAGE}\n`);
    return 0;
  }
  const rest = args.slice(1);
  if (sub === "studio") {
    const bin = Kino.which("mycelium");
    if (!bin) return fail("kinoko db studio: `mycelium` executable not found in PATH");
    const { path } = dbTarget(rest);
    const port = flagValue(rest, "port") ?? "4200";
    const proc = Kino.spawn([bin, "studio", "--port", port, path], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return await proc.exited;
  }
  if (!["stats", "migrate", "rekey", "backup"].includes(sub)) {
    return fail(`unknown db command: ${sub}\n${DB_USAGE}`);
  }
  if (!requireNativeDb("db")) return 1;

  const { db, home } = await openCliDb(rest);
  try {
    if (sub === "stats") {
      const s = db.stats();
      const out = {
        dbPath: s.path,
        mode: s.mode,
        encrypted: s.db.encrypted,
        cipher: s.db.cipher,
        pqAlgorithm: s.db.pqAlgorithm,
        keyMode: s.db.keyMode,
        sqliteVersion: s.db.sqliteVersion,
        sessions: s.counts.sessions,
        memories: s.counts.memories,
        counts: s.counts,
      };
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      return 0;
    }
    if (sub === "migrate") {
      const { migrateJsonlSessions } = await import("./migrate.ts");
      const summary = await migrateJsonlSessions(db, { home, wipePlaintext: rest.includes("--wipe") });
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return 0;
    }
    if (sub === "rekey") {
      const started = performance.now();
      const rotated = db.rekeyPq();
      const latencyMs = Number((performance.now() - started).toFixed(2));
      process.stdout.write(
        `${JSON.stringify({ pqAlgorithm: rotated.identity.algorithm, latencyMs, keyPath: rotated.path }, null, 2)}\n`,
      );
      return 0;
    }
    const [dest] = positionalArgs(rest, new Set(["db", "home"]));
    if (!dest) return fail(`kinoko db backup requires <dest>\n${DB_USAGE}`);
    db.backup(dest);
    process.stdout.write(`backed up database to ${dest}\n`);
    return 0;
  } finally {
    db.close();
  }
}

export async function runMemoryCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (!sub || sub === "--help" || sub === "-h") {
    process.stdout.write(`${MEMORY_USAGE}\n`);
    return 0;
  }
  if (!["list", "search", "save", "delete"].includes(sub)) {
    return fail(`unknown memory command: ${sub}\n${MEMORY_USAGE}`);
  }
  if (!requireNativeDb("memory")) return 1;

  const rest = args.slice(1);
  const { db } = await openCliDb(rest);
  try {
    const kind = flagValue(rest, "kind");
    if (sub === "list") {
      const items = db.listMemories({ ...(kind ? { kind } : {}) });
      if (items.length === 0) {
        process.stdout.write("no memories stored\n");
        return 0;
      }
      for (const m of items) {
        const tags = m.tags.length > 0 ? ` [${m.tags.join(", ")}]` : "";
        process.stdout.write(`${m.id}  [${m.kind}] ${m.title}${tags}: ${m.content}\n`);
      }
      return 0;
    }
    if (sub === "search") {
      const query = positionalArgs(rest, new Set(["db", "home", "kind", "limit"])).join(" ").trim();
      if (!query) return fail(`kinoko memory search requires <query>\n${MEMORY_USAGE}`);
      const limit = Math.max(1, Number.parseInt(flagValue(rest, "limit") ?? "10", 10) || 10);
      const hits = db.searchMemories(query, { ...(kind ? { kind } : {}), limit });
      if (hits.length === 0) {
        process.stdout.write("no matching memories\n");
        return 0;
      }
      for (const hit of hits) {
        const sim = hit.cosineSimilarity !== null ? `${(hit.cosineSimilarity * 100).toFixed(1)}%` : "fts";
        process.stdout.write(`${hit.memory.id}  (${sim}) [${hit.memory.kind}] ${hit.memory.title}: ${hit.memory.content}\n`);
      }
      return 0;
    }
    if (sub === "save") {
      const pos = positionalArgs(rest, new Set(["db", "home", "kind", "tags"]));
      const title = pos[0]?.trim();
      const content = pos.slice(1).join(" ").trim();
      if (!title || !content) return fail(`kinoko memory save requires <title> <content>\n${MEMORY_USAGE}`);
      const tags = (flagValue(rest, "tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
      const saved = db.saveMemory({ kind: kind ?? "fact", title, content, tags });
      process.stdout.write(`saved ${saved.id} [${saved.kind}] ${saved.title}\n`);
      return 0;
    }
    const [id] = positionalArgs(rest, new Set(["db", "home"]));
    if (!id) return fail(`kinoko memory delete requires <id>\n${MEMORY_USAGE}`);
    const deleted = db.deleteMemory(id);
    process.stdout.write(deleted ? `deleted ${id}\n` : `memory not found: ${id}\n`);
    return deleted ? 0 : 1;
  } finally {
    db.close();
  }
}
