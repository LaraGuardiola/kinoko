// Append-only session log (~/.kinoko/sessions/<project-hash>/<id>.jsonl) with optional
// native KinokoDB (Post-Quantum SQLite + FTS5) backing when running on Kino/Mycelium.
//
// In JSONL mode, one JSON record per line is appended and nothing is ever rewritten.
// In DB mode, messages, compactions, model switches, and head pointers persist atomically
// in KinokoDB with instant FTS5 search across sessions.

import { appendFile, chmod, mkdir, rm } from "node:fs/promises";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DbPrivacyMode } from "./db/keys.ts";
import type {
  CompactionRecord,
  CreateSessionInput,
  ListSessionsOptions,
  SessionDetail,
  SessionRecord,
  SessionSearchHit,
  StoredMessageRecord,
} from "./db/store.ts";
import { hashOf } from "./tools/tracker.ts";
import type { Message } from "./types.ts";
import { userHome } from "./home.ts";

export type SessionStoreMode = "auto" | "db" | "jsonl";
export type SessionBackend = "jsonl" | "db" | "memory";

/** Structural subset of `KinokoDB` used by DB-backed `Session` instances. */
export interface SessionDb {
  createSession(input: CreateSessionInput): SessionRecord;
  appendMessage(sessionId: string, msg: Message, branchId?: string, at?: number): StoredMessageRecord;
  setSessionModel(sessionId: string, model: SessionModel, at?: number): void;
  setSessionHead(sessionId: string, messageId: string, branchId?: string, at?: number): void;
  getSession(sessionId: string): SessionDetail | null;
  listSessions(opts?: ListSessionsOptions): SessionRecord[];
  searchSessions(query: string, limit?: number): SessionSearchHit[];
  addCompaction(
    sessionId: string,
    summary: Message | string,
    keepFrom: string,
    opts?: { branchId?: string; tokensBefore?: number; tokensAfter?: number; createdAt?: number },
  ): CompactionRecord;
  deleteSession(sessionId: string): boolean;
  close(): void;
}

export interface SessionMeta {
  id: string;
  created: number;
  cwd: string;
  model: string;
}

type Record =
  | { type: "session"; meta: SessionMeta }
  | { type: "message"; message: Message; at?: number }
  | { type: "head"; id: string }
  | { type: "compaction"; summary: string; keepFrom: string }
  | ({ type: "model" } & SessionModel);

/** The model a session switched to (the models menu), so a resume picks up where it was. */
export interface SessionModel {
  model: string;
  baseUrl: string;
  contextWindow?: number;
}

export interface SessionDbOptions {
  home?: string;
  dbPath?: string;
  dbMode?: DbPrivacyMode;
  db?: SessionDb;
}

export interface SessionOptions extends SessionDbOptions {
  cwd: string;
  model: string;
  store?: SessionStoreMode;
  id?: string;
  migrateJsonl?: boolean;
  ephemeral?: boolean;
}

export interface SessionLoadOptions extends SessionDbOptions {
  cwd?: string;
  store?: SessionStoreMode;
}

export interface ListDbSessionsOptions extends SessionDbOptions, ListSessionsOptions {}

export interface SearchSessionsOptions extends SessionDbOptions {
  cwd?: string;
  limit?: number;
}

export interface SyncSessionResult {
  sessionId: string;
  messagesSynced: number;
  created: boolean;
}

const KDB_PREFIX = "kdb://";
const MEMORY_PREFIX = "memory://";

/** Whether native `Kino.Database` (Mycelium AOT / `kino:db`) is available in this runtime. */
export function isNativeDbAvailable(): boolean {
  return typeof (globalThis as { Kino?: { Database?: unknown } }).Kino?.Database === "function";
}

function homeOf(home?: string): string {
  return home ?? userHome();
}

function shouldUseDb(opts?: {
  store?: SessionStoreMode;
  db?: SessionDb;
  dbPath?: string;
  dbMode?: DbPrivacyMode;
}): boolean {
  if (opts?.store === "jsonl") return false;
  if (opts?.db !== undefined) return true;
  if (opts?.store === "db") return true;
  if (!isNativeDbAvailable()) return false;
  return (
    process.env.KINOKO_DB === "1" ||
    opts?.dbPath !== undefined ||
    opts?.dbMode !== undefined
  );
}

