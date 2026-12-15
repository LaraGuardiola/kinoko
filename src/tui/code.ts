// A fenced code block drawn like an editor pane: a panel with its own background, the language's
// full name in the top-right corner and syntax colours. Long lines soft-wrap at token boundaries
// with a hanging indent, so the background never breaks. No line numbers: a terminal cannot make
// them unselectable, and a mouse copy should come out as the code (plus the two-column margin).

import { ADDED_BG, diffLines, isDiff, REMOVED_BG } from "./diff.ts";
import type { DiffLine } from "./diff.ts";
import { highlightLine } from "./highlight.ts";
import type { HighlightState } from "./highlight.ts";
import { cells, stripAnsi, visibleLength, wrapAnsi } from "./style.ts";
import { isTree, treeRows } from "./tree.ts";

const ESC = "\x1b[";
const RESET = `${ESC}0m`;
const PANEL = `${ESC}48;2;36;38;52m`;
const LABEL = `${ESC}3m${ESC}38;2;150;156;182m`;
/** The copy mark after the language: a click on it copies the block (the phone app's: a tap). Double width. */
export const COPY = "📋";

/**
 * The blocks drawn lately, for a click on a mark: each one's code and the text of its first rows
 * under the label. The rows under a clicked mark are matched against them: nothing hidden is
 * written to the terminal, so the rows the phone gets and every width stay as they are.
 */
interface KeptCode {
  rows: string[];
  foldable: boolean;
}
const copies = new Map<string, KeptCode>();
const KEPT_ROWS = 8;
/** Fenced code blocks fold to this many rows; a click on the panel opens or closes one. */
export const CODE_FOLD_ROWS = 8;
const foldedCode = new Set<string>();

/** A new boot: no block remembered as folded. */
export function resetCodeFolds(): void {
  foldedCode.clear();
}

/** The code panel under a click: fold it, or open it again. Keyed by the code itself. */
export function toggleCodeFold(code: string): void {
  if (!foldedCode.delete(code)) foldedCode.add(code);
}

/** Whether a drawn row belongs to a code panel (its background is the panel's). */
export function isCodeRow(line: string): boolean {
  return line.includes(PANEL);
}

/** `under`: where the rows under the label start (a panel has a padding row above its label). */
function keep(code: string, rows: string[], under = 2, foldable = false): void {
  copies.delete(code);
  copies.set(code, { rows: rows.slice(under, under + KEPT_ROWS).map((r) => stripAnsi(r).trim()), foldable });
  if (copies.size > 200) copies.delete(copies.keys().next().value ?? "");
}

/** The code of the block whose first rows are `below` (the rows under a clicked mark), if one was drawn. */
export function copyFor(below: string[]): string | undefined {
  const shown = below.map((r) => stripAnsi(r).trim());
  let best: { code: string; rows: number } | undefined;
  for (const [code, kept] of copies) {
    const rows = kept.rows;
    const n = rows.findIndex((r, i) => r !== shown[i]);
    const matched = n === -1 ? rows.length : n;
    // The whole block's first rows, or as many as the screen shows; the latest drawn wins a tie.
    if ((n === -1 || matched === shown.length) && matched > 0 && matched >= (best?.rows ?? 0)) best = { code, rows: matched };
  }
  return best?.code;
}

/** The foldable code block whose rows `below` start (a clicked panel's rows under its label). */
export function foldKeyFor(below: string[]): string | undefined {
  const shown = below.map((r) => stripAnsi(r).trim());
  let best: { code: string; matched: number } | undefined;
  for (const [code, kept] of copies) {
    if (!kept.foldable) continue;
    let matched = 0;
    while (matched < kept.rows.length && matched < shown.length && kept.rows[matched] === shown[matched]) matched++;
    if (matched > 0 && matched > (best?.matched ?? 0)) best = { code, matched };
  }
  return best?.code;
}
const MARK = `${ESC}38;2;150;156;182m`;

export interface CodeOptions {
  lang: string;
  /** Columns the panel spans (the transcript width). */
  width: number;
  color?: boolean;
  /** Draw a diff as two panes (old | new) when the panel is wide enough. */
  split?: boolean;
  /** Put each side's line number in a gutter (the edit view does; markdown diffs do not). */
  lineNumbers?: boolean;
  /** The code's key: a fenced block folds to CODE_FOLD_ROWS after a click, this one open or closed. */
  fold?: string;
}

/** Columns at which a diff reads better side by side than as one column. */
export const SPLIT_DIFF_MIN = 100;

/** The panel's rows for a code block's lines (fences excluded). A diff gets its review colours
 *  (diff.ts), a directory tree its guides (tree.ts). */
