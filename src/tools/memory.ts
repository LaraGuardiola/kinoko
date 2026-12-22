// Native semantic memory tools backed by encrypted KinokoDB (FTS5 + vec_cosine).

import type { KinokoDB } from "../db/store.ts";
import type { Tool, ToolContext } from "../types.ts";

export type MemoryStore = Pick<KinokoDB, "saveMemory" | "searchMemories">;

export interface MemoryToolsOptions {
  home?: string;
  db?: MemoryStore;
}

const hasNativeDb = (): boolean =>
  typeof (globalThis as { Kino?: { Database?: unknown } }).Kino?.Database === "function";

const unavailable = (tool: string): string =>
  `${tool} unavailable: native Kino.Database requires the Mycelium AOT runtime (mycelium run / mycelium build).`;

const nonEmpty = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

async function withMemoryStore<T>(
  opts: MemoryToolsOptions | undefined,
  fn: (store: MemoryStore) => T,
): Promise<{ available: true; value: T } | { available: false }> {
  if (opts?.db) return { available: true, value: fn(opts.db) };
  if (!hasNativeDb()) return { available: false };
  const { KinokoDB } = await import("../db/store.ts");
  const db = KinokoDB.open({ home: opts?.home });
  try {
    return { available: true, value: fn(db) };
  } finally {
    db.close();
  }
}

function parseSaveArgs(raw: unknown): {
  kind: string;
  title: string;
  content: string;
  tags: string[];
  importance?: number;
} | string {
  if (!raw || typeof raw !== "object") return "ERROR: memory_save: arguments must be an object";
  const obj = raw as Record<string, unknown>;
  const title = nonEmpty(obj.title);
  if (!title) return "ERROR: memory_save: title must be a non-empty string";
  const content = nonEmpty(obj.content);
  if (!content) return "ERROR: memory_save: content must be a non-empty string";
  const kind = obj.kind === undefined ? "fact" : nonEmpty(obj.kind);
  if (!kind) return "ERROR: memory_save: kind must be a non-empty string";
  if (obj.tags !== undefined && (!Array.isArray(obj.tags) || obj.tags.some((t) => typeof t !== "string"))) {
    return "ERROR: memory_save: tags must be an array of strings";
  }
  const tags = Array.isArray(obj.tags) ? obj.tags.map((t) => t.trim()).filter(Boolean) : [];
  if (obj.importance !== undefined && (typeof obj.importance !== "number" || !Number.isFinite(obj.importance) || obj.importance < 0 || obj.importance > 1)) {
    return "ERROR: memory_save: importance must be a number between 0 and 1";
  }
  const importance = typeof obj.importance === "number" ? obj.importance : undefined;
  return { kind, title, content, tags, importance };
}

function parseSearchArgs(raw: unknown): { query: string; kind?: string; limit: number } | string {
  if (!raw || typeof raw !== "object") return "ERROR: memory_search: arguments must be an object";
  const obj = raw as Record<string, unknown>;
  const query = nonEmpty(obj.query);
  if (!query) return "ERROR: memory_search: query must be a non-empty string";
  const kind = obj.kind === undefined ? undefined : nonEmpty(obj.kind);
  if (obj.kind !== undefined && !kind) return "ERROR: memory_search: kind must be a non-empty string";
  if (obj.limit !== undefined && (typeof obj.limit !== "number" || !Number.isFinite(obj.limit) || obj.limit < 1)) {
    return "ERROR: memory_search: limit must be a positive number";
  }
  const limit = typeof obj.limit === "number" ? Math.min(50, Math.trunc(obj.limit)) : 5;
  return { query, ...(kind ? { kind } : {}), limit };
}

/** Return the `memory_save` and `memory_search` tools backed by KinokoDB. */
export function memoryTools(opts?: MemoryToolsOptions): Tool[] {
  const saveTool: Tool = {
    name: "memory_save",
    description:
      "Save a durable semantic memory (fact, preference, decision, or code pattern) to Kinoko's encrypted store.",
    schema: {
      type: "object",
      properties: {
        kind: { type: "string", description: "Category: fact, preference, decision, or code (default: fact)" },
        title: { type: "string", description: "Short descriptive title" },
        content: { type: "string", description: "Durable memory content" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags" },
        importance: { type: "number", description: "Importance score from 0 to 1 (default: 0.5)" },
      },
      required: ["title", "content"],
    },
    run: async (args: unknown, ctx: ToolContext): Promise<string> => {
      if (ctx.signal?.aborted) return "ERROR: memory_save: aborted";
      const parsed = parseSaveArgs(args);
      if (typeof parsed === "string") return parsed;
      const res = await withMemoryStore(opts, (store) => store.saveMemory(parsed));
      return res.available ? `Saved memory ${res.value.id} [${res.value.kind}] "${res.value.title}"` : unavailable("memory_save");
    },
  };

  const searchTool: Tool = {
    name: "memory_search",
    description: "Search durable semantic memories using hybrid FTS5 + vector cosine similarity.",
    readOnly: true,
    schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        kind: { type: "string", description: "Optional category filter (fact, preference, decision, code)" },
        limit: { type: "number", description: "Maximum number of hits (default: 5)" },
      },
      required: ["query"],
    },
    run: async (args: unknown, ctx: ToolContext): Promise<string> => {
      if (ctx.signal?.aborted) return "ERROR: memory_search: aborted";
      const parsed = parseSearchArgs(args);
      if (typeof parsed === "string") return parsed;
      const res = await withMemoryStore(opts, (store) =>
        store.searchMemories(parsed.query, { ...(parsed.kind ? { kind: parsed.kind } : {}), limit: parsed.limit }),
      );
      if (!res.available) return unavailable("memory_search");
      if (res.value.length === 0) return "No matching memories found.";
      return res.value
        .map((hit) => {
          const sim = hit.cosineSimilarity !== null ? `${(hit.cosineSimilarity * 100).toFixed(1)}%` : `score ${hit.score.toFixed(3)}`;
          const tags = hit.memory.tags.length > 0 ? ` [${hit.memory.tags.join(", ")}]` : "";
          return `- [${hit.memory.id}] (${hit.memory.kind}, ${sim}) ${hit.memory.title}${tags}: ${hit.memory.content}`;
        })
        .join("\n");
    },
  };

  return [saveTool, searchTool];
}
