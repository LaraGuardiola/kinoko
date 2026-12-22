import { afterAll, describe, expect, test } from "kino:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../../args.ts";
import { runDbCommand, runMemoryCommand } from "../../db/cli.ts";
import type {
  CompactionRecord,
  CreateSessionInput,
  ListSessionsOptions,
  MemoryRecord,
  MemorySearchResult,
  SessionDetail,
  SessionRecord,
  SessionSearchHit,
  StoredMessageRecord,
} from "../../db/store.ts";
import {
  ensureHubRunning,
  hubPidPath,
  hubSocketPath,
  hubStatePath,
  hubUrl,
  isHubAlive,
  readHubState,
  writeHubState,
} from "../../serve/auto.ts";
import { Devices } from "../../serve/devices.ts";
import {
  broadcastHubEvent,
  handleHubWsMessage,
  serve,
  type HubPubSubSocket,
} from "../../serve/server.ts";
import {
  Session,
  findDbSession,
  isNativeDbAvailable,
  latestDbSession,
  listDbSessions,
  loadSession,
  openDbSession,
  searchSessions,
  sessionDir,
  syncSessionToDb,
  type SessionDb,
  type SessionModel,
} from "../../session.ts";
import { memoryTools, type MemoryStore } from "../../tools/memory.ts";
import type { Message, ToolContext } from "../../types.ts";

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