export function codeBlock(lines: string[], opts: CodeOptions): string[] {
  const color = opts.color ?? true;
  const folded = opts.fold !== undefined && foldedCode.has(opts.fold) && lines.length > CODE_FOLD_ROWS;
  const body = folded ? lines.slice(0, CODE_FOLD_ROWS) : lines;
  const tree = isTree(body) && /^(|text|txt|plain|plaintext|tree|sh|bash|shell|console)$/i.test(opts.lang);
  if (!color) return tree ? treeRows(body, Math.max(4, opts.width - 2), false).map((line) => `  ${line}`) : body.map((line) => `  ${line}`);
  const width = Math.max(12, opts.width);
  // A column of padding each side, and one more before the code: a two-column margin.
  const inner = width - 2;
  const codeWidth = Math.max(4, inner - 1);
  const diff = isDiff(opts.lang, body);
  const rows: string[] = [row("", inner), row(label(diff ? "diff" : tree ? "tree" : opts.lang, inner), inner)];
  if (tree) {
    for (const line of treeRows(body, codeWidth)) rows.push(row(` ${line}`, inner));
  } else if (diff) {
    const rendered = diffLines(body);
    const nums = opts.lineNumbers === true ? diffNumbers(body) : undefined;
    const numWidth = nums === undefined ? 0 : numberWidth(nums);
    if (opts.split === true) {
      rows.push(...splitDiffRows(rendered, nums, numWidth, inner));
    } else {
      const gutter = numWidth === 0 ? 0 : numWidth + 1;
      for (const [i, line] of rendered.entries()) {
        if (nums !== undefined && metaLine(stripAnsi(line.text))) {
          for (const piece of wrapCode(line.text, codeWidth, 2)) rows.push(row(` ${piece}`, inner, line.bg));
          continue;
        }
        const info = nums?.[i];
        const number = info?.now ?? info?.old;
        for (const [n, piece] of wrapCode(line.text, Math.max(4, codeWidth - gutter), 2).entries()) {
          rows.push(row(` ${n === 0 ? numberCell(number, numWidth) : " ".repeat(gutter)}${piece}`, inner, line.bg));
        }
      }
    }
  } else {
    let state: HighlightState = {};
    for (const line of body) {
      const lit = highlightLine(line, opts.lang, state);
      state = lit.state;
      // A continuation row hangs two columns deeper than the line's own indentation, like an editor's
      // soft wrap, so it reads as the same line and not as the next one.
      const indent = /^ */.exec(line)?.[0].length ?? 0;
      const pieces = wrapCode(lit.text, codeWidth, Math.min(indent + 2, Math.floor(codeWidth / 2)));
      for (const piece of pieces) rows.push(row(` ${piece}`, inner));
    }
  }
  if (folded) rows.push(row(`${LABEL}… ${lines.length - CODE_FOLD_ROWS} more lines (click to expand)${RESET}`, inner));
  rows.push(row("", inner));
  keep(lines.join("\n"), rows, 2, opts.fold !== undefined && lines.length > CODE_FOLD_ROWS);
  return rows;
}

/** A git or diff header line: it spans both panes rather than belonging to one side. */
function metaLine(text: string): boolean {
  return /^(--- |\+\+\+ |@@|diff --git|index |new file|deleted file|similarity|rename |old mode|new mode|\\ )/.test(text);
}

/** Where each line of a hunk sits in the old and the new file. */
interface Numbers {
  old?: number;
  now?: number;
}

/** The old/new line counts a unified diff's `@@` headers announce. */
function diffNumbers(lines: string[]): Numbers[] {
  let old = 0;
  let now = 0;
  let inHunk = false;
  return lines.map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      old = Number(hunk[1]);
      now = Number(hunk[2]);
      inHunk = true;
      return {};
    }
    if (!inHunk || metaLine(line)) return {};
    if (line.startsWith("-")) return { old: old++ };
    if (line.startsWith("+")) return { now: now++ };
    if (line.startsWith(" ")) return { old: old++, now: now++ };
    return {};
  });
}

/** How many columns the widest line number needs. */
function numberWidth(numbers: Numbers[]): number {
  let max = 0;
  for (const n of numbers) max = Math.max(max, n.old ?? 0, n.now ?? 0);
  return Math.max(1, String(max).length);
}

/** A line number in its gutter, or blanks on a continuation or an absent side. */
function numberCell(value: number | undefined, width: number): string {
  if (width === 0) return "";
  return `${value === undefined ? "" : String(value)}`.padStart(width) + " ";
}

