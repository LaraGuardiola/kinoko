// Psychedelic input rules while the model reads the initial prompt of a run (before its first
// output token): both red bars bloom into a flowing multi-harmonic spectrum and dissolve smoothly
// back to amanita red once work begins. Pure colour math; the frame comes from the clock.

import { ANSI, ESC } from "./style.ts";

/** One frame of the psychedelic bars: `mix` in (0..1], `phase` in radians. */
export interface RuleGlow {
  mix: number;
  phase: number;
}

const AMANITA = [232, 36, 36] as const;
/** Smooth bloom into colour when prompt reading starts, and smooth dissolve back to red when it finishes. */
export const FADE_IN_MS = 320;
export const FADE_OUT_MS = 600;
const SPEED = 1.7;

const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/** Tracks the reading phase and produces smooth bloom-in / active / fade-out frames. */
export class RuleGlowState {
  #active = false;
  #since = 0;
  #origin = 0;
  #fromMix = 0;

  /** The model started reading a request: bloom smoothly from whatever mix is on screen now. */
  start(now = Date.now()): void {
    if (this.#active) return;
    const mix = this.#mixAt(now);
    if (mix <= 0) this.#origin = now;
    this.#fromMix = mix;
    this.#since = now;
    this.#active = true;
  }

  /** First token arrived (or the request ended): dissolve smoothly back to amanita red. */
  stop(now = Date.now()): void {
    if (!this.#active) return;
    this.#fromMix = this.#mixAt(now);
    this.#since = now;
    this.#active = false;
  }

  /** Hard reset (e.g. /new): plain red at once. */
  reset(): void {
    this.#active = false;
    this.#fromMix = 0;
    this.#since = 0;
  }

  /** Current frame, or undefined once the bars have settled back to plain amanita red. */
  frame(now = Date.now()): RuleGlow | undefined {
    const mix = this.#mixAt(now);
    if (mix <= 0.001) {
      this.#fromMix = 0;
      return undefined;
    }
    return { mix, phase: Math.max(0, (now - this.#origin) / 1000) * SPEED };
  }

  #mixAt(now: number): number {
    if (this.#active) {
      if (this.#fromMix >= 1) return 1;
      const dur = FADE_IN_MS * (1 - this.#fromMix);
      const t = dur <= 0 ? 1 : Math.min(1, Math.max(0, (now - this.#since) / dur));
      return this.#fromMix + (1 - this.#fromMix) * smoothstep(t);
    }
    if (this.#fromMix <= 0) return 0;
    const dur = FADE_OUT_MS * this.#fromMix;
    const t = dur <= 0 ? 1 : Math.min(1, Math.max(0, (now - this.#since) / dur));
    return this.#fromMix * (1 - smoothstep(t));
  }
}

/** One column's RGB colour on the top (`bottom = false`) or bottom (`bottom = true`) rule. */
export function ruleColorAt(col: number, glow: RuleGlow, bottom: boolean): [number, number, number] {
  const dir = bottom ? -1 : 1;
  const shift = bottom ? 1.5 : 0;
  // Two interfering waves: a flowing rainbow carrier + a slower counter-drifting swirl.
  const wave1 = col * 0.105 * dir - glow.phase * 1.45 + shift;
  const wave2 = col * 0.05 * -dir + glow.phase * 0.75 + Math.sin(glow.phase * 0.5 + col * 0.035) * 1.1;
  const hue = ((((wave1 + Math.sin(wave2) * 0.85) / (2 * Math.PI)) % 1) + 1) % 1;
  const shimmer = 0.5 + 0.5 * Math.sin(col * 0.14 - glow.phase * 2.1 + shift);
  const [pr, pg, pb] = hslToRgb(hue, 0.88 + 0.1 * shimmer, 0.56 + 0.14 * shimmer);
  // Undulating tide during bloom-in and fade-out; strictly 0 at mix=0 and 1 at mix=1.
  const edge = 0.5 + 0.5 * Math.sin(col * 0.085 + (bottom ? 2.1 : 0));
  const local = Math.max(0, Math.min(1, glow.mix * 1.3 - edge * 0.3));
  return [
    Math.round(AMANITA[0] + (pr - AMANITA[0]) * local),
    Math.round(AMANITA[1] + (pg - AMANITA[1]) * local),
    Math.round(AMANITA[2] + (pb - AMANITA[2]) * local),
  ];
}

/** Draws `count` horizontal rule cells starting at column `from`, plain red when `glow` is off. */
export function ruleSegment(from: number, count: number, glow: RuleGlow | undefined, bottom: boolean): string {
  if (count <= 0) return "";
  if (glow === undefined || glow.mix <= 0) return `${ANSI.amanita}${"─".repeat(count)}${ANSI.reset}`;
  let out = "";
  let prev = -1;
  for (let i = 0; i < count; i++) {
    const [r, g, b] = ruleColorAt(from + i, glow, bottom);
    const key = (r << 16) | (g << 8) | b;
    if (key !== prev) {
      out += `${ESC}38;2;${r};${g};${b}m`;
      prev = key;
    }
    out += "─";
  }
  return `${out}${ANSI.reset}`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
