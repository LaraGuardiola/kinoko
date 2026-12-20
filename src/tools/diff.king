// A small unified diff for display: line based, no dependency, with the usual three lines of
// context around each change. It is never sent to the model; the edit tool attaches it so the TUI
// (and a resumed session) can show a change as a code review instead of the file's new lines.

/** One line of the diff, before it gets its `-`, `+` or ` ` prefix. */
export interface DiffOp {
  kind: " " | "-" | "+";
  text: string;
}

/** Lines of one side of a text, without a final empty line (a trailing "\n" ends the last one). */
function linesOf(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (normalized === "") return [];
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** At most this many cells in the LCS table; past it a huge rewrite is shown as all removed then
 *  all added (the result is right, just less compact). */
const LCS_LIMIT = 4_000_000;

/** The lines of `a` and `b` that differ, as a walk of equal, removed and added lines. */
function middle(a: string[], b: string[]): DiffOp[] {
  if (a.length === 0) return b.map((text) => ({ kind: "+", text }));
  if (b.length === 0) return a.map((text) => ({ kind: "-", text }));
  if (a.length * b.length > LCS_LIMIT) {
    return [...a.map((text): DiffOp => ({ kind: "-", text })), ...b.map((text): DiffOp => ({ kind: "+", text }))];
  }
  // dp[i][j]: how many lines a[i:] and b[j:] still have in common. One row of Int32 per i.
  const width = b.length + 1;
  const dp = new Int32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const at = i * width + j;
      dp[at] = a[i] === b[j] ? (dp[at + width + 1] ?? 0) + 1 : Math.max(dp[at + width] ?? 0, dp[at + 1] ?? 0);
    }
  }
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: " ", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + j + 1] ?? 0)) {
      out.push({ kind: "-", text: a[i] ?? "" });
      i++;
    } else {
      out.push({ kind: "+", text: b[j] ?? "" });
      j++;
    }
  }
  for (; i < a.length; i++) out.push({ kind: "-", text: a[i] ?? "" });
  for (; j < b.length; j++) out.push({ kind: "+", text: b[j] ?? "" });
  return out;
}

/** Every line of both texts, with the common head and tail left as context. */
export function lineDiff(before: string, after: string): DiffOp[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [
    ...a.slice(0, start).map((text): DiffOp => ({ kind: " ", text })),
    ...middle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((text): DiffOp => ({ kind: " ", text })),
  ];
}

/** Where each op sits on the old and the new side (1-based), counted before the op. */
function positions(ops: DiffOp[]): { old: number[]; now: number[] } {
  const old: number[] = [];
  const now: number[] = [];
  let oldAt = 1;
  let nowAt = 1;
  for (const op of ops) {
    old.push(oldAt);
    now.push(nowAt);
    if (op.kind !== "+") oldAt++;
    if (op.kind !== "-") nowAt++;
  }
  return { old, now };
}

/** The starts and ends of the ranges worth showing: every change plus `context` rows around it,
 *  with nearby ranges merged. */
function rangesOf(ops: DiffOp[], context: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const [i, op] of ops.entries()) {
    if (op.kind === " ") continue;
    const from = Math.max(0, i - context);
    const to = Math.min(ops.length, i + context + 1);
    const last = ranges.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  return ranges;
}

/**
 * A unified diff between `before` and `after`, written for a path as git does (`--- path`,
 * `+++ path`, then `@@` hunks with three lines of context). Empty when nothing changed. CRLF is
 * read as LF: a Windows file's diff should read like any other.
 */
export function unifiedDiff(before: string, after: string, path: string, context = 3): string {
  const ops = lineDiff(before, after);
  const ranges = rangesOf(ops, context);
  if (ranges.length === 0) return "";
  const { old, now } = positions(ops);
  const out = [`--- ${path}`, `+++ ${path}`];
  for (const [from, to] of ranges) {
    const body = ops.slice(from, to);
    const oldCount = body.filter((op) => op.kind !== "+").length;
    const nowCount = body.filter((op) => op.kind !== "-").length;
    out.push(`@@ -${old[from] ?? 1},${oldCount} +${now[from] ?? 1},${nowCount} @@`);
    for (const op of body) out.push(`${op.kind}${op.text}`);
  }
  return out.join("\n");
}

/** How many lines a diff adds and removes (the `---` and `+++` headers do not count). */
export function diffStat(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}