/** In-memory `SessionDb` implementation mirroring `KinokoDB` semantics for V8 unit tests. */
function makeFakeSessionDb(): SessionDb {
  interface Entry {
    record: SessionRecord;
    messages: Array<{ seq: number; createdAt: number; msg: Message }>;
    compactions: CompactionRecord[];
    model?: SessionModel;
  }
  const sessions = new Map<string, Entry>();
  let seq = 0;

  return {
    createSession(input: CreateSessionInput): SessionRecord {
      const now = input.created ?? Date.now();
      const id = input.id ?? crypto.randomUUID();
      const record: SessionRecord = {
        id,
        projectId: `proj:${input.cwd}`,
        cwd: input.cwd,
        title: input.title ?? null,
        initialModel: input.model,
        activeModel: input.activeModel?.model ?? null,
        activeBaseUrl: input.activeModel?.baseUrl ?? null,
        activeContextWindow: input.activeModel?.contextWindow ?? null,
        activeBranchId: `${id}:main`,
        headMessageId: null,
        messageCount: 0,
        compactionCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(id, { record, messages: [], compactions: [], model: input.activeModel });
      return { ...record };
    },
    appendMessage(sessionId: string, msg: Message, branchId?: string, at = Date.now()): StoredMessageRecord {
      const entry = sessions.get(sessionId);
      if (!entry) throw new Error(`Session not found: ${sessionId}`);
      const parentId = msg.parentId ?? entry.record.headMessageId ?? undefined;
      const stored: Message = parentId !== undefined ? { ...msg, parentId } : { ...msg };
      seq++;
      entry.messages.push({ seq, createdAt: at, msg: stored });
      entry.record.headMessageId = stored.id;
      entry.record.messageCount++;
      entry.record.updatedAt = Math.max(entry.record.updatedAt, at);
      if (entry.record.title === null && stored.role === "user") {
        entry.record.title = stored.content.slice(0, 100);
      }
      return {
        seq,
        sessionId,
        branchId: branchId ?? `${sessionId}:main`,
        createdAt: at,
        tokensEst: Math.ceil(stored.content.length / 4),
        message: stored,
      };
    },
    setSessionModel(sessionId: string, model: SessionModel, at = Date.now()): void {
      const entry = sessions.get(sessionId);
      if (!entry) throw new Error(`Session not found: ${sessionId}`);
      entry.model = model;
      entry.record.activeModel = model.model;
      entry.record.activeBaseUrl = model.baseUrl;
      entry.record.activeContextWindow = model.contextWindow ?? null;
      entry.record.updatedAt = Math.max(entry.record.updatedAt, at);
    },
    setSessionHead(sessionId: string, messageId: string, _branchId?: string, at = Date.now()): void {
      const entry = sessions.get(sessionId);
      if (!entry) throw new Error(`Session not found: ${sessionId}`);
      entry.record.headMessageId = messageId;
      entry.record.updatedAt = Math.max(entry.record.updatedAt, at);
    },
    getSession(sessionId: string): SessionDetail | null {
      const entry = sessions.get(sessionId);
      if (!entry) return null;
      return {
        session: { ...entry.record },
        meta: {
          id: entry.record.id,
          created: entry.record.createdAt,
          cwd: entry.record.cwd,
          model: entry.record.initialModel,
        },
        ...(entry.model ? { model: { ...entry.model } } : {}),
        branches: [],
        messages: entry.messages.map((m) => ({ ...m.msg })),
        compactions: entry.compactions.map((c) => ({ ...c })),
      };
    },
    listSessions(opts?: ListSessionsOptions): SessionRecord[] {
      const list = [...sessions.values()]
        .map((e) => e.record)
        .filter((r) => (opts?.cwd === undefined || r.cwd === opts.cwd))
        .filter((r) => (opts?.projectId === undefined || r.projectId === opts.projectId))
        .filter((r) => (opts?.includeEmpty !== false || r.messageCount > 0))
        .toSorted((a, b) => b.updatedAt - a.updatedAt);
      const offset = opts?.offset ?? 0;
      const limit = opts?.limit ?? 50;
      return list.slice(offset, offset + limit).map((r) => ({ ...r }));
    },
    searchSessions(query: string, limit = 20): SessionSearchHit[] {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      if (terms.length === 0) return [];
      const hits: SessionSearchHit[] = [];
      for (const entry of sessions.values()) {
        for (const item of entry.messages) {
          const hay = `${item.msg.content} ${item.msg.thinking ?? ""}`.toLowerCase();
          if (terms.some((t) => hay.includes(t))) {
            hits.push({
              sessionId: entry.record.id,
              messageId: item.msg.id,
              branchId: `${entry.record.id}:main`,
              role: item.msg.role,
              content: item.msg.content,
              title: entry.record.title,
              cwd: entry.record.cwd,
              createdAt: item.createdAt,
              rank: -1,
            });
          }
        }
      }
      return hits.slice(0, limit);
    },
    addCompaction(sessionId, summary, keepFrom, opts): CompactionRecord {
      const entry = sessions.get(sessionId);
      if (!entry) throw new Error(`Session not found: ${sessionId}`);
      const now = opts?.createdAt ?? Date.now();
      let summaryId: string;
      if (typeof summary === "string") {
        const stored = this.appendMessage(sessionId, { id: crypto.randomUUID(), role: "assistant", content: summary }, opts?.branchId, now);
        summaryId = stored.message.id;
      } else {
        const exists = entry.messages.some((m) => m.msg.id === summary.id);
        summaryId = exists ? summary.id : this.appendMessage(sessionId, summary, opts?.branchId, now).message.id;
      }
      const comp: CompactionRecord = {
        id: crypto.randomUUID(),
        sessionId,
        branchId: opts?.branchId ?? `${sessionId}:main`,
        summaryMessageId: summaryId,
        keepFromMessageId: keepFrom,
        tokensBefore: opts?.tokensBefore ?? null,
        tokensAfter: opts?.tokensAfter ?? null,
        createdAt: now,
      };
      entry.compactions.push(comp);
      entry.record.compactionCount++;
      return comp;
    },
    deleteSession(sessionId: string): boolean {
      return sessions.delete(sessionId);
    },
    close(): void {
      // no-op in memory
    },
  };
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

describe("Session DB integration and JSONL fallback", () => {
  test("persists messages, compactions, model switches, and head in DB backend and resumes cleanly", async () => {
    const db = makeFakeSessionDb();
    const cwd = join(rootDir, "proj-db");
    const session = await openDbSession({ cwd, model: "qwen-init", db });

    expect(session.backend).toBe("db");
    expect(session.path).toBe(`kdb://${session.meta.id}`);
    expect(session.empty).toBe(true);

    await session.appendMessage({ id: "m1", role: "user", content: "Explain post-quantum ML-KEM" });
    await session.appendMessage({ id: "m2", role: "assistant", content: "ML-KEM-768 wraps the DEK" });
    await session.appendMessage({ id: "m3", role: "user", content: "Show WAL mode details" });
    await session.appendCompaction({ id: "s1", role: "user", content: "<summary>PQ + WAL</summary>" }, "m3");
    await session.appendMessage({ id: "m4", role: "assistant", content: "WAL allows concurrent readers" });
    await session.appendModel({ model: "qwen-next", baseUrl: "http://127.0.0.1:8080/v1", contextWindow: 65536 });

    const resumed = await loadSession(session.path, { db });
    expect(resumed.backend).toBe("db");
    expect(resumed.meta).toEqual(session.meta);
    expect(resumed.model).toEqual({ model: "qwen-next", baseUrl: "http://127.0.0.1:8080/v1", contextWindow: 65536 });
    expect(resumed.compactions).toBe(1);
    expect(resumed.view().map((m) => m.id)).toEqual(["s1", "m3", "m4"]);

    await resumed.setHead("m2");
    const forked = await Session.resume(session.meta.id.slice(0, 8), { cwd, db });
    expect(forked.activeBranch().map((m) => m.id)).toEqual(["m1", "m2"]);

    const reopened = await Session.open({ cwd, model: "ignored", id: session.meta.id, store: "db", db });
    expect(reopened.history).toHaveLength(5);
    expect(await findDbSession(cwd, session.meta.id.slice(0, 8), { db })).toBe(`kdb://${session.meta.id}`);
    expect(await latestDbSession(cwd, { db })).toBe(`kdb://${session.meta.id}`);
  });

  test("listDbSessions and searchSessions query DB sessions with cwd filtering", async () => {
    const db = makeFakeSessionDb();
    const cwdA = join(rootDir, "proj-a");
    const cwdB = join(rootDir, "proj-b");

    const sa = await openDbSession({ cwd: cwdA, model: "m", db });
    await sa.append({ id: "a1", role: "user", content: "Configure SQLite FTS5 indexing" });
    const sb = await openDbSession({ cwd: cwdB, model: "m", db });
    await sb.append({ id: "b1", role: "user", content: "WebSocket pubsub topics for sessions" });
    const empty = await openDbSession({ cwd: cwdA, model: "m", db });

    const allNonEmpty = await listDbSessions({ db, includeEmpty: false });
    expect(allNonEmpty.map((s) => s.id).toSorted()).toEqual([sa.meta.id, sb.meta.id].toSorted());

    const onlyA = await listDbSessions({ db, cwd: cwdA, includeEmpty: true });
    expect(onlyA).toHaveLength(2);
    expect(await empty.deleteIfEmpty()).toBe(true);
    expect(await listDbSessions({ db, cwd: cwdA, includeEmpty: true })).toHaveLength(1);

    const hitsAll = await searchSessions("WebSocket", { db });
    expect(hitsAll).toHaveLength(1);
    expect(hitsAll[0]?.sessionId).toBe(sb.meta.id);

    const hitsFiltered = await searchSessions("WebSocket", { db, cwd: cwdA });
    expect(hitsFiltered).toHaveLength(0);
  });

  test("syncSessionToDb and lazy JSONL migration import legacy sessions idempotently", async () => {
    const home = mkdtempSync(join(rootDir, "sync-home-"));
    const cwd = join(home, "repo");
    const db = makeFakeSessionDb();

    const legacy = await Session.create({ cwd, model: "legacy-model", home, store: "jsonl" });
    await legacy.append({ id: "l1", role: "user", content: "Legacy prompt alpha" });
    await legacy.append({ id: "l2", role: "assistant", content: "Legacy answer beta" });
    await legacy.markCompaction({ id: "ls1", role: "user", content: "<summary>" }, "l2");
    await legacy.setModel({ model: "switched-model", baseUrl: "http://localhost:9000/v1" });

    const firstSync = await syncSessionToDb(legacy.path, { db });
    expect(firstSync).toEqual({ sessionId: legacy.meta.id, messagesSynced: 3, created: true });

    const secondSync = await syncSessionToDb(legacy, { db });
    expect(secondSync).toEqual({ sessionId: legacy.meta.id, messagesSynced: 0, created: false });

    const synced = await loadSession(`kdb://${legacy.meta.id}`, { db });
    expect(synced.view().map((m) => m.id)).toEqual(["ls1", "l2"]);
    expect(synced.model?.model).toBe("switched-model");

    // Lazy migration picks up a second legacy JSONL file when opening a DB session with migrateJsonl: true.
    const legacy2 = await Session.create({ cwd, model: "legacy-2", home, store: "jsonl" });
    await legacy2.append({ id: "l2-1", role: "user", content: "Lazy migrated message" });

    const freshDbSession = await Session.open({ cwd, model: "new-model", home, store: "db", db, migrateJsonl: true });
    expect(freshDbSession.backend).toBe("db");
    const migratedHits = await searchSessions("Lazy migrated", { db, cwd });
    expect(migratedHits).toHaveLength(1);
    expect(migratedHits[0]?.sessionId).toBe(legacy2.meta.id);
  });

  test("falls back cleanly to JSONL in V8 and keeps ephemeral sessions off disk", async () => {
    const home = mkdtempSync(join(rootDir, "fallback-home-"));
    const cwd = join(home, "proj");

    const ephem = await Session.open({ cwd, model: "m", home, ephemeral: true });
    await ephem.append({ id: "e1", role: "user", content: "secret in memory" });
    expect(ephem.view().map((m) => m.id)).toEqual(["e1"]);
    expect(existsSync(sessionDir(cwd, home))).toBe(false);

    if (!isNativeDbAvailable()) {
      const auto = await Session.open({
        cwd,
        model: "m",
        home,
        store: "auto",
        dbPath: join(home, "custom.kdb"),
      });
      expect(auto.backend).toBe("jsonl");
      expect(auto.path.endsWith(".jsonl")).toBe(true);
      expect(await listDbSessions({ home })).toEqual([]);
      expect(await searchSessions("anything", { home })).toEqual([]);
    }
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
    if (isNativeDbAvailable()) return;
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

  test("readHubState, writeHubState, hubUrl, and ensureHubRunning manage ~/.kinoko/hub.json", async () => {
    const home = mkdtempSync(join(rootDir, "hub-state-"));
    const socket = join(home, ".kinoko", "serve.sock");

    expect(await readHubState(home)).toBeNull();
    expect(hubUrl({ port: 8123, protocol: "ws" })).toBe("ws://127.0.0.1:8123");

    const writtenPath = await writeHubState(home, {
      pid: process.pid,
      port: 7999,
      socket,
      startedAt: 1700000000000,
    });
    expect(writtenPath).toBe(hubStatePath(home));
    if (process.platform !== "win32") {
      expect(statSync(writtenPath).mode & 0o777).toBe(0o600);
    }

    const loaded = await readHubState(home);
    expect(loaded).toEqual({
      pid: process.pid,
      port: 7999,
      socket,
      startedAt: 1700000000000,
    });
    expect(hubUrl({ home })).toBe("http://127.0.0.1:7999");
    expect(hubUrl({ home, protocol: "ws" })).toBe("ws://127.0.0.1:7999");

    const alive = await ensureHubRunning({ home });
    expect(alive).toEqual({
      alive: true,
      socketPath: socket,
      url: "http://127.0.0.1:7999",
      pid: process.pid,
      started: false,
    });

    // Dead PID + unreachable probe without autoStart returns alive: false.
    await writeHubState(home, {
      pid: 99999999,
      port: 7998,
      socket,
      startedAt: 1700000000000,
    });
    const down = await ensureHubRunning({ home, probe: async () => false });
    expect(down).toEqual({
      alive: false,
      socketPath: socket,
      url: "http://127.0.0.1:7998",
      started: false,
    });

    // Healthy HTTP probe detects a running hub even when PID metadata is stale.
    const probed = await ensureHubRunning({ home, port: 7998, probe: async () => true });
    expect(probed).toEqual({
      alive: true,
      socketPath: socket,
      url: "http://127.0.0.1:7998",
      started: false,
    });
  });
});

describe("hub WebSocket pub/sub protocol and /api/hub/status", () => {
  test("handleHubWsMessage processes subscribe, unsubscribe, ping, and invalid frames", () => {
    const sent: string[] = [];
    const subscribed: string[] = [];
    const unsubscribed: string[] = [];
    const ws: HubPubSubSocket = {
      data: { topics: [] },
      send: (d) => sent.push(d),
      subscribe: (t) => subscribed.push(t),
      unsubscribe: (t) => unsubscribed.push(t),
    };

    const pong = handleHubWsMessage(ws, JSON.stringify({ type: "ping" }));
    expect(pong.type).toBe("pong");

    const sub = handleHubWsMessage(ws, JSON.stringify({ type: "subscribe", topic: "session:s-42" }));
    expect(sub).toEqual({ type: "subscribed", topic: "session:s-42" });
    expect(ws.data.topics).toEqual(["session:s-42"]);
    expect(subscribed).toEqual(["session:s-42"]);

    const unsub = handleHubWsMessage(ws, JSON.stringify({ type: "unsubscribe", topic: "session:s-42" }));
    expect(unsub).toEqual({ type: "unsubscribed", topic: "session:s-42" });
    expect(ws.data.topics).toEqual([]);
    expect(unsubscribed).toEqual(["session:s-42"]);

    expect(handleHubWsMessage(ws, "{bad-json").type).toBe("error");
    expect(handleHubWsMessage(ws, JSON.stringify({ type: "subscribe", topic: "   " })).type).toBe("error");
    expect(handleHubWsMessage(ws, JSON.stringify({ type: "bogus" })).type).toBe("error");
    expect(sent).toHaveLength(6);
  });

  test("broadcastHubEvent uses native publish and falls back to socket iteration safely", () => {
    const published: Array<{ topic: string; data: string }> = [];
    const deliveredNative = broadcastHubEvent(
      "session:abc",
      { kind: "delta", text: "hi" },
      {
        publish: (topic, data) => {
          published.push({ topic, data: String(data) });
          return 2;
        },
      },
    );
    expect(deliveredNative).toBe(2);
    expect(published).toHaveLength(1);
    expect(JSON.parse(published[0]!.data)).toMatchObject({
      type: "event",
      topic: "session:abc",
      event: { kind: "delta", text: "hi" },
    });

    const receivedA: string[] = [];
    const receivedB: string[] = [];
    const sockA: HubPubSubSocket = { data: { topics: ["session:abc"], nativePubSub: false }, send: (d) => receivedA.push(d) };
    const sockB: HubPubSubSocket = { data: { topics: ["session:other"], nativePubSub: false }, send: (d) => receivedB.push(d) };

    const deliveredFallback = broadcastHubEvent("session:abc", { kind: "done" }, { sockets: [sockA, sockB] });
    expect(deliveredFallback).toBe(1);
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(0);
  });

  test("live serve() exposes GET /api/hub/status and /ws pub/sub on an ephemeral port", async () => {
    const serveDir = mkdtempSync(join(rootDir, "ws-hub-"));
    const devices = new Devices(join(serveDir, "serve.json"));
    const hub = serve({
      port: 0,
      devices,
      command: ["kinoko"],
      sessionsDir: join(serveDir, "sessions"),
      version: "0.7.0-test",
    });

    try {
      const base = `http://127.0.0.1:${hub.server.port}`;
      const statusRes = await fetch(`${base}/api/hub/status`);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        ok: boolean;
        pid: number;
        uptimeMs: number;
        dbAvailable: boolean;
        wsEnabled: boolean;
      };
      expect(statusJson).toMatchObject({
        ok: true,
        pid: process.pid,
        dbAvailable: isNativeDbAvailable(),
        wsEnabled: true,
      });
      expect(statusJson.uptimeMs).toBeGreaterThanOrEqual(0);

      const ws = new WebSocket(`ws://127.0.0.1:${hub.server.port}/ws`);
      const inbox: Record<string, unknown>[] = [];
      const waiters: Array<{ type: string; resolve: (m: Record<string, unknown>) => void }> = [];
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const idx = waiters.findIndex((w) => w.type === msg.type);
        if (idx >= 0) waiters.splice(idx, 1)[0]?.resolve(msg);
        else inbox.push(msg);
      });
      const next = (type: string): Promise<Record<string, unknown>> => {
        const idx = inbox.findIndex((m) => m.type === type);
        if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]!);
        return new Promise((resolve) => waiters.push({ type, resolve }));
      };

      await new Promise((r) => ws.addEventListener("open", r, { once: true }));
      expect(await next("welcome")).toMatchObject({ type: "welcome", protocol: 1 });

      ws.send(JSON.stringify({ type: "ping" }));
      expect((await next("pong")).type).toBe("pong");

      ws.send(JSON.stringify({ type: "subscribe", topic: "session:live-1" }));
      expect(await next("subscribed")).toEqual({ type: "subscribed", topic: "session:live-1" });

      hub.broadcastHubEvent("session:live-1", { kind: "message", text: "hello realtime" });
      expect(await next("event")).toMatchObject({
        type: "event",
        topic: "session:live-1",
        event: { kind: "message", text: "hello realtime" },
      });

      ws.send(JSON.stringify({ type: "unsubscribe", topic: "session:live-1" }));
      expect(await next("unsubscribed")).toEqual({ type: "unsubscribed", topic: "session:live-1" });
      ws.close();
    } finally {
      hub.stop();
    }
  });
});

describe("db and memory CLI handlers", () => {
  test("prints help and returns 0", async () => {
    expect(await runDbCommand(["--help"])).toBe(0);
    expect(await runMemoryCommand(["--help"])).toBe(0);
  });

  test("returns exit code 1 gracefully in V8 runtime when Kino.Database is unavailable", async () => {
    if (isNativeDbAvailable()) return;
    expect(await runDbCommand(["stats"])).toBe(1);
    expect(await runMemoryCommand(["list"])).toBe(1);
  });
});
