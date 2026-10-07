import { expect, test, describe } from "bun:test";
import { Renderer } from "./render.ts";
import { renderMarkdown } from "./markdown.ts";

/** Collects every write, with a clock and a terminal height the test drives. */
function harness(opts: { rows?: number; start?: number } = {}): {
  renderer: Renderer;
  out: string[];
  rows: () => number;
  tick: (ms: number) => boolean;
} {
  const out: string[] = [];
  let now = opts.start ?? 0;
  let height = opts.rows ?? 24;
  const renderer = new Renderer({ write: (text) => out.push(text), now: () => now, rows: () => height });
  renderer.prime(); // pushes to the bottom like the real startup; not part of what tests assert
  out.length = 0;
  return {
    renderer: renderer,
    out: out,
    rows: () => height,
    tick: (ms: number) => {
      now += ms;
      return renderer.frame();
    },
  };
}

describe("tui renderer", () => {
  test("1. paints the region and leaves the cursor on the editor row", () => {
    const { renderer, out, tick } = harness({ rows: 6 });
    renderer.update({ lines: ["thinking...", "> draft"], row: 1, col: 6 });
    expect(tick(50)).toBe(true);
    // The last write of a frame is its paint (the anchor may write newlines first). Erase, both
    // rows cleared and rewritten, then the cursor at column 7 of row 1. No trailing newline on the
    // last row: that would scroll the anchor away.
    expect(out.at(-1)).toBe("\x1b[J\x1b[2K\rthinking...\n\x1b[2K\r> draft\x1b[K\x1b[7G");
    expect(renderer.drawn).toEqual(["thinking...", "> draft"]);
    // Six rows tall, two-row region anchored to row 6: the editor row 1 is row 5.
    expect(renderer.top).toBe(5);
    expect(renderer.cursorRow).toBe(6);
  });

  test("2. an unchanged frame is not repainted, and the throttle holds it back", () => {
    const { renderer, out, tick } = harness();
    renderer.update({ lines: ["same"], row: 0, col: 0 });
    tick(50);
    expect(out.length).toBeGreaterThan(0);
    const painted = out.length; // the anchor may write newlines before the paint
    expect(tick(10)).toBe(false); // throttled
    expect(out).toHaveLength(painted);
    expect(tick(30)).toBe(false); // nothing changed either
    renderer.update({ lines: ["same"], row: 0, col: 0 });
    expect(tick(1)).toBe(false); // identical frame, no repaint at all
    expect(tick(40)).toBe(false);
    expect(out).toHaveLength(painted);
    renderer.update({ lines: ["changed"], row: 0, col: 0 });
    expect(tick(40)).toBe(true);
    expect(out.length).toBeGreaterThan(painted);
  });

  test("3. the region is anchored to the bottom row of the terminal", () => {
    const h = harness({ rows: 10 });
    h.renderer.update({ lines: ["a", "b", "c"], row: 0, col: 0 });
    h.tick(50);
    h.renderer.printAbove("hello");
    // Three rows, last one on row 10: the region starts at row 8.
    expect(h.renderer.top).toBe(8);
    expect(h.renderer.top + h.renderer.drawn.length - 1).toBe(10);
  });

  test("4. printing above moves the region down, printing again scrolls it", () => {
    const h = harness({ rows: 6 });
    h.renderer.update({ lines: ["a", "b"], row: 0, col: 0 });
    h.tick(50);
    h.renderer.printAbove("one");
    expect(h.renderer.top).toBe(5); // bottom row 6, two rows tall
    h.renderer.printAbove("two");
    expect(h.renderer.top).toBe(5); // still pinned: the terminal scrolled instead
    expect(h.out.join("")).toContain("\n\n"); // padding newlines were written
  });

  test("5. a region taller than the screen keeps its bottom and clips the top", () => {
    const h = harness({ rows: 4 });
    const lines = ["1", "2", "3", "4", "5", "6", "7"];
    h.renderer.update({ lines: lines, row: 6, col: 0 });
    h.tick(50);
    // Only the last four rows are painted, and the cursor is on the editor, i.e. the last row.
    expect(h.renderer.drawn).toEqual(lines);
    expect(h.out.join("")).not.toContain("1\n");
    expect(h.renderer.top).toBe(1);
    expect(h.renderer.cursorRow).toBe(4);
  });

  test("6. a shorter frame clears what the taller one left behind", () => {
    const { renderer, out, tick } = harness();
    renderer.update({ lines: ["one", "two", "three"], row: 2, col: 0 });
    tick(50);
    renderer.update({ lines: ["one"], row: 0, col: 0 });
    tick(50);
    // It moved up to the top of the old region (that write comes first) and erased from there down.
    expect(out.join("")).toContain("\x1b[2A");
    const paint = out.at(-1) ?? "";
    expect(paint.startsWith("\x1b[J")).toBe(true);
    expect(paint.endsWith("\x1b[1G")).toBe(true);
  });

  test("7. the cursor stays on its row across repaints", () => {
    const { renderer, tick } = harness();
    renderer.update({ lines: ["a", "b", "c", "d"], row: 2, col: 3 });
    tick(50);
    const first = renderer.cursorRow;
    renderer.update({ lines: ["a", "b", "c", "dd"], row: 2, col: 3 });
    tick(50);
    expect(renderer.cursorRow).toBe(first);
    expect(renderer.cursorRow).toBe(renderer.top + 2);
  });

  test("8. printAbove before anything was drawn just prints", () => {
    const { renderer, out } = harness();
    renderer.printAbove("hello");
    expect(out[0]).toBe("hello\n");
  });

  test("9. flush ignores the throttle", () => {
    const { renderer, out } = harness();
    renderer.update({ lines: ["a"], row: 0, col: 0 });
    renderer.flush();
    const painted = out.length;
    renderer.update({ lines: ["b"], row: 0, col: 0 });
    renderer.flush();
    expect(out.length).toBeGreaterThan(painted);
  });
});

describe("tui markdown", () => {
  test("8. bold and inline code are wrapped, plain text is untouched", () => {
    const out = renderMarkdown("a **bold** word and `code` here", { color: false });
    expect(out).toBe("a bold word and code here");
    const colored = renderMarkdown("**b**");
    expect(colored).toBe("\x1b[1mb\x1b[0m");
    expect(renderMarkdown("`x`", { color: false })).toBe("x");
  });

  test("9. an unmatched marker is left alone", () => {
    expect(renderMarkdown("a **dangling", { color: false })).toBe("a **dangling");
    expect(renderMarkdown("a `dangling", { color: false })).toBe("a `dangling");
  });

  test("10. code fences are dimmed and never inline-formatted", () => {
    const out = renderMarkdown(["before", "```ts", "const a = **not bold**;", "```", "after"].join("\n"), {
      color: false,
    });
    expect(out).toBe(["before", "```ts", "const a = **not bold**;", "```", "after"].join("\n"));
    const dim = "\x1b[2m";
    expect(renderMarkdown("```\nx\n```")).toContain(`${dim}x${"\x1b[0m"}`);
  });

  test("11. several markers on one line all render", () => {
    const out = renderMarkdown("**a** `b` **c** `d`", { color: false });
    expect(out).toBe("a b c d");
  });
});