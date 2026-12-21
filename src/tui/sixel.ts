// Sixel encoder: adaptive 256-colour median-cut palette + Floyd-Steinberg dithering + RLE bands.
// Pure TypeScript, zero dependencies.

type Rgb = [number, number, number];

const SIXEL_MAX_COLORS = 256;
const PERCENT = (v: number): number => Math.round((v * 100) / 255);
const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

interface Bucket {
  r: number;
  g: number;
  b: number;
  count: number;
  sr: number;
  sg: number;
  sb: number;
}

interface Box {
  buckets: Bucket[];
  count: number;
  axis: 0 | 1 | 2;
  mid: number;
  score: number;
}

function makeBox(buckets: Bucket[]): Box {
  let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, count = 0;
  for (const b of buckets) {
    if (b.r < minR) minR = b.r;
    if (b.r > maxR) maxR = b.r;
    if (b.g < minG) minG = b.g;
    if (b.g > maxG) maxG = b.g;
    if (b.b < minB) minB = b.b;
    if (b.b > maxB) maxB = b.b;
    count += b.count;
  }
  const dr = maxR - minR;
  const dg = maxG - minG;
  const db = maxB - minB;
  const axis: 0 | 1 | 2 = dr >= dg && dr >= db ? 0 : dg >= db ? 1 : 2;
  const range = Math.max(dr, dg, db);
  const mid = axis === 0 ? (minR + maxR) / 2 : axis === 1 ? (minG + maxG) / 2 : (minB + maxB) / 2;
  return { buckets, count, axis, mid, score: buckets.length > 1 && range > 0 ? range * Math.log2(count + 1) : 0 };
}

/** Adaptive palette of up to `maxColors` entries via 5-bit histogram median cut. */
function medianCutPalette(pixels: Uint8Array, maxColors = SIXEL_MAX_COLORS): Rgb[] {
  const counts = new Uint32Array(32768);
  const sumR = new Uint32Array(32768);
  const sumG = new Uint32Array(32768);
  const sumB = new Uint32Array(32768);
  for (let i = 0; i < pixels.length; i += 3) {
    const r = pixels[i]!;
    const g = pixels[i + 1]!;
    const b = pixels[i + 2]!;
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    counts[k] = counts[k]! + 1;
    sumR[k] = sumR[k]! + r;
    sumG[k] = sumG[k]! + g;
    sumB[k] = sumB[k]! + b;
  }
  const active: Bucket[] = [];
  for (let k = 0; k < 32768; k++) {
    const count = counts[k]!;
    if (count === 0) continue;
    const sr = sumR[k]!;
    const sg = sumG[k]!;
    const sb = sumB[k]!;
    active.push({ r: sr / count, g: sg / count, b: sb / count, count, sr, sg, sb });
  }
  if (active.length === 0) return [[0, 0, 0]];
  if (active.length <= maxColors) {
    return active.map((b) => [Math.round(b.r), Math.round(b.g), Math.round(b.b)]);
  }
  const boxes: Box[] = [makeBox(active)];
  while (boxes.length < maxColors) {
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i]!.score > bestScore) {
        bestScore = boxes[i]!.score;
        best = i;
      }
    }
    if (best < 0) break;
    const box = boxes[best]!;
    const low: Bucket[] = [];
    const high: Bucket[] = [];
    for (const b of box.buckets) {
      const v = box.axis === 0 ? b.r : box.axis === 1 ? b.g : b.b;
      if (v <= box.mid) low.push(b);
      else high.push(b);
    }
    if (low.length === 0 || high.length === 0) {
      const sorted = box.buckets.toSorted((a, b) => (box.axis === 0 ? a.r - b.r : box.axis === 1 ? a.g - b.g : a.b - b.b));
      const cut = Math.floor(sorted.length / 2);
      boxes.splice(best, 1, makeBox(sorted.slice(0, cut)), makeBox(sorted.slice(cut)));
    } else {
      boxes.splice(best, 1, makeBox(low), makeBox(high));
    }
  }
  return boxes.map((box) => {
    let sr = 0, sg = 0, sb = 0;
    for (const b of box.buckets) {
      sr += b.sr;
      sg += b.sg;
      sb += b.sb;
    }
    return [Math.round(sr / box.count), Math.round(sg / box.count), Math.round(sb / box.count)];
  });
}

