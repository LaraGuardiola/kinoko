import { resolve } from "node:path";
import { MAX_IMAGE_BYTES, sniffMime, toImage } from "../images.ts";
import { remember } from "./tracker";
import type { Tool, ToolContext, ToolResult } from "../types";

const DEFAULT_LIMIT = 2000;
/** ~10k tokens: a bigger read is cut at a line boundary, with the offset to continue from. */
const MAX_CHARS = 40_000;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp)$/i;

/** Ephemeral per-batch parallel prefetch cache populated by the agent loop via `Kino.fs.readManyText`. */
const prefetchCache = new Map<string, string>();

/**
 * Reads a batch of paths in parallel via Kino's native Rust/Rayon `Kino.fs.readManyText`
 * (single JS->Rust crossing) so consecutive `read` tool calls hit RAM with zero extra syscalls.
 * Returns a cleanup callback that clears the batch cache.
 */
export function prefetchReads(rawPaths: string[], cwd: string): () => void {
  if (rawPaths.length < 2 || typeof Kino?.fs?.readManyText !== "function") {
    return () => {};
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawPaths) {
    if (IMAGE_EXT_RE.test(raw)) continue;
    const abs = resolve(cwd, raw);
    if (!seen.has(abs)) {
      seen.add(abs);
      unique.push(abs);
    }
  }
  if (unique.length < 2) return () => {};
  try {
    const texts = Kino.fs.readManyText(unique);
    for (let i = 0; i < unique.length; i++) {
      const t = texts[i];
      if (typeof t === "string" && !fileIsBinary(t)) {
        prefetchCache.set(unique[i]!, t);
      }
    }
  } catch {
    // Non-fatal: individual reads fall back cleanly to normal path.
  }
  return () => {
    for (const abs of unique) prefetchCache.delete(abs);
  };
}

function numberArg(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(1, Math.trunc(raw)) : fallback;
}

function fileIsBinary(text: string): boolean {
  return text.slice(0, 8192).includes("\u0000");
}

/** The lines as the model reads them: a CRLF file (Windows) shows no "\r" at their ends. */
function splitLines(text: string): string[] {
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function formatSlice(text: string, offset: number, limit: number, maxChars: number): string {
  const lines = splitLines(text);
  if (offset > lines.length) return `read: offset ${offset} is past end of file (${lines.length} lines)`;
  const last = Math.min(lines.length, offset + limit - 1);
  const width = String(last).length;
  const out: string[] = [];
  let chars = 0;
  let n = offset;
  for (; n <= last; n++) {
    const row = `${String(n).padStart(width)}: ${lines[n - 1]}`;
    if (chars + row.length > maxChars && n > offset) break;
    out.push(row);
    chars += row.length + 1;
  }
  const more = n <= lines.length ? `; continue with offset=${n}` : "";
  if (offset > 1 || more) out.push(`[lines ${offset}-${n - 1} of ${lines.length}${more}]`);
  return out.join("\n");
}

async function readManyRun(rawPaths: string[], args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const cleaned = rawPaths.filter((p): p is string => typeof p === "string" && p.trim() !== "");
  if (cleaned.length === 0) return "ERROR: read: paths must be a non-empty array of strings";
  const absPaths = cleaned.map((p) => resolve(ctx.cwd, p));
  const offset = numberArg(args.offset, 1);
  const limit = numberArg(args.limit, DEFAULT_LIMIT);

  let texts: (string | null)[];
  if (typeof Kino?.fs?.readManyText === "function") {
    texts = Kino.fs.readManyText(absPaths) as (string | null)[];
  } else {
    texts = await Promise.all(
      absPaths.map(async (abs) => {
        const f = Kino.file(abs);
        return (await f.exists()) ? f.text() : null;
      }),
    );
  }

  const perFileBudget = Math.max(2000, Math.floor(MAX_CHARS / cleaned.length));
  const sections: string[] = [];
  let totalChars = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const rel = cleaned[i]!;
    const abs = absPaths[i]!;
    const text = texts[i];
    if (typeof text !== "string") {
      sections.push(`=== ${rel} ===\nERROR: file not found: ${rel}`);
      continue;
    }
    if (fileIsBinary(text)) {
      sections.push(`=== ${rel} ===\nERROR: read refused: ${rel} looks binary`);
      continue;
    }
    const remaining = Math.max(1000, MAX_CHARS - totalChars);
    const body = formatSlice(text, offset, limit, Math.min(perFileBudget, remaining));
    // oxlint-disable-next-line no-await-in-loop -- records each read in the file tracker
    await remember(abs, text);
    const section = `=== ${rel} ===\n${body}`;
    sections.push(section);
    totalChars += section.length + 2;
    if (totalChars >= MAX_CHARS && i + 1 < cleaned.length) {
      sections.push(`[truncated: ${cleaned.length - i - 1} more files omitted due to output budget]`);
      break;
    }
  }
  return sections.join("\n\n");
}

async function readRun(args: Record<string, unknown>, ctx: ToolContext): Promise<string | ToolResult> {
  if (Array.isArray(args.paths) && args.paths.length > 0) {
    return readManyRun(args.paths as string[], args, ctx);
  }
  const path = args.path;
  if (typeof path !== "string") return "ERROR: read: path must be a string";
  const abs = resolve(ctx.cwd, path);
  const prefetched = prefetchCache.get(abs);
  if (prefetched !== undefined) {
    prefetchCache.delete(abs);
    const offset = numberArg(args.offset, 1);
    const limit = numberArg(args.limit, DEFAULT_LIMIT);
    await remember(abs, prefetched);
    return formatSlice(prefetched, offset, limit, MAX_CHARS);
  }
  const file = Kino.file(abs);
  if (!await file.exists()) return `ERROR: file not found: ${path}`;
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (sniffMime(head) !== undefined) {
    if (file.size > MAX_IMAGE_BYTES) {
      return `ERROR: read: ${path} is ${(file.size / 1e6).toFixed(1)} MB (max ${MAX_IMAGE_BYTES / 1e6} MB); resize it first`;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const image = toImage(bytes);
    if (typeof image === "string") return `ERROR: read: ${image}`;
    return { text: `read image ${path} (${image.mime}, ${(bytes.length / 1e6).toFixed(1)} MB); it is attached below for you to look at.`, images: [image] };
  }
  const text = await file.text();
  if (fileIsBinary(text)) return `ERROR: read refused: ${path} looks binary`;
  const offset = numberArg(args.offset, 1);
  const limit = numberArg(args.limit, DEFAULT_LIMIT);
  await remember(abs, text);
  return formatSlice(text, offset, limit, MAX_CHARS);
}

export const readTool: Tool = {
  name: "read",
  description: "Read a text file (or multiple files in parallel via `paths`), returning line-numbered lines (\"  12: text\"). offset = 1-based first line, limit = max lines (default 2000). An image (PNG, JPEG, GIF, WebP) is attached to the result for a vision model. Other binary files are refused.",
  schema: {
    type: "object",
    properties: {
      path: { type: "string" },
      paths: { type: "array", items: { type: "string" }, description: "optional list of text file paths to read in parallel in one native batch" },
      offset: { type: "number", description: "1-based first line (default 1)" },
      limit: { type: "number", description: "max lines (default 2000)" },
    },
    required: ["path"],
  },
  readOnly: true,
  run: readRun,
};
