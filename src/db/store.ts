// Unified native kino:db store for Kinoko sessions, branches, FTS5 search,
// hybrid semantic/episodic memories (FTS5 + vec_cosine RRF), KV store, and tool audit.

import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Database, packVector, type DbCipher, type DbStats } from "kino:db";
import * as pq from "kino:pq";
import { userHome } from "../home.ts";
import type { Image, Message, Role, StopReason, ToolCall, Usage } from "../types.ts";
import type { SessionMeta, SessionModel } from "../session.ts";
import {
  createPqIdentityFromKeyPair,
  kinokoDir,
  resolveDbEncryption,
  savePqIdentity,
  type DbPrivacyMode,
  type PqIdentity,
} from "./keys.ts";
import { applySchema } from "./schema.ts";

export const LOCAL_EMBEDDING_DIMS = 64;
export const LOCAL_EMBEDDING_MODEL = "local-hash-64d";

export type TextEmbedder = (text: string) => Promise<Float32Array | readonly number[] | Buffer>;

export interface KinokoDbOpenOptions {
  path?: string;
  home?: string;
  mode?: DbPrivacyMode;
  passphrase?: string;
  cipher?: DbCipher;
  iterations?: number;
  embedder?: TextEmbedder;
  readonly?: boolean;
  create?: boolean;
}

export interface ProjectRecord {
  id: string;
  cwd: string;
  name: string;
  lastOpenedAt: number;
  createdAt: number;
  archived: boolean;
}

export interface CreateSessionInput {
  id?: string;
  cwd: string;
  model: string;
  title?: string;
  created?: number;
  activeModel?: SessionModel;
  branchName?: string;
}