/** Map RGB pixels to palette indices with Floyd-Steinberg dithering. */
function ditherToPalette(pixels: Uint8Array, width: number, height: number, palette: Rgb[]): { indices: Uint8Array; used: Uint8Array } {
  const work = Float32Array.from(pixels);
  const indices = new Uint8Array(width * height);
  const used = new Uint8Array(palette.length);
  const lut = palette.length > 32 ? new Int16Array(64 * 64 * 64).fill(-1) : undefined;
  const closest = (r: number, g: number, b: number): number => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i]!;
      const d = (r - p[0]) ** 2 + (g - p[1]) ** 2 + (b - p[2]) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = i;
        if (d === 0) break;
      }
    }
    return best;
  };
  const nearest = (r: number, g: number, b: number): number => {
    if (lut === undefined) return closest(r, g, b);
    const k = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    const hit = lut[k]!;
    if (hit >= 0) return hit;
    const found = closest(((r >> 2) << 2) + 2, ((g >> 2) << 2) + 2, ((b >> 2) << 2) + 2);
    lut[k] = found;
    return found;
  };
  const addErr = (x: number, y: number, er: number, eg: number, eb: number, w: number): void => {
    if (x < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 3;
    work[o] = work[o]! + er * w;
    work[o + 1] = work[o + 1]! + eg * w;
    work[o + 2] = work[o + 2]! + eb * w;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const o = p * 3;
      const r = clamp(work[o]!);
      const g = clamp(work[o + 1]!);
      const b = clamp(work[o + 2]!);
      const idx = nearest(r, g, b);
      indices[p] = idx;
      used[idx] = 1;
      const [pr, pg, pb] = palette[idx]!;
      const er = r - pr;
      const eg = g - pg;
      const eb = b - pb;
      if (er !== 0 || eg !== 0 || eb !== 0) {
        addErr(x + 1, y, er, eg, eb, 7 / 16);
        addErr(x - 1, y + 1, er, eg, eb, 3 / 16);
        addErr(x, y + 1, er, eg, eb, 5 / 16);
        addErr(x + 1, y + 1, er, eg, eb, 1 / 16);
      }
    }
  }
  return { indices, used };
}

/** Sixel run-length encoding of a band's 6-bit mask values for one colour. */
function sixelBits(bits: Uint8Array, end: number): string {
  let out = "";
  for (let i = 0; i < end; ) {
    const v = bits[i]!;
    let j = i + 1;
    while (j < end && bits[j] === v) j++;
    const run = j - i;
    const ch = String.fromCharCode(63 + v);
    if (run >= 4) {
      for (let left = run; left > 0; left -= 255) out += `!${Math.min(255, left)}${ch}`;
    } else {
      out += ch.repeat(run);
    }
    i = j;
  }
  return out;
}

/** Encode composited RGB pixels (3 bytes/pixel) as a Sixel escape sequence. */
export function encodeSixel(width: number, height: number, flat: Uint8Array): string {
  const palette = medianCutPalette(flat);
  const { indices, used } = ditherToPalette(flat, width, height, palette);
  // P1=0 (overridden by raster aspect 1:1), P2=1 (0-bits stay transparent).
  let out = `\x1bP0;1q"1;1;${width};${height}`;
  for (let i = 0; i < palette.length; i++) {
    if (used[i] === 0) continue;
    const [r, g, b] = palette[i]!;
    out += `#${i};2;${PERCENT(r)};${PERCENT(g)};${PERCENT(b)}`;
  }
  for (let y = 0; y < height; y += 6) {
    const band = new Map<number, { bits: Uint8Array; end: number }>();
    for (let dy = 0; dy < 6 && y + dy < height; dy++) {
      const bit = 1 << dy;
      const rowOff = (y + dy) * width;
      for (let x = 0; x < width; x++) {
        const idx = indices[rowOff + x]!;
        let entry = band.get(idx);
        if (entry === undefined) band.set(idx, (entry = { bits: new Uint8Array(width), end: 0 }));
        entry.bits[x] = entry.bits[x]! | bit;
        if (x + 1 > entry.end) entry.end = x + 1;
      }
    }
    let first = true;
    for (const [idx, { bits, end }] of band) {
      if (!first) out += "$";
      first = false;
      out += `#${idx}${sixelBits(bits, end)}`;
    }
    if (y + 6 < height) out += "-";
  }
  return `${out}\x1b\\`;
}
