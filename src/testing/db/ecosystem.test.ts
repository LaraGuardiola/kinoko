import { afterAll, describe, expect, test } from "kino:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../../args.ts";
import { runDbCommand, runMemoryCommand } from "../../db/cli.ts";
import type { MemoryRecord, MemorySearchResult } from "../../db/store.ts";
import { hubPidPath, hubSocketPath, isHubAlive } from "../../serve/auto.ts";
import { memoryTools, type MemoryStore } from "../../tools/memory.ts";
import type { ToolContext } from "../../types.ts";

const rootDir = mkdtempSync(join(tmpdir(), "kinoko-ecosystem-"));
afterAll(() => rmSync(rootDir, { recursive: true, force: true }));

function makeCtx(aborted = false): ToolContext {
  const controller = new AbortController();
  if (aborted) controller.abort();
  return { signal: controller.signal, cwd: rootDir };
}

function makeFakeStore(): { store: MemoryStore; records: MemoryRecord[] } {
  const records: MemoryRecord[] = [];
  const store: MemoryStore = {
    saveMemory(input) {
      const now = Date.now();
      const rec: MemoryRecord = {
        id: input.id ?? `mem-${records.length + 1}`,
        projectId: input.projectId ?? null,
        kind: input.kind,
        title: input.title,
        content: input.content,
        tags: input.tags ?? [],
        importance: input.importance ?? 0.5,
        pinned: input.pinned ?? false,
        embeddingModel: "local-hash-64d",
        createdAt: now,
        updatedAt: now,
      };
      records.push(rec);
      return rec;
    },
    searchMemories(query, opts) {
      const q = query.toLowerCase();
      const limit = opts?.limit ?? 10;
      const matched: MemorySearchResult[] = records
        .filter((r) => (!opts?.kind || r.kind === opts.kind) && (`${r.title} ${r.content} ${r.tags.join(" ")}`.toLowerCase().includes(q)))
        .slice(0, limit)
        .map((memory, idx) => ({
          memory,
          score: 0.032 - idx * 0.005,
          ftsRank: idx + 1,
          vecRank: idx === 0 ? 1 : null,
          cosineSimilarity: idx === 0 ? 0.875 : null,
        }));
      return matched;
    },
  };
  return { store, records };
}

describe("parseArgs db and hub flags", () => {
  test("preserves existing defaults when new flags are omitted", () => {
    expect(parseArgs([])).toEqual({
      prompt: undefined,
      flags: {},
      resume: false,
      session: undefined,
      mode: "tui",
      explicitMode: false,
      noServe: false,
      ephemeral: false,
      plainDb: false,
      dbPath: undefined,
    });
  });

  test("parses --no-serve, --standalone, --ephemeral, --plain, and --db", () => {
    expect(parseArgs(["--no-serve"])).toMatchObject({ noServe: true, ephemeral: false, plainDb: false });
    expect(parseArgs(["--standalone"])).toMatchObject({ noServe: true, prompt: undefined });
    expect(parseArgs(["--ephemeral", "--plain", "--db", "/tmp/x.kdb", "hello"])).toMatchObject({
      ephemeral: true,
      plainDb: true,
      dbPath: "/tmp/x.kdb",
      prompt: "hello",
    });
    expect(parseArgs(["-c", "--db", "/tmp/c.kdb", "--mode", "rpc"])).toMatchObject({
      resume: true,
      dbPath: "/tmp/c.kdb",
      mode: "rpc",
      explicitMode: true,
    });
  });
});

