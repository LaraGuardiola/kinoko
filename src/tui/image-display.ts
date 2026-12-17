// Pictures in the terminal: when the model reads an image, the TUI draws a preview of it.
// Terminals that support Sixel (foot, xterm, ...) get the picture itself (see sixel.ts);
// the others get coloured upper-half blocks, which work anywhere with truecolor. Decoding and
// resizing use Kino.Image; the PNG it produces is decoded here so no runtime dependency is added.

import { inflateSync } from "node:zlib";
import type { Image } from "../types.ts";
import { encodeSixel } from "./sixel.ts";

export interface ImageTarget {
  /** Columns the transcript has room for. */
  cols: number;
  /** Sixel is available on this terminal. */
  sixel: boolean;
  /** Size of one character cell, in terminal pixels (from CSI 16 t or window size). */
  cellWidth: number;
  cellHeight: number;
}

export type PreparedImage =
  | { kind: "sixel"; escape: string; rows: number }
  | { kind: "blocks"; lines: string[]; rows: number };

const BG = [26, 28, 40] as const;
/** Largest image we draw in Sixel pixels: a crisp preview, bounded by the transcript width too. */
const SIXEL_MAX_WIDTH = 900;
const SIXEL_MAX_HEIGHT = 540;
const SIXEL_MAX_ROWS = 22;
/** Largest half-block grid, in cells (1 pixel each across, 2 down). */
const BLOCK_MAX_COLS = 72;
const BLOCK_MAX_ROWS = 20;

/** Decode an 8-bit, non-interlaced PNG (RGB, RGBA, grey or grey+alpha) to RGBA pixels. */
export function decodePng(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const u32 = (at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
  const tag = (at: number): string => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  const chunks: Uint8Array[] = [];
  while (pos + 8 <= bytes.length) {
    const length = u32(pos);
    const type = tag(pos + 4);
    const start = pos + 8;
    if (type === "IHDR") {
      width = u32(start);
      height = u32(start + 4);
      bitDepth = bytes[start + 8] ?? 0;
      colorType = bytes[start + 9] ?? 0;
      interlace = bytes[start + 12] ?? 0;
    } else if (type === "IDAT") {
      chunks.push(bytes.subarray(start, start + length));
    } else if (type === "IEND") {
      break;
    }
    pos = start + length + 4;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (bitDepth !== 8 || interlace !== 0 || channels === 0 || width === 0 || height === 0) {
    throw new Error(`unsupported PNG (depth ${bitDepth}, type ${colorType}, interlace ${interlace})`);
  }
  const raw = inflateSync(Buffer.concat(chunks.map((c) => Buffer.from(c))));
  const stride = width * channels;
  const data = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  let at = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[at++] ?? 0;
    const row = raw.subarray(at, at + stride);
    at += stride;
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels]! : 0;
      const b = previous[x]!;
      const c = x >= channels ? previous[x - channels]! : 0;
      let value = row[x] ?? 0;
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = value & 255;
    }
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const i = x * channels;
      if (channels === 4) {
        data[dst] = cur[i]!;
        data[dst + 1] = cur[i + 1]!;
        data[dst + 2] = cur[i + 2]!;
        data[dst + 3] = cur[i + 3]!;
      } else if (channels === 3) {
        data[dst] = cur[i]!;
        data[dst + 1] = cur[i + 1]!;
        data[dst + 2] = cur[i + 2]!;
        data[dst + 3] = 255;
      } else {
        const grey = cur[i]!;
        data[dst] = grey;
        data[dst + 1] = grey;
        data[dst + 2] = grey;
        data[dst + 3] = channels === 2 ? cur[i + 1]! : 255;
      }
    }
    previous = cur;
  }
  return { width, height, data };
}

/** One pixel as RGB over the dark panel colour (alpha composited). */
function rgb(data: Uint8Array, i: number): [number, number, number] {
  const a = data[i + 3]! / 255;
  if (a >= 1) return [data[i]!, data[i + 1]!, data[i + 2]!];
  return [
    Math.round(data[i]! * a + BG[0] * (1 - a)),
    Math.round(data[i + 1]! * a + BG[1] * (1 - a)),
    Math.round(data[i + 2]! * a + BG[2] * (1 - a)),
  ];
}

/** The picture as coloured half blocks: two pixels per character, 1 across, 2 down. */
export function halfBlocks(width: number, height: number, data: Uint8Array): string[] {
  const lines: string[] = [];
  for (let y = 0; y < height; y += 2) {
    let line = "";
    for (let x = 0; x < width; x++) {
      const top = rgb(data, (y * width + x) * 4);
      const bottom = y + 1 < height ? rgb(data, ((y + 1) * width + x) * 4) : BG;
      line += `\x1b[38;2;${top[0]};${top[1]};${top[2]}m\x1b[48;2;${bottom[0]};${bottom[1]};${bottom[2]}m▀`;
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines;
}

/** Encode RGBA pixels as a Sixel escape sequence (adaptive 256-colour palette + dithering). */
export function sixel(width: number, height: number, data: Uint8Array): string {
  const flat = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const [r, g, b] = rgb(data, i * 4);
    flat[i * 3] = r;
    flat[i * 3 + 1] = g;
    flat[i * 3 + 2] = b;
  }
  return encodeSixel(width, height, flat);
}

/** Decode, resize and prepare one attached picture for the terminal. */
export async function prepareImage(image: Image, target: ImageTarget): Promise<PreparedImage> {
  const source = new Kino.Image(Buffer.from(image.data, "base64"));
  const meta = await source.metadata();
  const maxCols = Math.max(8, target.cols - 2);
  let width: number;
  let height: number;
  if (target.sixel) {
    const maxW = Math.max(32, Math.min(SIXEL_MAX_WIDTH, Math.floor(maxCols * target.cellWidth)));
    const maxH = Math.max(32, Math.min(SIXEL_MAX_HEIGHT, Math.floor(SIXEL_MAX_ROWS * target.cellHeight)));
    const scale = Math.min(1, maxW / meta.width, maxH / meta.height);
    width = Math.max(1, Math.round(meta.width * scale));
    height = Math.max(1, Math.round(meta.height * scale));
  } else {
    const maxW = Math.max(8, Math.min(BLOCK_MAX_COLS, maxCols));
    const maxH = Math.max(4, BLOCK_MAX_ROWS * 2);
    // Half blocks pack 1x2 pixels per cell; adjust for fonts whose cells are not exactly 1:2.
    const pixelAspect = Math.min(2, Math.max(0.5, (2 * target.cellWidth) / target.cellHeight));
    const effW = meta.width / pixelAspect;
    const scale = Math.min(1, maxW / effW, maxH / meta.height);
    width = Math.max(1, Math.round(effW * scale));
    height = Math.max(1, Math.round(meta.height * scale));
  }
  const png = await source.resize(width, height).png().bytes();
  const decoded = decodePng(png);
  if (target.sixel) {
    const rows = Math.max(1, Math.ceil(decoded.height / target.cellHeight));
    return { kind: "sixel", escape: sixel(decoded.width, decoded.height, decoded.data), rows };
  }
  const lines = halfBlocks(decoded.width, decoded.height, decoded.data);
  return { kind: "blocks", lines, rows: lines.length };
}