export interface SessionRecord {
  id: string;
  projectId: string;
  cwd: string;
  title: string | null;
  initialModel: string;
  activeModel: string | null;
  activeBaseUrl: string | null;
  activeContextWindow: number | null;
  activeBranchId: string | null;
  headMessageId: string | null;
  messageCount: number;
  compactionCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface BranchRecord {
  id: string;
  sessionId: string;
  name: string;
  headMessageId: string | null;
  parentBranchId: string | null;
  forkFromMessageId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface StoredMessageRecord {
  seq: number;
  sessionId: string;
  branchId: string;
  createdAt: number;
  tokensEst: number;
  message: Message;
}

export interface CompactionRecord {
  id: string;
  sessionId: string;
  branchId: string;
  summaryMessageId: string;
  keepFromMessageId: string;
  tokensBefore: number | null;
  tokensAfter: number | null;
  createdAt: number;
}

export interface SessionDetail {
  session: SessionRecord;
  meta: SessionMeta;
  model?: SessionModel;
  branches: BranchRecord[];
  messages: Message[];
  compactions: CompactionRecord[];
}

export interface ListSessionsOptions {
  cwd?: string;
  projectId?: string;
  limit?: number;
  offset?: number;
  includeEmpty?: boolean;
}

export interface SessionSearchHit {
  sessionId: string;
  messageId: string;
  branchId: string;
  role: Role;
  content: string;
  title: string | null;
  cwd: string;
  createdAt: number;
  rank: number;
}

export interface SaveMemoryInput {
  id?: string;
  kind: string;
  title: string;
  content: string;
  tags?: string[];
  importance?: number;
  pinned?: boolean;
  projectId?: string;
  vec?: Buffer | Float32Array | readonly number[];
  embeddingModel?: string;
}

export interface MemoryRecord {
  id: string;
  projectId: string | null;
  kind: string;
  title: string;
  content: string;
  tags: string[];
  importance: number;
  pinned: boolean;
  embeddingModel: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SearchMemoriesOptions {
  kind?: string;
  projectId?: string;
  limit?: number;
  queryVec?: Buffer | Float32Array | readonly number[];
}

export interface MemorySearchResult {
  memory: MemoryRecord;
  score: number;
  ftsRank: number | null;
  vecRank: number | null;
  cosineSimilarity: number | null;
}

export interface ListMemoriesOptions {
  kind?: string;
  projectId?: string;
  pinned?: boolean;
  limit?: number;
  offset?: number;
}

export interface ToolAuditEntry {
  id?: string;
  sessionId?: string;
  messageId?: string;
  agentId?: string;
  toolName: string;
  argsJson: string;
  decision?: "auto" | "approved" | "denied" | "blocked";
  approvedBy?: "tui" | "app" | "telegram" | "policy";
  ok: boolean;
  durationMs: number;
  exitCode?: number;
  createdAt?: number;
}

export interface KinokoDbStats {
  db: DbStats;
  path: string;
  mode: DbPrivacyMode;
  counts: {
    projects: number;
    sessions: number;
    messages: number;
    compactions: number;
    memories: number;
    toolAudit: number;
    kvStore: number;
  };
}

interface SessionRow {
  id: string;
  project_id: string;
  cwd: string;
  title: string | null;
  initial_model: string;
  active_model: string | null;
  active_base_url: string | null;
  active_context_window: number | null;
  active_branch_id: string | null;
  head_message_id: string | null;
  message_count: number;
  compaction_count: number;
  created_at: number;
  updated_at: number;
}

interface BranchRow {
  id: string;
  session_id: string;
  name: string;
  head_message_id: string | null;
  parent_branch_id: string | null;
  fork_from_message_id: string | null;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  seq: number;
  id: string;
  session_id: string;
  branch_id: string;
  parent_id: string | null;
  role: Role;
  content: string;
  thinking: string | null;
  tool_calls_json: string | null;
  tool_call_id: string | null;
  images_json: string | null;
  diff: string | null;
  code: string | null;
  stop_reason: StopReason | null;
  usage_json: string | null;
  replay_json: string | null;
  tokens_est: number;
  created_at: number;
}

interface CompactionRow {
  id: string;
  session_id: string;
  branch_id: string;
  summary_message_id: string;
  keep_from_message_id: string;
  tokens_before: number | null;
  tokens_after: number | null;
  created_at: number;
}

interface MemoryRow {
  id: string;
  project_id: string | null;
  kind: string;
  title: string;
  content: string;
  tags_json: string;
  importance: number;
  pinned: number;
  embedding_model: string | null;
  created_at: number;
  updated_at: number;
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Deterministic lightweight 64-dim L2-normalized Float32Array text embedder packed via `packVector`. */
export function embedTextLocal(text: string): Buffer {
  const vec = new Float32Array(LOCAL_EMBEDDING_DIMS);
  const normalized = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const tokens = normalized.match(/[a-z0-9_]+/g);
  if (!tokens || tokens.length === 0) return packVector(vec);

  const addFeature = (feature: string, weight: number): void => {
    const h = fnv1a32(feature);
    const idx = h & (LOCAL_EMBEDDING_DIMS - 1);
    const sign = (h & 0x100) !== 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  };

  for (const token of tokens) {
    addFeature(`w:${token}`, 1.0);
    if (token.length >= 3) {
      for (let i = 0; i <= token.length - 3; i++) {
        addFeature(`g:${token.slice(i, i + 3)}`, 0.45);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < LOCAL_EMBEDDING_DIMS; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq > 0) {
    const invNorm = 1 / Math.sqrt(normSq);
    for (let i = 0; i < LOCAL_EMBEDDING_DIMS; i++) {
      vec[i] = (vec[i] ?? 0) * invNorm;
    }
  }

  return packVector(vec);
}

function projectIdForCwd(cwd: string): string {
  return Kino.hash(cwd).toString(36);
}

function toFtsQuery(raw: string): string | null {
  const terms = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'()*^:]/g, "").trim())
    .filter((t) => t.length > 0);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"`).join(" OR ");
}

function mapSessionRow(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    cwd: row.cwd,
    title: row.title,
    initialModel: row.initial_model,
    activeModel: row.active_model,
    activeBaseUrl: row.active_base_url,
    activeContextWindow: row.active_context_window,
    activeBranchId: row.active_branch_id,
    headMessageId: row.head_message_id,
    messageCount: row.message_count,
    compactionCount: row.compaction_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBranchRow(row: BranchRow): BranchRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    name: row.name,
    headMessageId: row.head_message_id,
    parentBranchId: row.parent_branch_id,
    forkFromMessageId: row.fork_from_message_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row: MessageRow): Message {
  const msg: Message = {
    id: row.id,
    role: row.role,
    content: row.content,
  };
  if (row.parent_id !== null) msg.parentId = row.parent_id;
  if (row.thinking !== null) msg.thinking = row.thinking;
  if (row.tool_calls_json !== null) msg.toolCalls = JSON.parse(row.tool_calls_json) as ToolCall[];
  if (row.tool_call_id !== null) msg.toolCallId = row.tool_call_id;
  if (row.images_json !== null) msg.images = JSON.parse(row.images_json) as Image[];
  if (row.diff !== null) msg.diff = row.diff;
  if (row.code !== null) msg.code = row.code;
  if (row.stop_reason !== null) msg.stop = row.stop_reason;
  if (row.usage_json !== null) msg.usage = JSON.parse(row.usage_json) as Usage;
  if (row.replay_json !== null) msg.replay = JSON.parse(row.replay_json) as unknown;
  return msg;
}

function mapCompactionRow(row: CompactionRow): CompactionRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    branchId: row.branch_id,
    summaryMessageId: row.summary_message_id,
    keepFromMessageId: row.keep_from_message_id,
    tokensBefore: row.tokens_before,
    tokensAfter: row.tokens_after,
    createdAt: row.created_at,
  };
}

function mapMemoryRow(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    tags: JSON.parse(row.tags_json) as string[],
    importance: row.importance,
    pinned: row.pinned === 1,
    embeddingModel: row.embedding_model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toVectorBuffer(vec: Buffer | Float32Array | readonly number[]): Buffer {
  return Buffer.isBuffer(vec) ? vec : packVector(vec);
}

function deriveTitle(content: string): string | null {
  if (content.startsWith("[kinoko]")) return null;
  const firstLine = content.split("\n")[0]?.trim() ?? "";
  return firstLine ? firstLine.slice(0, 100) : null;
}

function estimateTokens(msg: Message): number {
  return Math.ceil(((msg.content?.length ?? 0) + (msg.thinking?.length ?? 0)) / 4);
}

export class KinokoDB {
  readonly db: Database;
  readonly path: string;
  readonly mode: DbPrivacyMode;
  readonly #home: string;
  readonly #cipher: DbCipher;
  #embedder: TextEmbedder | undefined;
  #txDepth = 0;
  #closed = false;

  private constructor(
    db: Database,
    meta: {
      path: string;
      home: string;
      mode: DbPrivacyMode;
      cipher: DbCipher;
      embedder?: TextEmbedder;
    },
  ) {
    this.db = db;
    this.path = meta.path;
    this.mode = meta.mode;
    this.#home = meta.home;
    this.#cipher = meta.cipher;
    this.#embedder = meta.embedder;
  }

  /** Open or create a Kinoko database with Post-Quantum encryption by default. */
  static open(opts?: KinokoDbOpenOptions): KinokoDB {
    const mode: DbPrivacyMode = opts?.mode ?? "private-pq";
    const home = opts?.home ?? userHome();
    const cipher: DbCipher = opts?.cipher ?? "aes-256-gcm";
    const dbPath = mode === "ephemeral" ? ":memory:" : (opts?.path ?? join(kinokoDir(home), "kinoko.kdb"));

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }

    const encryption = resolveDbEncryption(mode, {
      homeDir: home,
      passphrase: opts?.passphrase,
      cipher,
      iterations: opts?.iterations,
    });

    const db = new Database(dbPath, {
      wal: dbPath !== ":memory:",
      readonly: opts?.readonly,
      create: opts?.create,
      encryption,
    });

    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      PRAGMA synchronous = NORMAL;
    `);

    if (!opts?.readonly) {
      applySchema(db);
    }

    return new KinokoDB(db, {
      path: dbPath,
      home,
      mode,
      cipher,
      embedder: opts?.embedder,
    });
  }

  /** Run `fn` atomically inside a SQLite transaction (re-entrant via SAVEPOINT). */
  transaction<T>(fn: () => T): T {
    if (this.#txDepth === 0) {
      return this.db.transaction(() => {
        this.#txDepth++;
        try {
          return fn();
        } finally {
          this.#txDepth--;
        }
      })();
    }
    const sp = `sp_${this.#txDepth}`;
    this.#txDepth++;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw err;
    } finally {
      this.#txDepth--;
    }
  }

  /** Register or clear an optional async embedder hook for local embedding models. */
  setEmbedder(embedder?: TextEmbedder): void {
    this.#embedder = embedder;
  }

  /** Compute a packed vector using the configured async embedder, or `embedTextLocal` fallback. */
  async embedAsync(text: string): Promise<{ vec: Buffer; model: string }> {
    if (this.#embedder) {
      const raw = await this.#embedder(text);
      return { vec: toVectorBuffer(raw), model: "custom" };
    }
    return { vec: embedTextLocal(text), model: LOCAL_EMBEDDING_MODEL };
  }

  /** Ensure a project record exists for `cwd` and update its `last_opened_at` timestamp. */
  ensureProject(cwd: string, name = basename(cwd) || cwd, now = Date.now()): ProjectRecord {
    const id = projectIdForCwd(cwd);
    this.db.run(
      `INSERT INTO projects (id, cwd, name, last_opened_at, created_at, archived)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT(cwd) DO UPDATE SET
         name = excluded.name,
         last_opened_at = MAX(projects.last_opened_at, excluded.last_opened_at)`,
      id,
      cwd,
      name,
      now,
      now,
    );
    const row = this.db
      .query<{
        id: string;
        cwd: string;
        name: string;
        last_opened_at: number;
        created_at: number;
        archived: number;
      }>("SELECT id, cwd, name, last_opened_at, created_at, archived FROM projects WHERE cwd = ?")
      .get(cwd)!;
    return {
      id: row.id,
      cwd: row.cwd,
      name: row.name,
      lastOpenedAt: row.last_opened_at,
      createdAt: row.created_at,
      archived: row.archived === 1,
    };
  }

  // ---------------------------------------------------------------------------
  // Sessions API
  // ---------------------------------------------------------------------------

  createSession(input: CreateSessionInput): SessionRecord {
    const now = input.created ?? Date.now();
    const id = input.id ?? crypto.randomUUID();
    const branchName = input.branchName ?? "main";
    const branchId = `${id}:${branchName}`;

    return mapSessionRow(
      this.transaction(() => {
        const project = this.ensureProject(input.cwd, undefined, now);
        this.db.run(
          `INSERT INTO sessions (
             id, project_id, cwd, title, initial_model, active_model, active_base_url,
             active_context_window, active_branch_id, head_message_id, message_count,
             compaction_count, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, ?)`,
          id,
          project.id,
          input.cwd,
          input.title ?? null,
          input.model,
          input.activeModel?.model ?? null,
          input.activeModel?.baseUrl ?? null,
          input.activeModel?.contextWindow ?? null,
          branchId,
          now,
          now,
        );
        this.db.run(
          `INSERT INTO session_branches (
             id, session_id, name, head_message_id, parent_branch_id, fork_from_message_id, created_at, updated_at
           ) VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?)`,
          branchId,
          id,
          branchName,
          now,
          now,
        );
        return this.db
          .query<SessionRow>("SELECT * FROM sessions WHERE id = ?")
          .get(id)!;
      }),
    );
  }

  appendMessage(sessionId: string, msg: Message, branchId?: string, at = Date.now()): StoredMessageRecord {
    return this.transaction(() => {
      const session = this.db
        .query<SessionRow>("SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL")
        .get(sessionId);
      if (!session) throw new Error(`Session not found: ${sessionId}`);

      let targetBranch: BranchRow | null = null;
      if (branchId) {
        targetBranch = this.db
          .query<BranchRow>("SELECT * FROM session_branches WHERE session_id = ? AND (id = ? OR name = ?)")
          .get(sessionId, branchId, branchId);
        if (!targetBranch) throw new Error(`Branch not found: ${branchId} in session ${sessionId}`);
      } else if (session.active_branch_id) {
        targetBranch = this.db
          .query<BranchRow>("SELECT * FROM session_branches WHERE id = ?")
          .get(session.active_branch_id);
      }

      if (!targetBranch) {
        const fallbackId = `${sessionId}:main`;
        this.db.run(
          `INSERT INTO session_branches (id, session_id, name, head_message_id, created_at, updated_at)
           VALUES (?, ?, 'main', ?, ?, ?)`,
          fallbackId,
          sessionId,
          session.head_message_id,
          at,
          at,
        );
        const created = this.db
          .query<BranchRow>("SELECT * FROM session_branches WHERE id = ?")
          .get(fallbackId);
        if (!created) throw new Error(`Failed to create fallback branch: ${fallbackId}`);
        targetBranch = created;
      }

      const parentId = msg.parentId ?? targetBranch.head_message_id ?? undefined;
      const storedMsg: Message = parentId !== undefined ? { ...msg, parentId } : { ...msg };
      const tokensEst = estimateTokens(storedMsg);

      const res = this.db.run(
        `INSERT INTO messages (
           id, session_id, branch_id, parent_id, role, content, thinking,
           tool_calls_json, tool_call_id, images_json, diff, code, stop_reason,
           usage_json, replay_json, tokens_est, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        storedMsg.id,
        sessionId,
        targetBranch.id,
        storedMsg.parentId ?? null,
        storedMsg.role,
        storedMsg.content,
        storedMsg.thinking ?? null,
        storedMsg.toolCalls ? JSON.stringify(storedMsg.toolCalls) : null,
        storedMsg.toolCallId ?? null,
        storedMsg.images ? JSON.stringify(storedMsg.images) : null,
        storedMsg.diff ?? null,
        storedMsg.code ?? null,
        storedMsg.stop ?? null,
        storedMsg.usage ? JSON.stringify(storedMsg.usage) : null,
        storedMsg.replay !== undefined ? JSON.stringify(storedMsg.replay) : null,
        tokensEst,
        at,
      );

      this.db.run(
        "UPDATE session_branches SET head_message_id = ?, updated_at = ? WHERE id = ?",
        storedMsg.id,
        at,
        targetBranch.id,
      );

      const nextTitle =
        session.title === null && storedMsg.role === "user" ? deriveTitle(storedMsg.content) : null;
      const isActiveBranch =
        session.active_branch_id === null || session.active_branch_id === targetBranch.id;

      this.db.run(
        `UPDATE sessions SET
           title = COALESCE(title, ?),
           active_branch_id = COALESCE(active_branch_id, ?),
           head_message_id = CASE WHEN ? = 1 THEN ? ELSE head_message_id END,
           message_count = message_count + 1,
           updated_at = MAX(updated_at, ?)
         WHERE id = ?`,
        nextTitle,
        targetBranch.id,
        isActiveBranch ? 1 : 0,
        storedMsg.id,
        at,
        sessionId,
      );

      return {
        seq: res.lastInsertRowid,
        sessionId,
        branchId: targetBranch.id,
        createdAt: at,
        tokensEst,
        message: storedMsg,
      };
    });
  }

  setSessionModel(sessionId: string, model: SessionModel, at = Date.now()): void {
    const res = this.db.run(
      `UPDATE sessions SET
         active_model = ?,
         active_base_url = ?,
         active_context_window = ?,
         updated_at = MAX(updated_at, ?)
       WHERE id = ? AND deleted_at IS NULL`,
      model.model,
      model.baseUrl,
      model.contextWindow ?? null,
      at,
      sessionId,
    );
    if (res.changes === 0) throw new Error(`Session not found: ${sessionId}`);
  }

  setSessionHead(sessionId: string, messageId: string, branchId?: string, at = Date.now()): void {
    this.transaction(() => {
      const session = this.db
        .query<SessionRow>("SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL")
        .get(sessionId);
      if (!session) throw new Error(`Session not found: ${sessionId}`);

      const targetBranchId = branchId ?? session.active_branch_id;
      if (targetBranchId) {
        this.db.run(
          "UPDATE session_branches SET head_message_id = ?, updated_at = ? WHERE id = ? AND session_id = ?",
          messageId,
          at,
          targetBranchId,
          sessionId,
        );
      }
      this.db.run(
        "UPDATE sessions SET head_message_id = ?, active_branch_id = COALESCE(?, active_branch_id), updated_at = MAX(updated_at, ?) WHERE id = ?",
        messageId,
        targetBranchId ?? null,
        at,
        sessionId,
      );
    });
  }

  getSession(sessionId: string): SessionDetail | null {
    const row = this.db
      .query<SessionRow>("SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL")
      .get(sessionId);
    if (!row) return null;

    const branchRows = this.db
      .query<BranchRow>("SELECT * FROM session_branches WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId);
    const messageRows = this.db
      .query<MessageRow>("SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC")
      .all(sessionId);
    const compactionRows = this.db
      .query<CompactionRow>("SELECT * FROM compactions WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId);

    const session = mapSessionRow(row);
    const meta: SessionMeta = {
      id: session.id,
      created: session.createdAt,
      cwd: session.cwd,
      model: session.initialModel,
    };
    const model: SessionModel | undefined =
      session.activeModel !== null && session.activeBaseUrl !== null
        ? {
            model: session.activeModel,
            baseUrl: session.activeBaseUrl,
            ...(session.activeContextWindow !== null ? { contextWindow: session.activeContextWindow } : {}),
          }
        : undefined;

    return {
      session,
      meta,
      ...(model ? { model } : {}),
      branches: branchRows.map(mapBranchRow),
      messages: messageRows.map(mapMessageRow),
      compactions: compactionRows.map(mapCompactionRow),
    };
  }

  listSessions(opts?: ListSessionsOptions): SessionRecord[] {
    const clauses: string[] = ["deleted_at IS NULL"];
    const params: (string | number)[] = [];

    if (opts?.cwd !== undefined) {
      clauses.push("cwd = ?");
      params.push(opts.cwd);
    }
    if (opts?.projectId !== undefined) {
      clauses.push("project_id = ?");
      params.push(opts.projectId);
    }
    if (opts?.includeEmpty === false) {
      clauses.push("message_count > 0");
    }

    const limit = opts?.limit ?? 50;
    const offset = opts?.offset ?? 0;
    const sql = `SELECT * FROM sessions WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.query<SessionRow>(sql).all(...params).map(mapSessionRow);
  }

  searchSessions(query: string, limit = 20): SessionSearchHit[] {
    const fts = toFtsQuery(query);
    if (!fts) return [];

    interface HitRow {
      session_id: string;
      message_id: string;
      branch_id: string;
      role: Role;
      content: string;
      title: string | null;
      cwd: string;
      created_at: number;
      rank: number;
    }

    const rows = this.db
      .query<HitRow>(
        `SELECT m.session_id, m.id AS message_id, m.branch_id, m.role, m.content,
                s.title, s.cwd, m.created_at, bm25(messages_fts) AS rank
         FROM messages_fts
         JOIN messages m ON m.seq = messages_fts.rowid
         JOIN sessions s ON s.id = m.session_id
         WHERE s.deleted_at IS NULL AND messages_fts MATCH ?
         ORDER BY rank ASC, m.created_at DESC
         LIMIT ?`,
      )
      .all(fts, limit);

    return rows.map((r) => ({
      sessionId: r.session_id,
      messageId: r.message_id,
      branchId: r.branch_id,
      role: r.role,
      content: r.content,
      title: r.title,
      cwd: r.cwd,
      createdAt: r.created_at,
      rank: r.rank,
    }));
  }

  forkBranch(sessionId: string, name: string, fromMessageId?: string): BranchRecord {
    const now = Date.now();
    return mapBranchRow(
      this.transaction(() => {
        const session = this.db
          .query<SessionRow>("SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL")
          .get(sessionId);
        if (!session) throw new Error(`Session not found: ${sessionId}`);

        const forkPoint = fromMessageId ?? session.head_message_id;
        if (forkPoint !== null) {
          const msg = this.db
            .query<{ id: string }>("SELECT id FROM messages WHERE id = ? AND session_id = ?")
            .get(forkPoint, sessionId);
          if (!msg) throw new Error(`Fork message not found: ${forkPoint} in session ${sessionId}`);
        }

        const branchId = crypto.randomUUID();
        this.db.run(
          `INSERT INTO session_branches (
             id, session_id, name, head_message_id, parent_branch_id, fork_from_message_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          branchId,
          sessionId,
          name,
          forkPoint,
          session.active_branch_id,
          forkPoint,
          now,
          now,
        );

        this.db.run(
          "UPDATE sessions SET active_branch_id = ?, head_message_id = ?, updated_at = ? WHERE id = ?",
          branchId,
          forkPoint,
          now,
          sessionId,
        );

        return this.db
          .query<BranchRow>("SELECT * FROM session_branches WHERE id = ?")
          .get(branchId)!;
      }),
    );
  }

  addCompaction(
    sessionId: string,
    summary: Message | string,
    keepFrom: string,
    opts?: { branchId?: string; tokensBefore?: number; tokensAfter?: number; createdAt?: number },
  ): CompactionRecord {
    const now = opts?.createdAt ?? Date.now();
    return mapCompactionRow(
      this.transaction(() => {
        const session = this.db
          .query<SessionRow>("SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL")
          .get(sessionId);
        if (!session) throw new Error(`Session not found: ${sessionId}`);

        let summaryMsgId: string;
        let targetBranchId = opts?.branchId ?? session.active_branch_id ?? `${sessionId}:main`;

        if (typeof summary === "string") {
          const msg: Message = { id: crypto.randomUUID(), role: "assistant", content: summary };
          const stored = this.appendMessage(sessionId, msg, opts?.branchId, now);
          summaryMsgId = stored.message.id;
          targetBranchId = stored.branchId;
        } else {
          const existing = this.db
            .query<{ id: string; branch_id: string }>("SELECT id, branch_id FROM messages WHERE id = ? AND session_id = ?")
            .get(summary.id, sessionId);
          if (existing) {
            summaryMsgId = existing.id;
            targetBranchId = opts?.branchId ?? existing.branch_id;
          } else {
            const stored = this.appendMessage(sessionId, summary, opts?.branchId, now);
            summaryMsgId = stored.message.id;
            targetBranchId = stored.branchId;
          }
        }

        const id = crypto.randomUUID();
        this.db.run(
          `INSERT INTO compactions (
             id, session_id, branch_id, summary_message_id, keep_from_message_id, tokens_before, tokens_after, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          sessionId,
          targetBranchId,
          summaryMsgId,
          keepFrom,
          opts?.tokensBefore ?? null,
          opts?.tokensAfter ?? null,
          now,
        );

        this.db.run(
          "UPDATE sessions SET compaction_count = compaction_count + 1, updated_at = MAX(updated_at, ?) WHERE id = ?",
          now,
          sessionId,
        );

        return this.db
          .query<CompactionRow>("SELECT * FROM compactions WHERE id = ?")
          .get(id)!;
      }),
    );
  }

  deleteSession(sessionId: string): boolean {
    const res = this.db.run("DELETE FROM sessions WHERE id = ?", sessionId);
    return res.changes > 0;
  }

  // ---------------------------------------------------------------------------
  // Semantic Memory API (Hybrid FTS5 + vec_cosine RRF)
  // ---------------------------------------------------------------------------

  saveMemory(input: SaveMemoryInput): MemoryRecord {
    const now = Date.now();
    const id = input.id ?? crypto.randomUUID();
    const tagsJson = JSON.stringify(input.tags ?? []);
    const importance = input.importance ?? 0.5;
    const pinned = input.pinned ? 1 : 0;
    const vecBlob =
      input.vec !== undefined
        ? toVectorBuffer(input.vec)
        : embedTextLocal(`${input.title}\n${input.content}\n${(input.tags ?? []).join(" ")}`);
    const embeddingModel = input.vec !== undefined ? (input.embeddingModel ?? "custom") : LOCAL_EMBEDDING_MODEL;

    this.db.run(
      `INSERT INTO memories (
         id, project_id, kind, title, content, tags_json, importance, pinned,
         embedding_model, vec, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         project_id = excluded.project_id,
         kind = excluded.kind,
         title = excluded.title,
         content = excluded.content,
         tags_json = excluded.tags_json,
         importance = excluded.importance,
         pinned = excluded.pinned,
         embedding_model = excluded.embedding_model,
         vec = excluded.vec,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      id,
      input.projectId ?? null,
      input.kind,
      input.title,
      input.content,
      tagsJson,
      importance,
      pinned,
      embeddingModel,
      vecBlob,
      now,
      now,
    );

    const row = this.db.query<MemoryRow>("SELECT * FROM memories WHERE id = ?").get(id)!;
    return mapMemoryRow(row);
  }

  /** Async memory save that uses the registered custom embedder if configured, otherwise `embedTextLocal`. */
  async saveMemoryAsync(input: SaveMemoryInput): Promise<MemoryRecord> {
    if (input.vec !== undefined || !this.#embedder) {
      return this.saveMemory(input);
    }
    const { vec, model } = await this.embedAsync(
      `${input.title}\n${input.content}\n${(input.tags ?? []).join(" ")}`,
    );
    return this.saveMemory({ ...input, vec, embeddingModel: input.embeddingModel ?? model });
  }

  searchMemories(query: string, opts?: SearchMemoriesOptions): MemorySearchResult[] {
    const limit = opts?.limit ?? 10;
    const candidateLimit = Math.max(limit * 4, 24);
    const fts = toFtsQuery(query);
    const qVec = opts?.queryVec !== undefined ? toVectorBuffer(opts.queryVec) : embedTextLocal(query);

    const filterClauses: string[] = ["m.deleted_at IS NULL"];
    const filterParams: string[] = [];
    if (opts?.kind !== undefined) {
      filterClauses.push("m.kind = ?");
      filterParams.push(opts.kind);
    }
    if (opts?.projectId !== undefined) {
      filterClauses.push("(m.project_id = ? OR m.project_id IS NULL)");
      filterParams.push(opts.projectId);
    }
    const whereBase = filterClauses.join(" AND ");

    const ftsRanks = new Map<string, number>();
    const byId = new Map<string, MemoryRecord>();

    if (fts) {
      const ftsRows = this.db
        .query<MemoryRow>(
          `SELECT m.id, m.project_id, m.kind, m.title, m.content, m.tags_json, m.importance,
                  m.pinned, m.embedding_model, m.created_at, m.updated_at
           FROM memories_fts
           JOIN memories m ON m.seq = memories_fts.rowid
           WHERE ${whereBase} AND memories_fts MATCH ?
           ORDER BY bm25(memories_fts) ASC, m.importance DESC
           LIMIT ?`,
        )
        .all(...filterParams, fts, candidateLimit);

      for (let i = 0; i < ftsRows.length; i++) {
        const row = ftsRows[i]!;
        ftsRanks.set(row.id, i + 1);
        byId.set(row.id, mapMemoryRow(row));
      }
    }

    const vecRanks = new Map<string, { rank: number; sim: number }>();
    interface VecRow extends MemoryRow {
      cosine_sim: number;
    }
    const vecRows = this.db
      .query<VecRow>(
        `SELECT m.id, m.project_id, m.kind, m.title, m.content, m.tags_json, m.importance,
                m.pinned, m.embedding_model, m.created_at, m.updated_at,
                vec_cosine(m.vec, ?) AS cosine_sim
         FROM memories m
         WHERE ${whereBase} AND m.vec IS NOT NULL AND vec_dims(m.vec) = vec_dims(?)
         ORDER BY cosine_sim DESC, m.importance DESC
         LIMIT ?`,
      )
      .all(qVec, ...filterParams, qVec, candidateLimit);

    for (let i = 0; i < vecRows.length; i++) {
      const row = vecRows[i]!;
      vecRanks.set(row.id, { rank: i + 1, sim: row.cosine_sim });
      if (!byId.has(row.id)) byId.set(row.id, mapMemoryRow(row));
    }

    const RRF_K = 60;
    const results: MemorySearchResult[] = [];
    for (const [id, memory] of byId.entries()) {
      const fRank = ftsRanks.get(id) ?? null;
      const vEntry = vecRanks.get(id);
      const vRank = vEntry?.rank ?? null;
      const rrf = (fRank !== null ? 1 / (RRF_K + fRank) : 0) + (vRank !== null ? 1 / (RRF_K + vRank) : 0);
      const score = rrf * (1 + 0.1 * memory.importance);
      results.push({
        memory,
        score,
        ftsRank: fRank,
        vecRank: vRank,
        cosineSimilarity: vEntry?.sim ?? null,
      });
    }

    results.sort((a, b) => b.score - a.score || b.memory.updatedAt - a.memory.updatedAt);
    return results.slice(0, limit);
  }

  /** Async hybrid memory search using the configured custom embedder if present. */
  async searchMemoriesAsync(query: string, opts?: SearchMemoriesOptions): Promise<MemorySearchResult[]> {
    if (opts?.queryVec !== undefined || !this.#embedder) {
      return this.searchMemories(query, opts);
    }
    const { vec } = await this.embedAsync(query);
    return this.searchMemories(query, { ...opts, queryVec: vec });
  }

  listMemories(opts?: ListMemoriesOptions): MemoryRecord[] {
    const clauses: string[] = ["deleted_at IS NULL"];
    const params: (string | number)[] = [];

    if (opts?.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(opts.kind);
    }
    if (opts?.projectId !== undefined) {
      clauses.push("project_id = ?");
      params.push(opts.projectId);
    }
    if (opts?.pinned !== undefined) {
      clauses.push("pinned = ?");
      params.push(opts.pinned ? 1 : 0);
    }

    const limit = opts?.limit ?? 100;
    const offset = opts?.offset ?? 0;
    const sql = `SELECT * FROM memories WHERE ${clauses.join(" AND ")} ORDER BY pinned DESC, importance DESC, updated_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.query<MemoryRow>(sql).all(...params).map(mapMemoryRow);
  }

  deleteMemory(id: string): boolean {
    const res = this.db.run("DELETE FROM memories WHERE id = ?", id);
    return res.changes > 0;
  }

  // ---------------------------------------------------------------------------
  // Agent Magic Helpers
  // ---------------------------------------------------------------------------

  kvGet<T = unknown>(key: string, namespace = "default"): T | undefined {
    const row = this.db
      .query<{ value_json: string }>("SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?")
      .get(namespace, key);
    if (!row) return undefined;
    return JSON.parse(row.value_json) as T;
  }

  kvSet(key: string, value: unknown, namespace = "default"): void {
    const now = Date.now();
    this.db.run(
      `INSERT INTO kv_store (namespace, key, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      namespace,
      key,
      JSON.stringify(value),
      now,
    );
  }

  logToolAudit(entry: ToolAuditEntry): string {
    const id = entry.id ?? crypto.randomUUID();
    const now = entry.createdAt ?? Date.now();
    this.db.run(
      `INSERT INTO tool_audit (
         id, session_id, message_id, agent_id, tool_name, args_json,
         decision, approved_by, ok, status, duration_ms, exit_code, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      entry.sessionId ?? null,
      entry.messageId ?? null,
      entry.agentId ?? null,
      entry.toolName,
      entry.argsJson,
      entry.decision ?? "auto",
      entry.approvedBy ?? null,
      entry.ok ? 1 : 0,
      entry.ok ? "ok" : "error",
      Math.max(0, Math.round(entry.durationMs)),
      entry.exitCode ?? null,
      now,
    );
    return id;
  }

  stats(): KinokoDbStats {
    const countOf = (table: string, where = ""): number => {
      const row = this.db
        .query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`)
        .get();
      return row?.n ?? 0;
    };

    return {
      db: this.db.stats(),
      path: this.path,
      mode: this.mode,
      counts: {
        projects: countOf("projects"),
        sessions: countOf("sessions", "deleted_at IS NULL"),
        messages: countOf("messages"),
        compactions: countOf("compactions"),
        memories: countOf("memories", "deleted_at IS NULL"),
        toolAudit: countOf("tool_audit"),
        kvStore: countOf("kv_store"),
      },
    };
  }

  /** Rotate the Post-Quantum X25519-ML-KEM-768 identity and re-wrap the database DEK in place. */
  rekeyPq(): { identity: PqIdentity; path: string } {
    if (this.mode !== "private-pq") {
      throw new Error(`rekeyPq() requires "private-pq" mode (current mode: "${this.mode}")`);
    }
    const next = createPqIdentityFromKeyPair(pq.generateKeyPair(), Date.now(), Date.now());
    this.db.rekey({
      keyPair: {
        publicKey: next.publicKey,
        secretKey: next.secretKey,
      },
      cipher: this.#cipher,
    });
    const path = savePqIdentity(next, this.#home);
    return { identity: next, path };
  }

  backup(destPath: string): void {
    if (destPath !== ":memory:") {
      mkdirSync(dirname(destPath), { recursive: true, mode: 0o700 });
    }
    this.db.backup(destPath);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.db.pragma("wal_checkpoint(PASSIVE)");
    } catch {
      // Best-effort checkpoint before closing (e.g., readonly or :memory: handles).
    }
    this.db.close();
  }
}
