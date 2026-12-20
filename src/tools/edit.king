import { resolve } from "node:path";
import { isCrlf, withEndings } from "./eol";
import { checkRead, remember } from "./tracker";
import { unifiedDiff } from "./diff";
import type { Tool, ToolContext, ToolResult } from "../types";

interface Range {
  index: number;
  start: number;
  end: number;
  repl: string;
}

/** Models do not agree on the names: Qwen says old_text/new_text, others old_string/new_string. */
const OLD_KEYS = ["old", "old_text", "old_string", "oldText"] as const;
const NEW_KEYS = ["new", "new_text", "new_string", "newText"] as const;

interface Norm {
  s: string;
  map: number[];
}

const SMART: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201C": '"',
  "\u201D": '"',
};

function isWs(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r";
}

function normChar(ch: string): string {
  const mapped = SMART[ch] ?? ch;
  return mapped.normalize("NFKC");
}

/** Normalize for matching: smart quotes, per-char NFKC, trailing line whitespace dropped.
 * map[i] = index in the ORIGINAL string of the char that produced normalized char i. */
function normalize(text: string): Norm {
  const chars: string[] = [];
  const map: number[] = [];
  let lineEnd = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === "\n") {
      chars.length = lineEnd;
      map.length = lineEnd;
      chars.push("\n");
      map.push(i);
      lineEnd = chars.length;
      continue;
    }
    const mapped = normChar(ch);
    for (const nc of mapped) {
      chars.push(nc);
      map.push(i);
      if (!isWs(nc)) lineEnd = chars.length;
    }
  }
  chars.length = lineEnd;
  map.length = lineEnd;
  return { s: chars.join(""), map };
}

function findAll(hay: string, needle: string): number[] {
  const out: number[] = [];
  let idx = hay.indexOf(needle);
  while (idx !== -1) {
    out.push(idx);
    idx = hay.indexOf(needle, idx + 1);
  }
  return out;
}

/** 1-based line of a char index. */
function lineOf(text: string, idx: number): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < idx; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

/** How many of `line`'s character pairs also appear in `target`. */
function overlap(target: Set<string>, line: string): number {
  let count = 0;
  for (let i = 0; i + 1 < line.length; i++) if (target.has(line.slice(i, i + 2))) count++;
  return count;
}

