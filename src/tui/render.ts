// The live region: the editor, the status line and whatever is streaming right now, kept pinned to
// the bottom of the terminal.
//
// No alternate screen, so the native scrollback keeps the conversation. We only ever repaint the
// region: erase it, print finished content above it, and pad with blank rows so its last line always
// sits on the last terminal row. The cursor ends on the editor row, which is where typing happens.

const ESC = "\x1b[";
const CLEAR_LINE = `${ESC}2K\r`;
const CLEAR_EOL = `${ESC}K`;
const CLEAR_BELOW = `${ESC}J`;
const HIDE_CURSOR = `${ESC}?25l`;
const SHOW_CURSOR = `${ESC}?25h`;

export interface RenderState {
  /** Rows of the live region, top to bottom, already styled. */
  lines: string[];
  /** Cursor position inside those rows, zero-based. */
  row: number;
  col: number;
}

export interface RendererOptions {
  write: (text: string) => void;
  /** Minimum gap between repaints, in ms. ~30fps. */
  minIntervalMs?: number;
  now?: () => number;
  /** Terminal height, so the region can be anchored to the bottom. */
  rows?: () => number;
}

const DEFAULT_INTERVAL = 33;
const DEFAULT_ROWS = 24;
/** A pty can report zero rows; never let the anchoring maths run on that. */
const MIN_ROWS = 3;

export class Renderer {
  #write: (text: string) => void;
  #minInterval: number;
  #now: () => number;
  #rows: () => number;
  #state: RenderState = { lines: [], row: 0, col: 0 };
  #top = 1; // absolute 1-based row of the region's first line
  #cursorRow = 1; // absolute 1-based row of the terminal cursor
  #lastAt = 0;
  #dirty = false;
  #primed = false;

  constructor(opts: RendererOptions) {
    this.#write = opts.write;
    this.#minInterval = opts.minIntervalMs ?? DEFAULT_INTERVAL;
    this.#now = opts.now ?? (() => performance.now());
    this.#rows = opts.rows ?? (() => DEFAULT_ROWS);
  }

  /** What should be on screen now. Cheap: nothing is drawn until `frame()`. */
  update(state: RenderState): void {
    // An identical frame is not dirty: streaming sends the same state often, and repainting it
    // only makes the terminal flicker.
    if (sameState(this.#state, state)) return;
    this.#state = state;
    this.#dirty = true;
  }

  /** Repaints when something changed and the throttle allows it. Call from a timer. */
  frame(): boolean {
    if (!this.#dirty) return false;
    if (this.#now() - this.#lastAt < this.#minInterval) return false;
    this.#draw();
    return true;
  }

  /** Repaints right now, ignoring the throttle (used before printing something above). */
  flush(): void {
    this.#draw();
  }

  /**
   * Pushes to the bottom of the terminal once, so the region starts anchored below whatever the
   * shell left on screen. Safe to call more than once; only the first call does anything.
   */
  prime(): void {
    if (this.#primed) return;
    this.#primed = true;
    const rows = this.#rowsSafe();
    this.#write("\n".repeat(rows));
    this.#top = rows;
    this.#cursorRow = rows;
  }

  /**
   * Prints finished content above the region, then repaints the region under it, kept on the last
   * row of the terminal.
   */
  printAbove(text: string): void {
    const printed = text.split("\n").length;
    this.#erase();
    this.#write(`${text}\n`);
    this.#top += printed;
    this.#cursorRow += printed;
    this.#draw();
  }

  /** Repaints from scratch after the terminal changed size. */
  redraw(): void {
    this.#draw();
  }

  /** The rows currently on screen, for tests. */
  get drawn(): string[] {
    return [...this.#state.lines];
  }

  /** Absolute 1-based row of the region's first line, for tests. */
  get top(): number {
    return this.#top;
  }

  /** Absolute 1-based row of the cursor, for tests. */
  get cursorRow(): number {
    return this.#cursorRow;
  }

  #draw(): void {
    if (this.#state.lines.length === 0) {
      this.#dirty = false;
      this.#lastAt = this.#now();
      return;
    }
    const rows = this.#rowsSafe();
    // A region taller than the screen keeps its BOTTOM (that is where the editor is) and clips the
    // top, so the input can never scroll out of reach.
    const hidden = Math.max(0, this.#state.lines.length - rows);
    const lines = hidden === 0 ? this.#state.lines : this.#state.lines.slice(hidden);
    const row = Math.max(0, this.#state.row - hidden);
    if (lines.length === 0) {
      this.#dirty = false;
      this.#lastAt = this.#now();
      return;
    }
    if (this.#cursorRow > this.#top) this.#write(`${ESC}${this.#cursorRow - this.#top}A`);
    this.#cursorRow = this.#top;
    this.#anchor(lines.length);
    let out = "";
    out += CLEAR_BELOW; // the old region and anything under it
    const last = lines.length - 1;
    for (let i = 0; i < last; i++) out += `${CLEAR_LINE}${lines[i]}\n`;
    // The final row gets no newline: that would scroll the anchor away.
    out += `${CLEAR_LINE}${lines[last]}${CLEAR_EOL}`;
    const up = last - row;
    if (up > 0) out += `${ESC}${up}A`;
    out += `${ESC}${this.#state.col + 1}G`;
    this.#write(out);
    this.#cursorRow = this.#top + row;
    this.#dirty = false;
    this.#lastAt = this.#now();
  }

  /**
   * Moves the region so its last row is the last row of the terminal: blank rows when there is
   * space under it, a scroll when it would hang below.
   */
  #rowsSafe(): number {
    return Math.max(MIN_ROWS, this.#rows() || 0);
  }

  #anchor(height: number): void {
    const rows = this.#rowsSafe();
    const wanted = Math.min(height, rows);
    const bottom = this.#top + wanted - 1;
    if (bottom === rows) return;
    if (bottom < rows) {
      const pad = rows - bottom;
      this.#write("\n".repeat(pad));
      this.#top += pad;
      this.#cursorRow += pad;
      return;
    }
    const scroll = bottom - rows;
    this.#write("\n".repeat(scroll));
    this.#top = Math.max(1, this.#top - scroll);
    this.#cursorRow = Math.max(1, this.#cursorRow - scroll);
  }

  /** Wipes the region without printing anything above it. */
  #erase(): void {
    if (this.#state.lines.length === 0) return;
    const up = this.#cursorRow - this.#top;
    let out = up > 0 ? `${ESC}${up}A` : "";
    out += CLEAR_BELOW;
    this.#write(out);
    this.#cursorRow = this.#top;
  }
}

function sameState(a: RenderState, b: RenderState): boolean {
  return (
    a.row === b.row &&
    a.col === b.col &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, i) => line === b.lines[i])
  );
}

/** Cursor helpers, used by the demo and by the TUI. */
export const ansi = {
  hide: HIDE_CURSOR,
  show: SHOW_CURSOR,
  bold: `${ESC}1m`,
  dim: `${ESC}2m`,
  reset: `${ESC}0m`,
  inverse: `${ESC}7m`,
  clearScreen: `${ESC}2J${ESC}H`,
};