async function acquireDb(
  opts?: SessionDbOptions & { ephemeral?: boolean },
): Promise<{ db: SessionDb; owned: boolean }> {
  if (opts?.db) return { db: opts.db, owned: false };
  if (!isNativeDbAvailable()) {
    throw new Error("KinokoDB session storage requires the Mycelium AOT runtime (Kino.Database unavailable).");
  }
  const { KinokoDB } = await import("./db/store.ts");
  const mode: DbPrivacyMode = opts?.ephemeral ? "ephemeral" : (opts?.dbMode ?? "private-pq");
  const db = KinokoDB.open({
    home: opts?.home,
    path: opts?.dbPath,
    mode,
  });
  return { db, owned: true };
}

function isKdbRef(idOrPath: string): boolean {
  return idOrPath.startsWith(KDB_PREFIX);
}

function stripKdbRef(idOrPath: string): string {
  return idOrPath.startsWith(KDB_PREFIX) ? idOrPath.slice(KDB_PREFIX.length) : idOrPath;
}

function resolveDbSessionId(db: SessionDb, rawId: string, cwd?: string): string | undefined {
  const want = stripKdbRef(rawId).trim().replace(/\.jsonl$/, "");
  if (want === "") return undefined;
  const exact = db.getSession(want);
  if (exact) {
    if (cwd !== undefined && exact.meta.cwd !== cwd) return undefined;
    return exact.meta.id;
  }
  const candidates = db.listSessions({ ...(cwd !== undefined ? { cwd } : {}), limit: 500, includeEmpty: true });
  const matches = candidates.filter((s) => s.id.startsWith(want));
  return matches.length === 1 ? matches[0]!.id : undefined;
}

/** Lazy one-project JSONL import into `db` for any legacy `.jsonl` files not yet present in `db`. */
async function migrateProjectJsonlLazy(db: SessionDb, cwd: string, home?: string): Promise<void> {
  const dir = sessionDir(cwd, home);
  if (!existsSync(dir)) return undefined;
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return undefined;
  }
  for (const name of names) {
    const id = name.slice(0, -".jsonl".length);
    if (db.getSession(id)) continue;
    const filePath = join(dir, name);
    try {
      const legacy = await Session.load(filePath, { store: "jsonl" });
      await syncSessionToDb(legacy, { db });
    } catch {
      // Ignore corrupt or partial legacy files during lazy migration.
    }
  }
  return undefined;
}

/** A session holds the whole conversation: only this user may read it or its folder. */
async function privateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(path, 0o700);
}

async function privateFile(path: string): Promise<void> {
  if (process.platform !== "win32") await chmod(path, 0o600);
}

/** Directory holding this project's sessions (hashed by cwd). */
export function sessionDir(cwd: string, home?: string): string {
  return join(homeOf(home), ".kinoko", "sessions", hashOf(cwd));
}

/** Newest session file for this project (--continue), or undefined when there is none. */
export function latestSession(cwd: string, home?: string): string | undefined {
  const dir = sessionDir(cwd, home);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  let best: { path: string; mtime: number } | undefined;
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(dir, name);
    const mtime = statSync(path).mtimeMs;
    if (!best || mtime > best.mtime) best = { path, mtime };
  }
  return best?.path;
}

/**
 * The session file for `id` in this directory's sessions: the exact id, or a prefix only one
 * session starts with. Sessions are per directory: an id from another project is not found here.
 */
export function findSession(cwd: string, id: string, home?: string): string | undefined {
  const dir = sessionDir(cwd, home);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return undefined;
  }
  const want = id.trim().replace(/\.jsonl$/, "");
  if (want === "") return undefined;
  const exact = names.find((name) => name === `${want}.jsonl`);
  const matches = exact ? [exact] : names.filter((name) => name.startsWith(want));
  return matches.length === 1 ? join(dir, matches[0]!) : undefined;
}

/** Find a DB-backed session (`kdb://<id>`) in `cwd` by exact id or unique prefix. */
export async function findDbSession(
  cwd: string,
  id: string,
  opts?: SessionDbOptions,
): Promise<string | undefined> {
  if (!opts?.db && !isNativeDbAvailable()) return undefined;
  const { db, owned } = await acquireDb(opts);
  try {
    const resolved = resolveDbSessionId(db, id, cwd);
    return resolved ? `${KDB_PREFIX}${resolved}` : undefined;
  } finally {
    if (owned) db.close();
  }
}