describe("memoryTools", () => {
  test("exposes memory_save and memory_search schemas", () => {
    const tools = memoryTools();
    expect(tools.map((t) => t.name)).toEqual(["memory_save", "memory_search"]);

    const [saveTool, searchTool] = tools;
    expect(saveTool?.readOnly).toBeUndefined();
    expect(saveTool?.schema).toMatchObject({
      type: "object",
      required: ["title", "content"],
    });
    expect(searchTool?.readOnly).toBe(true);
    expect(searchTool?.schema).toMatchObject({
      type: "object",
      required: ["query"],
    });
  });

  test("validates parameters without throwing", async () => {
    const { store } = makeFakeStore();
    const [saveTool, searchTool] = memoryTools({ db: store });
    const ctx = makeCtx();

    expect(await saveTool!.run(null, ctx)).toContain("ERROR: memory_save:");
    expect(await saveTool!.run({ title: "", content: "x" }, ctx)).toContain("ERROR: memory_save: title");
    expect(await saveTool!.run({ title: "t", content: "" }, ctx)).toContain("ERROR: memory_save: content");
    expect(await saveTool!.run({ title: "t", content: "c", kind: "" }, ctx)).toContain("ERROR: memory_save: kind");
    expect(await saveTool!.run({ title: "t", content: "c", tags: [123] }, ctx)).toContain("ERROR: memory_save: tags");
    expect(await saveTool!.run({ title: "t", content: "c", importance: 2 }, ctx)).toContain("ERROR: memory_save: importance");

    expect(await searchTool!.run(null, ctx)).toContain("ERROR: memory_search:");
    expect(await searchTool!.run({ query: "  " }, ctx)).toContain("ERROR: memory_search: query");
    expect(await searchTool!.run({ query: "q", kind: "" }, ctx)).toContain("ERROR: memory_search: kind");
    expect(await searchTool!.run({ query: "q", limit: 0 }, ctx)).toContain("ERROR: memory_search: limit");

    const aborted = makeCtx(true);
    expect(await saveTool!.run({ title: "t", content: "c" }, aborted)).toBe("ERROR: memory_save: aborted");
    expect(await searchTool!.run({ query: "q" }, aborted)).toBe("ERROR: memory_search: aborted");
  });

  test("saves and searches memories using an injected store", async () => {
    const { store, records } = makeFakeStore();
    const [saveTool, searchTool] = memoryTools({ db: store });
    const ctx = makeCtx();

    const saved1 = await saveTool!.run(
      { kind: "decision", title: "SQLite WAL", content: "Use WAL mode for concurrent reads", tags: ["db", "wal"], importance: 0.9 },
      ctx,
    );
    expect(saved1).toContain("Saved memory mem-1 [decision]");
    expect(records).toHaveLength(1);

    await saveTool!.run({ title: "WAL backup", content: "Use db.backup for online snapshots" }, ctx);

    const hits = await searchTool!.run({ query: "WAL", limit: 5 }, ctx);
    expect(hits).toContain("87.5%");
    expect(hits).toContain("SQLite WAL");
    expect(hits).toContain("[db, wal]");
    expect(hits).toContain("score 0.027");

    const filtered = await searchTool!.run({ query: "WAL", kind: "decision" }, ctx);
    expect(filtered).toContain("SQLite WAL");
    expect(filtered).not.toContain("WAL backup");

    expect(await searchTool!.run({ query: "nonexistent-term" }, ctx)).toBe("No matching memories found.");
  });

  test("falls back gracefully when Kino.Database is absent in V8", async () => {
    const hasNative = typeof (globalThis as { Kino?: { Database?: unknown } }).Kino?.Database === "function";
    if (hasNative) return;
    const [saveTool, searchTool] = memoryTools({ home: rootDir });
    const ctx = makeCtx();

    const saveOut = await saveTool!.run({ title: "Note", content: "Body" }, ctx);
    const searchOut = await searchTool!.run({ query: "Note" }, ctx);
    expect(saveOut).toContain("Mycelium AOT");
    expect(searchOut).toContain("Mycelium AOT");
  });
});

describe("serve/auto hub helpers", () => {
  test("resolves hubSocketPath with XDG_RUNTIME_DIR preference and home fallback", () => {
    const home = mkdtempSync(join(rootDir, "home-"));
    const xdg = mkdtempSync(join(rootDir, "xdg-"));
    const prevXdg = process.env.XDG_RUNTIME_DIR;

    try {
      process.env.XDG_RUNTIME_DIR = xdg;
      expect(hubPidPath(home)).toBe(join(home, ".kinoko", "serve.pid"));
      expect(hubSocketPath(home)).toBe(join(home, ".kinoko", "serve.sock"));

      mkdirSync(join(xdg, "kinoko"), { recursive: true });
      const xdgSock = join(xdg, "kinoko", "hub.sock");
      writeFileSync(xdgSock, "");
      expect(hubSocketPath(home)).toBe(xdgSock);
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = prevXdg;
    }
  });

  test("isHubAlive checks serve.pid, process liveness, and optional serve-info.json", async () => {
    const home = mkdtempSync(join(rootDir, "hub-"));
    const kinokoDir = join(home, ".kinoko");
    mkdirSync(kinokoDir, { recursive: true });

    expect(await isHubAlive(home)).toEqual({ alive: false });

    writeFileSync(hubPidPath(home), "not-a-pid\n");
    expect(await isHubAlive(home)).toEqual({ alive: false });

    writeFileSync(hubPidPath(home), "99999999\n");
    expect(await isHubAlive(home)).toEqual({ alive: false });

    writeFileSync(hubPidPath(home), `${process.pid}\n`);
    expect(await isHubAlive(home)).toEqual({ alive: true, pid: process.pid });

    writeFileSync(join(kinokoDir, "serve-info.json"), JSON.stringify({ url: "http://127.0.0.1:7878" }));
    expect(await isHubAlive(home)).toEqual({
      alive: true,
      pid: process.pid,
      url: "http://127.0.0.1:7878",
    });

    writeFileSync(join(kinokoDir, "serve-info.json"), "{invalid-json");
    expect(await isHubAlive(home)).toEqual({ alive: true, pid: process.pid });
  });
});

describe("db and memory CLI handlers", () => {
  test("prints help and returns 0", async () => {
    expect(await runDbCommand(["--help"])).toBe(0);
    expect(await runMemoryCommand(["--help"])).toBe(0);
  });

  test("returns exit code 1 gracefully in V8 runtime when Kino.Database is unavailable", async () => {
    const hasNative = typeof (globalThis as { Kino?: { Database?: unknown } }).Kino?.Database === "function";
    if (hasNative) return;
    expect(await runDbCommand(["stats"])).toBe(1);
    expect(await runMemoryCommand(["list"])).toBe(1);
  });
});
