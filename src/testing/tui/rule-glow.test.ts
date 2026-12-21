import { describe, expect, test } from "kino:test";
import { FADE_IN_MS, FADE_OUT_MS, RuleGlowState, ruleColorAt, ruleSegment } from "../../tui/rule-glow.ts";
import { ANSI, stripAnsi, visibleLength } from "../../tui/style.ts";
import { liveRegion } from "../../tui/view.ts";

const RGB_SGR = new RegExp(`${String.fromCharCode(27)}\\[38;2;\\d+;\\d+;\\d+m`, "g");

describe("psychedelic reading rules", () => {
  test("RuleGlowState blooms smoothly on start, stays full while reading, and fades back to red on stop", () => {
    const state = new RuleGlowState();
    expect(state.frame(1000)).toBeUndefined();

    state.start(1000);
    const midIn = state.frame(1000 + FADE_IN_MS / 2);
    expect(midIn).toBeDefined();
    expect(midIn!.mix).toBeGreaterThan(0.3);
    expect(midIn!.mix).toBeLessThan(0.7);

    const full = state.frame(1000 + FADE_IN_MS + 100);
    expect(full?.mix).toBe(1);
    const later = state.frame(1000 + FADE_IN_MS + 600);
    expect(later?.mix).toBe(1);
    expect(later!.phase).toBeGreaterThan(full!.phase);

    // Stopping starts a smooth transition back to amanita red without jumping phase.
    const stopAt = 2000;
    state.stop(stopAt);
    const midOut = state.frame(stopAt + FADE_OUT_MS / 2);
    expect(midOut).toBeDefined();
    expect(midOut!.mix).toBeGreaterThan(0.3);
    expect(midOut!.mix).toBeLessThan(0.7);
    expect(midOut!.phase).toBeGreaterThan(later!.phase);

    // Settled back to plain red once the fade finishes.
    expect(state.frame(stopAt + FADE_OUT_MS + 1)).toBeUndefined();

    // Restarting mid-fade picks up from the current mix without snapping.
    state.start(3000);
    state.stop(3000 + FADE_IN_MS / 2);
    const partial = state.frame(3000 + FADE_IN_MS / 2);
    expect(partial!.mix).toBeCloseTo(0.5, 1);
    state.reset();
    expect(state.frame(3500)).toBeUndefined();
  });

  test("ruleSegment draws plain amanita red when off and a multi-colour spectrum with exact width when on", () => {
    expect(ruleSegment(0, 10, undefined, false)).toBe(`${ANSI.amanita}${"─".repeat(10)}${ANSI.reset}`);

    const glow = { mix: 1, phase: 2.0 };
    const top = ruleSegment(0, 40, glow, false);
    const bottom = ruleSegment(0, 40, glow, true);
    expect(stripAnsi(top)).toBe("─".repeat(40));
    expect(visibleLength(top)).toBe(40);
    expect(visibleLength(bottom)).toBe(40);
    expect(top).not.toBe(bottom); // top and bottom bars drift independently
    const colours = new Set(top.match(RGB_SGR) ?? []);
    expect(colours.size).toBeGreaterThan(10);

    // At mix = 0 every cell resolves to exact amanita red (232, 36, 36).
    for (let x = 0; x < 20; x++) {
      expect(ruleColorAt(x, { mix: 0, phase: 3.1 }, false)).toEqual([232, 36, 36]);
    }
  });

  test("liveRegion colours both rules and keeps label widths exact while glowing", () => {
    const region = liveRegion({
      open: undefined,
      tools: [],
      marker: "",
      queued: [],
      editorLines: [""],
      editorRow: 0,
      editorCol: 0,
      status: "RUNNING",
      thinking: "MEDIUM · 4096",
      jobs: "⚙ 1 shell",
      ruleGlow: { mix: 1, phase: 1.2 },
      viewportRows: 10,
      viewportCols: 50,
    });
    const topRule = region.lines[1]!;
    const bottomRule = region.lines[3]!;
    expect(visibleLength(topRule)).toBe(48);
    expect(visibleLength(bottomRule)).toBe(48);
    expect(stripAnsi(topRule)).toContain("⚙ 1 shell ── MEDIUM · 4096 ──");
    expect(new Set(topRule.match(RGB_SGR) ?? []).size).toBeGreaterThan(8);
    expect(new Set(bottomRule.match(RGB_SGR) ?? []).size).toBeGreaterThan(8);
  });
});