/** One pane of a split row, `width` wide, its text on `bg` and its padding too. */
function pane(text: string, width: number, bg: string): string {
  // A reset inside the text must not end the pane's background.
  const body = text.replaceAll(RESET, `${RESET}${bg}`);
  return `${bg}${body}${" ".repeat(Math.max(0, width - visibleLength(text)))}`;
}

/** One terminal row of the two panes, one beside the other. */
function splitRow(left: string, leftBg: string, right: string, rightBg: string, leftW: number, rightW: number): string {
  const l = pane(` ${left}`, leftW, leftBg);
  const r = pane(` ${right}`, rightW, rightBg);
  return `${PANEL} ${l}${r}${PANEL} ${RESET}`;
}

/** One side's wrapped pieces, each after its gutter (the number only on the first). */
function panePieces(text: string, value: number | undefined, width: number, numWidth: number): string[] {
  const gutter = numWidth === 0 ? 0 : numWidth + 1;
  const pieces = text === "" ? [""] : wrapCode(text, Math.max(4, width - 2 - gutter), 2);
  return pieces.map((piece, n) => `${numberCell(n === 0 ? value : undefined, numWidth)}${piece}`);
}

/** Pairs the k-th removed line with the k-th added one, every context line on both sides, and the
 *  headers across the full pane. */
function splitDiffRows(lines: DiffLine[], numbers: Numbers[] | undefined, numWidth: number, inner: number): string[] {
  const leftW = Math.floor(inner / 2);
  const rightW = inner - leftW;
  const out: string[] = [];
  const full = (text: string, bg?: string): void => {
    for (const piece of wrapCode(text, Math.max(4, inner - 2), 2)) out.push(row(` ${piece}`, inner, bg));
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (line === undefined) break;
    if (line.bg === undefined) {
      if (metaLine(stripAnsi(line.text))) {
        full(line.text);
      } else {
        const info = numbers?.[i];
        const left = panePieces(line.text, info?.old, leftW, numWidth);
        const right = panePieces(line.text, info?.now, rightW, numWidth);
        for (let n = 0; n < Math.max(left.length, right.length); n++) {
          out.push(splitRow(left[n] ?? "", PANEL, right[n] ?? "", PANEL, leftW, rightW));
        }
      }
      i++;
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end]?.bg !== undefined) end++;
    const removed: Array<{ text: string; value?: number }> = [];
    const added: Array<{ text: string; value?: number }> = [];
    for (let j = i; j < end; j++) {
      const changed = lines[j];
      if (changed === undefined) continue;
      if (changed.bg === REMOVED_BG) removed.push({ text: changed.text, value: numbers?.[j]?.old });
      else added.push({ text: changed.text, value: numbers?.[j]?.now });
    }
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const old = removed[k];
      const now = added[k];
      const left = panePieces(old?.text ?? "", old?.value, leftW, numWidth);
      const right = panePieces(now?.text ?? "", now?.value, rightW, numWidth);
      for (let n = 0; n < Math.max(left.length, right.length); n++) {
        out.push(splitRow(left[n] ?? "", old === undefined ? PANEL : REMOVED_BG, right[n] ?? "", now === undefined ? PANEL : ADDED_BG, leftW, rightW));
      }
    }
    i = end;
  }
  return out;
}

/** Rows an extension drew for the fence (a diagram), in the same panel, uncoloured by us. */
export function drawnBlock(drawn: string[], opts: { lang: string; width: number; code: string }): string[] {
  const inner = Math.max(12, opts.width) - 2;
  const rows = [row("", inner), row(label(opts.lang, inner), inner), ...drawn.map((line) => row(` ${line}`, inner)), row("", inner)];
  keep(opts.code, rows);
  return rows;
}

const FORMULA = `${ESC}38;2;238;222;186m`; // cream, like kinoko's own text accents

/** A display formula as LaTeX sets it: centred on the text in cream, no panel; the Math label and
 *  its 📋 above it on the right, so a click (or /copy) copies the TeX. */
export function formulaBlock(drawn: string[], opts: { width: number; code: string }): string[] {
  const w = Math.max(...drawn.map(visibleLength));
  const left = " ".repeat(Math.max(2, Math.floor((opts.width - w) / 2)));
  // The mark in the same column as a panel's: the label row is one column short of the width.
  const rows = [label("math", opts.width - 1), ...drawn.map((r) => (r.trim() === "" ? "" : `${left}${FORMULA}${r.trimEnd()}${RESET}`))];
  keep(opts.code, rows, 1);
  return rows;
}

/** The language's name in the top-right corner, then 📋: /copy copies the block. A padding row above
 *  it keeps it off the pane's top edge. */
