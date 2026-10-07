// How the live region looks: pure functions, no state. The App decides what is true, this decides
// how the rows look.

import { renderMarkdown } from "./markdown.ts";
import type { Message } from "../types.ts";

export const STREAM_ROWS = 12; // how much streaming text stays in the live region
export const THINK_ROWS = 4; // how much streaming thinking stays in the live region
export const COMPACT_ROWS = 3;
export const ABORTED = "Aborted by user"; // what the Agent puts back for a cut-short tool

export interface ToolView {
  name: string;
  args: string;
  output: string;
  aborted: boolean;
}

export interface QueuedView {
  kind: "steer" | "followUp";
  text: string;
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
}

export interface RegionInput {
  stream: string;
  think: string;
  showThinking: boolean;
  tool: ToolView | undefined;
  marker: string;
  queued: QueuedView[];
  editorLines: string[];
  editorEmpty: boolean;
  editorRow: number;
  editorCol: number;
  status: string;
}

export interface Region {
  lines: string[];
  row: number;
  col: number;
}

/** The live region: streaming text, the running tool, marker, queued messages, editor, status. */
export function liveRegion(input: RegionInput): Region {
  const rows: string[] = [];
  if (input.showThinking && input.think.trim() !== "") {
    // Thinking is dim and indented: visible, but never mistaken for the answer.
    for (const line of tail(input.think.trim(), THINK_ROWS).split("\n")) {
      rows.push(`${ANSI.dim}  · ${line}${ANSI.reset}`);
    }
  }
  if (input.stream !== "") {
    rows.push(...renderStream(input.stream));
  }
  if (input.tool !== undefined) {
    rows.push(`${ANSI.dim}● ${input.tool.name} ${input.tool.args} …${ANSI.reset}`);
  }
  if (input.marker !== "") rows.push(`${ANSI.inverse}${input.marker}${ANSI.reset}`);
  for (const item of input.queued) {
    const tag = item.kind === "steer" ? "[steer]" : "[follow-up]";
    rows.push(`${ANSI.dim}${tag}${ANSI.reset} ${item.text}`);
  }
  const editorStart = rows.length;
  for (const line of input.editorLines) rows.push(line === "" ? "> " : `> ${line}`);
  if (input.editorEmpty) {
    rows.push(`${ANSI.dim}type a prompt, enter to send, enter while running to steer${ANSI.reset}`);
  }
  rows.push(input.status); // always the bottom row
  return { lines: rows, row: editorStart + input.editorRow, col: input.editorCol + 2 };
}

/** Markdown for the streaming tail; keeps only the last rows so the region stays small. */
export function renderStream(text: string): string[] {
  return renderMarkdown(tail(text, STREAM_ROWS)).split("\n");
}

/** The last `rows` lines of some text. */
function tail(text: string, rows: number): string {
  const lines = text.split("\n");
  return lines.length <= rows ? text : lines.slice(-rows).join("\n");
}

/** The part of a long message that has to move up into the scrollback instead of the region. */
export function overflow(text: string): string {
  const lines = text.split("\n");
  return lines.length <= STREAM_ROWS ? "" : lines.slice(0, lines.length - STREAM_ROWS).join("\n");
}

/** A finished tool block: collapsed to COMPACT_ROWS lines unless `full` is set. */
export function toolBlock(tool: ToolView, full: boolean): string {
  const head = `${ANSI.dim}● ${tool.name}${tool.args === "" ? "" : ` ${tool.args}`}${ANSI.reset}`;
  if (tool.aborted) return `${head} ${ANSI.dim}aborted${ANSI.reset}`;
  const all = tool.output.split("\n");
  const shown = full ? all : all.slice(0, COMPACT_ROWS);
  const body = shown.map((row) => `  ${ANSI.dim}${row}${ANSI.reset}`).join("\n");
  const hidden = all.length - shown.length;
  const hint = hidden > 0 ? `\n  ${ANSI.dim}… ${hidden} more lines (ctrl+t)${ANSI.reset}` : "";
  return `${head}\n${body}${hint}`;
}

export function statusLine(parts: {
  running: boolean;
  model: string;
  tokens: Tokens;
  contextWindow: number;
  cost: number;
}): string {
  const used = parts.tokens.input + parts.tokens.output;
  const cache = parts.tokens.input > 0 ? Math.round((parts.tokens.cacheRead / parts.tokens.input) * 100) : 0;
  return [
    parts.running ? `${ANSI.inverse} RUNNING ${ANSI.reset}` : " IDLE ",
    parts.model,
    `${used.toLocaleString("en-US")}/${parts.contextWindow.toLocaleString("en-US")} tok`,
    `cache ${cache}%`,
    parts.cost > 0 ? `$${parts.cost.toFixed(4)}` : "",
  ]
    .filter((part) => part !== "")
    .join(`${ANSI.dim} | ${ANSI.reset}`);
}

/**
 * One finished message, as it is printed above the region: the user's own words echoed back, the
 * model's thinking (dimmed, optional) and its answer.
 */
export function transcriptMessage(message: Message, opts: { showThinking: boolean }): string {
  if (message.role === "user") {
    return `${ANSI.inverse} ${message.content} ${ANSI.reset}`;
  }
  if (message.role !== "assistant") return "";
  const blocks: string[] = [];
  if (opts.showThinking && (message.thinking ?? "") !== "") {
    blocks.push(thinkingRows(message.thinking!, Number.MAX_SAFE_INTEGER).join("\n"));
  }
  if (message.content.trim() !== "") blocks.push(renderMarkdown(message.content));
  return blocks.join("\n");
}

/** Thinking, dim and indented: visible, but never mistaken for the answer. */
export function thinkingRows(think: string, rows: number): string[] {
  const lines = tail(think.trim(), rows).split("\n");
  return lines.map((line) => `${ANSI.dim}  · ${line}${ANSI.reset}`);
}

/** Tool arguments on one line, trimmed: the region is narrow. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57)}...` : line;
}

/** Hard wraps a logical editor line to the terminal width. */
export function wrapTo(width: number): (line: string) => string[] {
  return (line: string) => (line.length <= width ? [line] : (line.match(new RegExp(`.{1,${width}}`, "g")) ?? [line]));
}

const ESC = "\x1b[";
const ANSI = {
  bold: `${ESC}1m`,
  dim: `${ESC}2m`,
  reset: `${ESC}0m`,
  inverse: `${ESC}7m`,
};

export const HELP = [
  "kinoko keys",
  "",
  "  Enter          send as prompt (idle) / steer (running)",
  "  Alt+Enter      follow-up (running) / send as prompt (idle)",
  "  Esc            abort the run (nothing when idle)",
  "  Ctrl-C         abort / clear the editor / quit on a second press",
  "  Ctrl-D         quit when the editor is empty",
  "  Ctrl-T         expand or collapse tool output",
  "  Alt+Up         pull the last queued message back into the editor",
  "  Ctrl-P / N     previous / next history entry",
  "  Ctrl-O         newline inside the editor",
  "",
  "  /help  /model  /compact  /fork  /quit",
].join("\n");