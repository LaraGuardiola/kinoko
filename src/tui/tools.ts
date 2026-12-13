// How a tool call looks: a yellow head naming the tool and what it acts on, then its output, all
// on a soft green (ok) or red (failed) band.

import { ANSI, visibleLength, wrapAnsi } from "./style.ts";
import { codeBlock, SPLIT_DIFF_MIN } from "./code.ts";
import { SYNTAX } from "./highlight.ts";
import { diffStat } from "../tools/diff.ts";
import type { ToolView } from "./view.ts";
import { TODO_TOOL, todosOf } from "./todos.ts";

/** Rows of tool output shown before the block collapses (a click expands it). */
export const COMPACT_ROWS = 3;

/** Rows of an edit's diff shown before it folds; a typical edit fits whole. */
export const EDIT_ROWS = 12;

/** Rows of a written file shown before it folds; a click opens the whole code panel. */
export const WRITE_ROWS = 12;

/** The tool line: name in bold yellow, what it acts on in bold white. `dot` recolours the bullet. */
export function toolHead(tool: Pick<ToolView, "name" | "args">, dot: string = ANSI.toolDot): string {
  const args = tool.args === "" ? "" : ` ${ANSI.white}${tool.args}`;
  return `${dot}●${ANSI.reset} ${ANSI.tool}${tool.name}${ANSI.reset}${args}${ANSI.reset}`;
}

/** One fade in and out of the bullet of a tool in progress, in this many frames. */
const PULSE_MS = 1200;
const PULSE_STEPS = 12;
const DOT_DIM = [70, 58, 22];
const DOT_LIT = [255, 215, 95]; // the bullet's resting yellow (256-colour 221)

/** How lit the bullet is at `now`, 0..1 on a cosine, in PULSE_STEPS steps so frames stay few. */
export function pulseLevel(now: number): number {
  const step = Math.floor((now % PULSE_MS) / (PULSE_MS / PULSE_STEPS));
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * step) / PULSE_STEPS);
}

/** The bullet's colour at a pulse level: from a dim amber to the resting yellow. */
export function pulseDot(level: number): string {
  const [r, g, b] = DOT_DIM.map((dim, i) => Math.round(dim + (DOT_LIT[i]! - dim) * level));
  return `\x1b[38;2;${r};${g};${b}m`;
}

/**
 * What a call acts on, instead of its JSON: the path, the command, the pattern. `fallback` shows
 * the JSON when there is no such field; a call still being written shows nothing instead.
 */
export function toolSummary(name: string, args: unknown, fallback = true): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const str = (key: string): string => (typeof a[key] === "string" ? (a[key] as string) : "");
  let main = "";
  if (name === "read" || name === "write" || name === "edit") main = str("path");
  else if (name === "bash") main = str("command") || str("cmd");
  else if (name === "search") main = [str("pattern"), str("path")].filter((part) => part !== "").join(" in ");
  else if (name === "web_search") main = str("query");
  else if (name === "web_fetch") main = str("url");
  else if (name === TODO_TOOL) main = planSummary(args);
  if (main === "" && !fallback) return "";
  return oneLine(main === "" ? JSON.stringify(a) : main, 100);
}

/** A todo call in one line: how far the plan is, and the step at hand ("1/4 · write the parser"). */
function planSummary(args: unknown): string {
  const todos = todosOf(args);
  if (todos === undefined) return "";
  const done = todos.filter((t) => t.status === "done").length;
  const now = todos.find((t) => t.status === "in_progress") ?? todos.find((t) => t.status !== "done");
  return now === undefined ? `${done}/${todos.length} · all done` : `${done}/${todos.length} · ${now.text}`;
}

/** A tool failed when it says so: an ERROR result, a non-zero exit or a timeout (see bash.ts). */
export function toolFailed(output: string): boolean {
  return output.startsWith("ERROR:") || /\n\[(exit code \d+|timed out after [^\]]*)\]$/.test(output.trimEnd());
}

/**
 * A finished tool block: collapsed to COMPACT_ROWS lines unless `full` is set. The whole block,
 * head included, sits on a soft green band when the tool succeeded and a soft red one when it
 * failed, `width` wide.
 */