function label(lang: string, inner: number): string {
  const name = languageName(lang);
  const named = name === "" ? " " : `${LABEL}${name}${RESET} `;
  const used = visibleLength(name) + 1 + visibleLength(COPY);
  return `${" ".repeat(Math.max(0, inner - used))}${named}${MARK}${COPY}${RESET}`;
}

/**
 * Soft-wraps a highlighted line at the places an editor would: after a space, a comma, a semicolon
 * or an opening bracket, and before a dot. Only a run with no such place is cut by column.
 */
export function wrapCode(line: string, max: number, hang: number): string[] {
  if (visibleLength(line) <= max) return [line];
  // Segments end at break opportunities; each keeps its own escapes.
  const segments: Array<{ text: string; width: number }> = [];
  let text = "";
  let width = 0;
  const flush = (): void => {
    if (text !== "") segments.push({ text, width });
    text = "";
    width = 0;
  };
  for (const cell of cells(line)) {
    if (!cell.seq && cell.text === "." && width > 0) flush();
    text += cell.text;
    width += cell.width;
    if (!cell.seq && /[\s,;([{]/.test(cell.text)) flush();
  }
  flush();

  const rows: string[] = [];
  const pad = " ".repeat(hang);
  let cur = "";
  let used = 0;
  let active = "";
  for (const segment of segments) {
    let { text: piece, width: w } = segment;
    if (used + w > max && used > (rows.length === 0 ? 0 : hang)) {
      rows.push(cur);
      cur = `${pad}${active}`;
      used = hang;
      // A continuation never starts with the spaces the break left behind.
      piece = piece.replace(LEADING_SPACES, "$1");
      w = visibleLength(piece);
    }
    if (used + w > max) {
      // Every cut part must fit a continuation row, which starts `hang` columns in.
      const parts = wrapAnsi(`${active}${piece}`, Math.max(1, max - hang));
      for (const part of parts.slice(0, -1)) {
        rows.push(`${cur}${part}`);
        cur = pad;
        used = hang;
      }
      piece = parts.at(-1) ?? "";
      w = visibleLength(piece);
    }
    cur += piece;
    used += w;
    for (const seq of piece.match(SGR) ?? []) active = seq === RESET ? "" : `${active}${seq}`;
  }
  rows.push(cur);
  return rows;
}

const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const LEADING_SPACES = new RegExp(`^((?:${String.fromCharCode(27)}\\[[0-9;]*m)*) +`);

const NAMES: Record<string, string> = {
  ts: "TypeScript", typescript: "TypeScript", tsx: "TypeScript JSX", js: "JavaScript", javascript: "JavaScript",
  jsx: "JavaScript JSX", mjs: "JavaScript", cjs: "JavaScript", json: "JSON", jsonc: "JSON with Comments",
  py: "Python", python: "Python", sh: "Shell", shell: "Shell", bash: "Bash", zsh: "Zsh", fish: "Fish",
  console: "Console", rs: "Rust", rust: "Rust", go: "Go", java: "Java", kt: "Kotlin", kotlin: "Kotlin",
  swift: "Swift", c: "C", h: "C", cpp: "C++", "c++": "C++", cs: "C#", csharp: "C#", php: "PHP",
  rb: "Ruby", ruby: "Ruby", scala: "Scala", dart: "Dart", zig: "Zig", sql: "SQL", html: "HTML",
  xml: "XML", css: "CSS", scss: "SCSS", md: "Markdown", markdown: "Markdown", yml: "YAML", yaml: "YAML",
  glsl: "GLSL", frag: "GLSL", vert: "GLSL", hlsl: "HLSL", wgsl: "WGSL",
  toml: "TOML", ini: "INI", conf: "Config", dockerfile: "Dockerfile", diff: "Diff", patch: "Diff",
  text: "Text", txt: "Text", tree: "Tree", mermaid: "Mermaid", vue: "Vue", svelte: "Svelte", astro: "Astro", htm: "HTML", svg: "SVG",
};

/** The language's full name for the label: "ts" reads "TypeScript". */
export function languageName(lang: string): string {
  if (lang === "") return "";
  return NAMES[lang.toLowerCase()] ?? `${lang[0]?.toUpperCase() ?? ""}${lang.slice(1)}`;
}

/** One panel row: the background, a padding column each side, the content padded to `inner`. */
function row(content: string, inner: number, bg = PANEL): string {
  // A reset inside the content (from wrapping) must not end the background mid-row.
  const body = content.replaceAll(RESET, `${RESET}${bg}`);
  const pad = " ".repeat(Math.max(0, inner - visibleLength(content)));
  return `${bg} ${body}${pad} ${RESET}`;
}