/** The first string under any of `keys`, canonical name first. */
function valueOf(edit: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = edit[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** One line, cut before it fills the hint. */
function preview(line: string): string {
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

/** The first line where the model's `old` differs from the real window, with both bytes visible. */
function firstDifference(old: string, window: string[], from: number): string {
  const want = old.split("\n").map((l) => l.replace(/\r$/, "")).slice(0, 20);
  for (const [i, yours] of want.entries()) {
    const real = window[i];
    if (real === undefined) return `First difference at old line ${i + 1}: the file's window ends at line ${from + i}.`;
    if (yours === real) continue;
    return `First difference at old line ${i + 1} (file line ${from + i + 1}):\n  yours: ${JSON.stringify(preview(yours))}\n  file:  ${JSON.stringify(preview(real))}`;
  }
  return "";
}

/**
 * The file text most like `old`, as a window of its size, so the model can copy the real lines
 * instead of guessing again. Each line of `old` votes for where the window starts. The first
 * differing line is named explicitly: "not found" is usually one wrong character, not the whole block.
 */
function closest(content: string, old: string): string {
  const lines = content.split("\n").map((l) => l.replace(/\r$/, ""));
  const want = old.split("\n").map((l) => l.replace(/\r$/, "")).slice(0, 20);
  let best = { score: 0, at: 0 };
  for (const [i, w] of want.entries()) {
    const t = w.trim();
    const target = new Set<string>();
    for (let k = 0; k + 1 < t.length; k++) target.add(t.slice(k, k + 2));
    if (target.size < 3) continue; // "}" or a blank line anchors nothing
    for (const [n, line] of lines.entries()) {
      const score = overlap(target, line);
      if (score > best.score) best = { score, at: n - i };
    }
  }
  if (best.score === 0) return "Nothing similar in the file: read it again.";
  const from = Math.max(0, best.at);
  const to = Math.min(lines.length, from + want.length);
  const window = lines.slice(from, to);
  const rows = window.map((l, k) => `${from + k + 1}: ${l}`);
  const diff = firstDifference(old, window, from);
  return `Closest text (lines ${from + 1}-${to}):\n${rows.join("\n")}${diff ? `\n${diff}` : ""}`;
}

/** Lines of context around an edit in its result, and the most shown per edit. */
const CONTEXT = 2;
const MAX_SHOWN = 30;

function fileIsBinary(text: string): boolean {
  return text.slice(0, 8192).includes("\u0000");
}

async function editRun(args: Record<string, unknown>, ctx: ToolContext): Promise<string | ToolResult> {
  const path = args.path;
  if (typeof path !== "string") return "ERROR: edit: missing path (string)";
  const abs = resolve(ctx.cwd, path);
  const file = Kino.file(abs);
  if (!await file.exists()) return `ERROR: edit: file not found: ${path}`;
  const content = await file.text();
  if (fileIsBinary(content)) return `ERROR: edit refused: ${path} looks binary`;
  const err = await checkRead(abs, content);
  if (err) return err;

  const rawEdits = args.edits;
  if (!Array.isArray(rawEdits)) return "ERROR: edit: edits must be an array of { old, new }";
  let norm: Norm | undefined; // built only when an old string does not match byte for byte
  const ranges: Range[] = [];
  for (const [index, raw] of rawEdits.entries()) {
    const where = `edit #${index + 1}/${rawEdits.length}`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return `ERROR: edit: ${where} must be an object; no changes applied`;
    const edit = raw as Record<string, unknown>;
    const old = valueOf(edit, OLD_KEYS);
    const repl = valueOf(edit, NEW_KEYS);
    if (typeof old !== "string" || typeof repl !== "string") {
      const missing = [typeof old !== "string" ? '"old"' : "", typeof repl !== "string" ? '"new"' : ""].filter(Boolean).join(" and ");
      const keys = Object.keys(edit).join(", ") || "none";
      return `ERROR: edit: ${where} in ${path} is missing ${missing} (got keys: ${keys}). Each edit needs string "old" and "new"; no changes applied.`;
    }
    if (!old) return `ERROR: edit: ${where} in ${path} has empty "old"; no changes applied.`;
    // A CRLF file (Windows) takes the model's "\n" as "\r\n", in what it looks for and what it writes.
    const crlf = isCrlf(content);
    const want = withEndings(old, crlf);
    const put = withEndings(repl, crlf);
    let hits = findAll(content, want);
    let rangeAt = (h: number): Range => ({ index, start: h, end: h + want.length, repl: put });
    if (hits.length === 0) {
      // Fallback: forgive smart quotes, NFKC variants and trailing whitespace.
      const n = (norm ??= normalize(content));
      const nold = normalize(old).s;
      hits = nold ? findAll(n.s, nold) : [];
      rangeAt = (h) => ({ index, start: n.map[h] ?? 0, end: (n.map[h + nold.length - 1] ?? content.length) + 1, repl: put });
    }
    if (hits.length === 0) return `ERROR: edit: ${where} in ${path}: old text not found; no changes applied. ${closest(content, old)}`;
    if (hits.length > 1) {
      const at = hits.slice(0, 3).map((h) => lineOf(content, rangeAt(h).start));
      return `ERROR: edit: ${where} in ${path}: ambiguous — old text matches ${hits.length} times (lines ${at.join(", ")}…); add more context; no changes applied`;
    }
    ranges.push(rangeAt(hits[0]!));
  }

  ranges.sort((a, b) => a.start - b.start);
  for (let k = 1; k < ranges.length; k++) {
    const before = ranges[k - 1]!;
    const after = ranges[k]!;
    if (after.start < before.end) {
      return `ERROR: edit: edit #${before.index + 1}/${rawEdits.length} and edit #${after.index + 1}/${rawEdits.length} overlap at line ${lineOf(content, after.start)} in ${path}; merge them into one edit; no changes applied`;
    }
  }

  let out = content;
  for (let k = ranges.length - 1; k >= 0; k--) {
    const r = ranges[k];
    if (r === undefined) continue;
    out = out.slice(0, r.start) + r.repl + out.slice(r.end);
  }
  await Kino.write(abs, out);
  await remember(abs, out);
  return {
    text: `edited ${path}: ${ranges.length} edit(s) applied. The file now reads:\n${changed(out, ranges)}`,
    diff: unifiedDiff(content, out, path),
  };
}

/** Lines around each edit as they are now on disk: the result, not the model's memory of it. */
function changed(out: string, ranges: Range[]): string {
  const lines = out.split("\n").map((l) => l.replace(/\r$/, "")); // a CRLF file reads like any other
  const rows: string[] = [];
  let shift = 0;
  let shown = 0; // last line already printed (1-based)
  for (const r of ranges) {
    const start = r.start + shift;
    shift += r.repl.length - (r.end - r.start);
    const from = Math.max(shown + 1, lineOf(out, start) - CONTEXT);
    const to = Math.min(lines.length, lineOf(out, start + r.repl.length) + CONTEXT, from + MAX_SHOWN - 1);
    if (from > shown + 1 && shown > 0) rows.push("…");
    for (let n = from; n <= to; n++) rows.push(`${n}: ${lines[n - 1]}`);
    shown = Math.max(shown, to);
  }
  return rows.join("\n");
}

export const editTool: Tool = {
  name: "edit",
  description: "Apply exact substring edits [{old,new}] to a file. Each old must match exactly once (not-found and ambiguous errors are reported with hints); overlapping edits are rejected; all edits apply or none. Several changes to one file: one call with several edits. The file must have been read and be unchanged since.",
  schema: {
    type: "object",
    properties: {
      path: { type: "string" },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            old: { type: "string" },
            new: { type: "string" },
          },
          required: ["old", "new"],
        },
      },
    },
    required: ["path", "edits"],
  },
  run: editRun,
};