/** Return the newest DB-backed session (`kdb://<id>`) in `cwd`, or undefined when there is none. */
export async function latestDbSession(
  cwd: string,
  opts?: SessionDbOptions,
): Promise<string | undefined> {
  if (!opts?.db && !isNativeDbAvailable()) return undefined;
  const { db, owned } = await acquireDb(opts);
  try {
    const rows = db.listSessions({ cwd, limit: 1, includeEmpty: false });
    const first = rows[0] ?? db.listSessions({ cwd, limit: 1, includeEmpty: true })[0];
    return first ? `${KDB_PREFIX}${first.id}` : undefined;
  } finally {
    if (owned) db.close();
  }
}

function parseRecords(text: string): Record[] {
  const out: Record[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as Record);
    } catch {
      // A half-written last line (killed process): everything before it still counts.
    }
  }
  return out;
}

export class Session {
  readonly path: string;
  readonly meta: SessionMeta;
  readonly backend: SessionBackend;
  #byId = new Map<string, Message>();
  #log: Message[] = []; // append order, the whole history
  #head: string | undefined;
  /** Every compaction record by summary message id, so `view()` can replay them in order. */
  #compactionBySummary = new Map<string, string>();
  #model: SessionModel | undefined;
  #compactions = 0;
  #db: SessionDb | undefined;
  #ownsDb = false;

  private constructor(
    path: string,
    meta: SessionMeta,
    backend: SessionBackend = "jsonl",
    db?: SessionDb,
    ownsDb = false,
  ) {
    this.path = path;
    this.meta = meta;
    this.backend = backend;
    this.#db = db;
    this.#ownsDb = ownsDb;
  }

