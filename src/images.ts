// Images as the model receives them: raw bytes as base64 plus their media type. The same sniffing
// and size limit are used by the clipboard (tui/images.ts) and by the read tool.

import type { Image } from "./types.ts";

/** Over this the APIs refuse the image (Anthropic: 5 MB of base64, which is 3.75 MB of bytes). */
export const MAX_IMAGE_BYTES = 3_750_000;

/** The media type from the first bytes, so a mislabelled file or clipboard is still right. */
export function sniffMime(bytes: Uint8Array): string | undefined {
  const at = (i: number): number => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return "image/gif";
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

export function tooLarge(size: number): string {
  return `image too large (${(size / 1e6).toFixed(1)} MB, max ${MAX_IMAGE_BYTES / 1e6} MB)`;
}

/** Bytes to an Image, or why not. */
export function toImage(bytes: Uint8Array): Image | string {
  if (bytes.length === 0) return "no image in the clipboard";
  const mime = sniffMime(bytes);
  if (mime === undefined) return "not a PNG, JPEG, GIF or WebP image";
  if (bytes.length > MAX_IMAGE_BYTES) return tooLarge(bytes.length);
  return { mime: mime, data: Buffer.from(bytes).toString("base64") };
}