export function toolBlock(tool: ToolView, full: boolean, width = 80): string {
  const head = toolHead(tool);
  if (tool.aborted) return `${head} ${ANSI.dim}aborted${ANSI.reset}`;
  if (tool.diff !== undefined) return editBlock(tool, tool.diff, full, width);
  if (tool.code !== undefined) return writeBlock(tool, tool.code, full, width);
  const all = tool.output.replace(/\n+$/, "").split("\n");
  const shown = full ? all : all.slice(0, COMPACT_ROWS);
  // One column of padding each side, plus the renderer's own margin.
  const inner = Math.max(3, width - 4);
  // A band row above and below gives the block some air.
  const rows = [
    "",
    ...wrapAnsi(head, inner),
    ...shown.flatMap((row) => wrapAnsi(printable(row), inner - 2)).map((row) => `  ${row}`),
  ];
  const hidden = all.length - shown.length;
  if (hidden > 0) rows.push(`  ${ANSI.dim}… ${hidden} more lines (click to expand)${ANSI.reset}`);
  rows.push("");
  return band(rows, toolFailed(tool.output) ? ANSI.bgErr : ANSI.bgOk, inner);
}

/**
 * An edit's block: its head and a diff drawn like a fenced one (code.ts), so the change reads as a
 * review. Folded, the first rows are shown and the rest wait for a click.
 */
function editBlock(tool: ToolView, diff: string, full: boolean, width: number): string {
  const all = diff.split("\n");
  const shown = full ? all : all.slice(0, EDIT_ROWS);
  const { added, removed } = diffStat(diff);
  const stat = `${SYNTAX.added}+${added}${ANSI.reset} ${SYNTAX.removed}−${removed}${ANSI.reset}`;
  const head = `${toolHead(tool)} ${stat}`;
  const panel = codeBlock(shown, { lang: "diff", width: Math.max(12, width - 2), split: width >= SPLIT_DIFF_MIN, lineNumbers: true });
  const hidden = all.length - shown.length;
  const hint = hidden > 0 ? [`${ANSI.dim}… ${hidden} more lines (click to expand)${ANSI.reset}`] : [];
  return [...wrapAnsi(head, Math.max(1, width - 2)), ...panel, ...hint].join("\n");
}

/**
 * A written file: its head and the content as a syntax-coloured code panel, line-numbered. Folded,
 * the first rows are shown and the rest wait for a click (the tool block's own key).
 */
function writeBlock(tool: ToolView, code: string, full: boolean, width: number): string {
  const all = code.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const shown = full ? all : all.slice(0, WRITE_ROWS);
  const head = `${toolHead(tool)} ${SYNTAX.added}+${all.length}${ANSI.reset}`;
  const panel = codeBlock(shown, { lang: langOfPath(tool.args), width: Math.max(12, width - 2), lineNumbers: true });
  const hidden = all.length - shown.length;
  const hint = hidden > 0 ? [`${ANSI.dim}… ${hidden} more lines (click to expand)${ANSI.reset}`] : [];
  return [...wrapAnsi(head, Math.max(1, width - 2)), ...panel, ...hint].join("\n");
}

/** A file's language for the highlighter: its extension ("ts", "py", "frag"); "" when it has none. */
export function langOfPath(path: string): string {
  const base = (path.split(/[\\/]/).at(-1) ?? path).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/**
 * An output row as the terminal can draw it on the band: a carriage return keeps what follows it
 * (CRLF pages, progress bars), tabs become spaces, and other control characters and escapes other
 * than colours go. A stray \r sent the cursor home and the band's padding wiped the row.
 */
function printable(row: string): string {
  return (row.split("\r").findLast((part) => part !== "") ?? "")
    .replace(/\t/g, "  ")
    // oxlint-disable-next-line no-control-regex -- control characters are exactly what is cut
    .replace(/\x1b\[[0-9;?]*[@-ln-~]|\x1b(?!\[[0-9;]*m)|[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g, "");
}

/** A run that failed (the provider's error): its message on the same red band as a failed tool. */
export function errorBlock(detail: string, width = 80): string {
  const inner = Math.max(3, width - 4);
  const head = `${ANSI.amanita}●${ANSI.reset} ${ANSI.bold}Stopped${ANSI.reset}`;
  const body = detail.split("\n").flatMap((row) => wrapAnsi(row, inner - 2)).map((row) => `  ${row}`);
  return band(["", ...wrapAnsi(head, inner), ...body, ""], ANSI.bgErr, inner);
}

/** Paints rows on a background `inner` wide; a reset inside a row must not end the band. */
function band(rows: string[], bg: string, inner: number): string {
  return rows
    .map((row) => {
      const pad = " ".repeat(Math.max(0, inner - visibleLength(row)));
      return `${bg} ${row.replaceAll(ANSI.reset, `${ANSI.reset}${bg}`)}${pad} ${ANSI.reset}`;
    })
    .join("\n");
}

/** Tool arguments on one line, trimmed: the region is narrow. */
export function oneLine(text: string, max = 60): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}