  static #fromDbDetail(detail: SessionDetail, db: SessionDb, ownsDb: boolean): Session {
    const session = new Session(`${KDB_PREFIX}${detail.meta.id}`, detail.meta, "db", db, ownsDb);
    for (const message of detail.messages) {
      session.#byId.set(message.id, message);
      session.#log.push(message);
    }
    for (const compaction of detail.compactions) {
      session.#compactionBySummary.set(compaction.summaryMessageId, compaction.keepFromMessageId);
      session.#compactions++;
    }
    if (detail.model) {
      session.#model = detail.model;
    }
    session.#head = detail.session.headMessageId ?? detail.messages.at(-1)?.id;
    return session;
  }

  static async create(opts: SessionOptions): Promise<Session> {
    const id = opts.id ?? crypto.randomUUID();
    const meta: SessionMeta = { id, created: Date.now(), cwd: opts.cwd, model: opts.model };

    if (opts.ephemeral) {
      if (opts.db || (opts.store !== "jsonl" && isNativeDbAvailable())) {
        const { db, owned } = await acquireDb({ ...opts, ephemeral: true });
        try {
          db.createSession({ id: meta.id, cwd: meta.cwd, model: meta.model, created: meta.created });
          return new Session(`${KDB_PREFIX}${meta.id}`, meta, "db", db, owned);
        } catch (err) {
          if (owned) db.close();
          throw err;
        }
      }
      return new Session(`${MEMORY_PREFIX}${meta.id}`, meta, "memory");
    }

    if (shouldUseDb(opts)) {
      const { db, owned } = await acquireDb(opts);
      try {
        if (opts.migrateJsonl === true) {
          await migrateProjectJsonlLazy(db, opts.cwd, opts.home);
        }
        db.createSession({ id: meta.id, cwd: meta.cwd, model: meta.model, created: meta.created });
        return new Session(`${KDB_PREFIX}${meta.id}`, meta, "db", db, owned);
      } catch (err) {
        if (owned) db.close();
        throw err;
      }
    }

    const dir = sessionDir(opts.cwd, opts.home);
    await privateDir(dirname(dir));
    await privateDir(dir);
    const path = join(dir, `${meta.id}.jsonl`);
    const session = new Session(path, meta, "jsonl");
    await session.#write({ type: "session", meta });
    await privateFile(path);
    return session;
  }

  /**
   * Open an existing session (when `opts.id` matches one) or create a new one,
   * selecting `KinokoDB` or JSONL according to `opts.store` and runtime availability.
   */
  static async open(opts: SessionOptions): Promise<Session> {
    if (opts.ephemeral) {
      return Session.create(opts);
    }

    if (shouldUseDb(opts)) {
      const { db, owned } = await acquireDb(opts);
      try {
        if (opts.migrateJsonl === true) {
          await migrateProjectJsonlLazy(db, opts.cwd, opts.home);
        }
        if (opts.id !== undefined) {
          const existing = db.getSession(stripKdbRef(opts.id));
          if (existing) {
            return Session.#fromDbDetail(existing, db, owned);
          }
        }
        const id = opts.id ?? crypto.randomUUID();
        const meta: SessionMeta = { id, created: Date.now(), cwd: opts.cwd, model: opts.model };
        db.createSession({ id: meta.id, cwd: meta.cwd, model: meta.model, created: meta.created });
        return new Session(`${KDB_PREFIX}${meta.id}`, meta, "db", db, owned);
      } catch (err) {
        if (owned) db.close();
        throw err;
      }
    }

    if (opts.id !== undefined) {
      const found = findSession(opts.cwd, opts.id, opts.home);
      if (found) return Session.load(found, { store: "jsonl" });
    }
    return Session.create({ ...opts, store: "jsonl" });
  }

  static async load(path: string, opts?: SessionLoadOptions): Promise<Session> {
    const useDb =
      isKdbRef(path) ||
      opts?.store === "db" ||
      (opts?.db !== undefined && opts?.store !== "jsonl") ||
      (shouldUseDb(opts) && !path.endsWith(".jsonl"));

    if (useDb) {
      const { db, owned } = await acquireDb(opts);
      try {
        const resolvedId = resolveDbSessionId(db, path, opts?.cwd);
        if (!resolvedId) throw new Error(`not a kinoko session: ${path}`);
        const detail = db.getSession(resolvedId);
        if (!detail) throw new Error(`not a kinoko session: ${path}`);
        return Session.#fromDbDetail(detail, db, owned);
      } catch (err) {
        if (owned) db.close();
        throw err;
      }
    }

    const records = parseRecords(await Kino.file(path).text());
    const first = records[0];
    if (!first || first.type !== "session") throw new Error(`not a kinoko session: ${path}`);
    const session = new Session(path, first.meta, "jsonl");
    for (const record of records) session.#absorb(record);
    await privateDir(dirname(path));
    await privateFile(path); // a log written before the folder was private
    return session;
  }

  /** Resume a session by `kdb://<id>`, session id/prefix, or `.jsonl` file path. */
  static async resume(idOrPath: string, opts?: SessionLoadOptions): Promise<Session> {
    if (
      isKdbRef(idOrPath) ||
      opts?.store === "db" ||
      (opts?.db !== undefined && opts?.store !== "jsonl") ||
      (shouldUseDb(opts) && !idOrPath.endsWith(".jsonl"))
    ) {
      return Session.load(idOrPath, opts);
    }
    if (!idOrPath.endsWith(".jsonl") && !existsSync(idOrPath) && opts?.cwd !== undefined) {
      const found = findSession(opts.cwd, idOrPath, opts.home);
      if (found) return Session.load(found, { store: "jsonl" });
    }
    return Session.load(idOrPath, opts);
  }

  /** Appends a finalized message, giving it a parentId when it has none. */
  async append(message: Message): Promise<Message> {
    const stored = message.parentId ? message : { ...message, parentId: this.#log.at(-1)?.id };
    const at = Date.now();
    if (this.backend === "db" && this.#db) {
      this.#db.appendMessage(this.meta.id, stored, undefined, at);
      this.#absorb({ type: "message", message: stored, at });
      return stored;
    }
    if (this.backend === "memory") {
      this.#absorb({ type: "message", message: stored, at });
      return stored;
    }
    await this.#write({ type: "message", message: stored, at });
    return stored;
  }

  /** Alias for `append(message)`. */
  async appendMessage(message: Message): Promise<Message> {
    return this.append(message);
  }

  /** Records a compaction: the summary joins the log, `keepFrom` marks the verbatim tail. */
  async markCompaction(summary: Message, keepFrom: string): Promise<Message> {
    const stored = summary.parentId ? summary : { ...summary, parentId: this.#log.at(-1)?.id };
    if (this.backend === "db" && this.#db) {
      this.#db.addCompaction(this.meta.id, stored, keepFrom);
      this.#absorb({ type: "message", message: stored });
      this.#absorb({ type: "compaction", summary: stored.id, keepFrom });
      return stored;
    }
    if (this.backend === "memory") {
      this.#absorb({ type: "message", message: stored });
      this.#absorb({ type: "compaction", summary: stored.id, keepFrom });
      return stored;
    }
    await this.#write({ type: "message", message: stored });
    await this.#write({ type: "compaction", summary: stored.id, keepFrom });
    return stored;
  }

  /** Alias for `markCompaction(summary, keepFrom)`. */
  async appendCompaction(summary: Message, keepFrom: string): Promise<Message> {
    return this.markCompaction(summary, keepFrom);
  }

  /** Moves the head pointer: the branch that `activeBranch` walks changes, nothing else. */
  async setHead(id: string): Promise<void> {
    // Visible immediately, even though the record is still being appended.
    this.#head = id;
    if (this.backend === "db" && this.#db) {
      this.#db.setSessionHead(this.meta.id, id);
    } else if (this.backend === "jsonl") {
      await this.#write({ type: "head", id });
    }
  }

  /** Records a model switch; the last one is what a resume starts with. */
  async setModel(model: SessionModel): Promise<void> {
    if (this.backend === "db" && this.#db) {
      this.#db.setSessionModel(this.meta.id, model);
      this.#absorb({ type: "model", ...model });
    } else if (this.backend === "memory") {
      this.#absorb({ type: "model", ...model });
    } else {
      await this.#write({ type: "model", ...model });
    }
  }

  /** Alias for `setModel(model)`. */
  async appendModel(model: SessionModel): Promise<void> {
    return this.setModel(model);
  }

  /** The last model switched to; undefined when the session kept the one it started with. */
  get model(): SessionModel | undefined {
    return this.#model;
  }

  /** Current head message id, if any. */
  get head(): string | undefined {
    return this.#head;
  }

  /** Every message ever appended, in order: what a session cost, compacted parts and forks included. */
  get history(): readonly Message[] {
    return this.#log;
  }

  /** How many times the history was summarized. */
  get compactions(): number {
    return this.#compactions;
  }

  /** Compaction summary → keepFrom pairs recorded on this session. */
  get compactionRecords(): ReadonlyArray<{ summary: string; keepFrom: string }> {
    return [...this.#compactionBySummary.entries()].map(([summary, keepFrom]) => ({ summary, keepFrom }));
  }

  /** Nothing was ever said in it: not worth keeping, nor offering to resume. */
  get empty(): boolean {
    return this.#log.length === 0;
  }

  /** Delete an empty session from its backing store (JSONL file or DB row). */
  async deleteIfEmpty(): Promise<boolean> {
    if (!this.empty) return false;
    if (this.backend === "db" && this.#db) {
      return this.#db.deleteSession(this.meta.id);
    }
    if (this.backend === "jsonl") {
      await rm(this.path, { force: true });
      return true;
    }
    return true;
  }

  /** Synchronous empty-session cleanup (used on TUI exit). */
  deleteIfEmptySync(): boolean {
    if (!this.empty) return false;
    if (this.backend === "db" && this.#db) {
      return this.#db.deleteSession(this.meta.id);
    }
    if (this.backend === "jsonl") {
      rmSync(this.path, { force: true });
      const folder = dirname(this.path);
      try {
        if (readdirSync(folder).length === 0) rmSync(folder, { recursive: true, force: true });
      } catch {
        // Folder already removed or inaccessible.
      }
      return true;
    }
    return true;
  }

  /** Close an owned DB handle (no-op for JSONL, memory, or externally supplied DB handles). */
  close(): void {
    if (this.#ownsDb && this.#db) {
      this.#db.close();
      this.#db = undefined;
      this.#ownsDb = false;
    }
  }

  /** Root-first messages from the head back to the first message, following parentId. */
  activeBranch(): Message[] {
    const out: Message[] = [];
    let id = this.#head;
    while (id !== undefined) {
      const message = this.#byId.get(id);
      if (!message) break;
      out.push(message);
      id = message.parentId;
    }
    return out.toReversed();
  }

  /** What the model should see: the summary plus the verbatim tail after the last compaction,
   *  followed by everything appended afterwards. Replays each compaction along the active branch
   *  so multiple compactions and a resumed conversation both land at the real end. */
  view(): Message[] {
    const branch = this.activeBranch();
    if (this.#compactionBySummary.size === 0) return branch;
    const view: Message[] = [];
    for (const message of branch) {
      const keepFrom = this.#compactionBySummary.get(message.id);
      if (keepFrom === undefined) {
        view.push(message);
        continue;
      }
      const from = view.findIndex((m) => m.id === keepFrom);
      if (from < 0) {
        view.push(message);
        continue;
      }
      // The tail's replayed thinking and usage belong to the history before the summary (compact.ts).
      const tail = view.slice(from).map(({ replay: _replay, usage: _usage, ...m }) => m);
      view.splice(0, view.length, message, ...tail);
    }
    return view;
  }

  /** One append per record: O_APPEND, so a resumed session can never rewrite earlier lines. */
  async #write(record: Record): Promise<void> {
    await appendFile(this.path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    this.#absorb(record);
  }

  #absorb(record: Record): void {
    if (record.type === "message") {
      this.#byId.set(record.message.id, record.message);
      this.#log.push(record.message);
      this.#head = record.message.id;
    } else if (record.type === "head") {
      this.#head = record.id;
    } else if (record.type === "compaction") {
      this.#compactionBySummary.set(record.summary, record.keepFrom);
      this.#compactions++;
    } else if (record.type === "model") {
      const { type: _type, ...model } = record;
      this.#model = model;
    }
  }
}

/** Open or create a DB-backed session (`store: "db"`). */
export async function openDbSession(opts: SessionOptions): Promise<Session> {
  return Session.open({ ...opts, store: "db" });
}

/** Load or resume a session from a `kdb://<id>` reference, session id, or JSONL path. */
export async function loadSession(idOrPath: string, opts?: SessionLoadOptions): Promise<Session> {
  return Session.resume(idOrPath, opts);
}

/** List sessions persisted in `KinokoDB`. Returns `[]` cleanly when native DB is unavailable. */
export async function listDbSessions(opts?: ListDbSessionsOptions): Promise<SessionRecord[]> {
  if (!opts?.db && !isNativeDbAvailable()) return [];
  const { db, owned } = await acquireDb(opts);
  try {
    return db.listSessions({
      ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts?.projectId !== undefined ? { projectId: opts.projectId } : {}),
      ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
      ...(opts?.includeEmpty !== undefined ? { includeEmpty: opts.includeEmpty } : {}),
    });
  } finally {
    if (owned) db.close();
  }
}

/** Instant FTS5 search across sessions in `KinokoDB`. Returns `[]` cleanly when native DB is unavailable. */
export async function searchSessions(
  query: string,
  opts?: SearchSessionsOptions,
): Promise<SessionSearchHit[]> {
  if (query.trim() === "") return [];
  if (!opts?.db && !isNativeDbAvailable()) return [];
  const { db, owned } = await acquireDb(opts);
  try {
    const limit = opts?.limit ?? 20;
    const rawLimit = opts?.cwd !== undefined ? Math.max(limit * 4, 40) : limit;
    const hits = db.searchSessions(query, rawLimit);
    if (opts?.cwd === undefined) return hits.slice(0, limit);
    return hits.filter((hit) => hit.cwd === opts.cwd).slice(0, limit);
  } finally {
    if (owned) db.close();
  }
}

/** Idempotently sync a JSONL `Session` (or `.jsonl` file path) into `KinokoDB`. */
export async function syncSessionToDb(
  sessionOrPath: Session | string,
  opts?: SessionDbOptions,
): Promise<SyncSessionResult> {
  const session =
    typeof sessionOrPath === "string"
      ? await Session.load(sessionOrPath, { store: "jsonl" })
      : sessionOrPath;

  const { db, owned } = await acquireDb(opts);
  try {
    const existing = db.getSession(session.meta.id);
    const created = existing === null;
    if (created) {
      db.createSession({
        id: session.meta.id,
        cwd: session.meta.cwd,
        model: session.meta.model,
        created: session.meta.created,
      });
    }

    const existingMsgIds = new Set(existing?.messages.map((m) => m.id) ?? []);
    let messagesSynced = 0;
    for (const msg of session.history) {
      if (existingMsgIds.has(msg.id)) continue;
      db.appendMessage(session.meta.id, msg, undefined, session.meta.created);
      existingMsgIds.add(msg.id);
      messagesSynced++;
    }

    const existingCompactions = new Set(existing?.compactions.map((c) => c.summaryMessageId) ?? []);
    for (const c of session.compactionRecords) {
      if (existingCompactions.has(c.summary) || !existingMsgIds.has(c.summary)) continue;
      db.addCompaction(session.meta.id, { id: c.summary, role: "assistant", content: "" }, c.keepFrom, {
        createdAt: session.meta.created,
      });
    }

    if (session.model) {
      db.setSessionModel(session.meta.id, session.model);
    }
    if (session.head) {
      db.setSessionHead(session.meta.id, session.head);
    }

    return { sessionId: session.meta.id, messagesSynced, created };
  } finally {
    if (owned) db.close();
  }
}