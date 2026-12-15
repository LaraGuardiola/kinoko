import { describe, expect, test } from "bun:test";
import { decodePng, halfBlocks, prepareImage, sixel } from "../../tui/image-display.ts";

// 2x2 PNG: red, green / blue, yellow.
const B64 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nAXBAQEAAACAEP9PF0JQGR7vBPykAXTzAAAAAElFTkSuQmCC";
const PNG = Buffer.from(B64, "base64");
const image = { mime: "image/png", data: B64 };

describe("picture previews", () => {
  test("decodePng reads our resized RGBA pixels", () => {
    const png = decodePng(PNG);
    expect([png.width, png.height]).toEqual([2, 2]);
    expect([...png.data]).toEqual([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 0, 255,
    ]);
  });

  test("half blocks: two pixels per character, colours as foreground and background", () => {
    const png = decodePng(PNG);
    const lines = halfBlocks(png.width, png.height, png.data);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("\x1b[38;2;255;0;0m\x1b[48;2;0;0;255m▀");
    expect(lines[0]).toContain("\x1b[38;2;0;255;0m\x1b[48;2;255;255;0m▀");
    expect(lines[0]!.endsWith("\x1b[0m")).toBe(true);
  });

  test("sixel: raster size, percentage colours, six-row bands and the string terminator", () => {
    const png = decodePng(PNG);
    const out = sixel(png.width, png.height, png.data);
    expect(out).toStartWith('\x1bPq"1;1;2;2');
    expect(out).toContain("#180;2;100;0;0"); // red in the 6x6x6 cube
    expect(out).toContain("#30;2;0;100;0"); // green
    expect(out).toContain("#5;2;0;0;100"); // blue
    expect(out).toEndWith("-\x1b\\");
    // A solid 10x1 strip is one run of the top bit: '@' repeated ten times.
    const solid = new Uint8Array(10 * 4);
    for (let i = 0; i < 10; i++) solid.set([255, 0, 0, 255], i * 4);
    expect(sixel(10, 1, solid)).toContain("!10@");
  });

  test("prepareImage: a Sixel escape sized in rows, or coloured half blocks", async () => {
    const blocks = await prepareImage(image, { cols: 60, sixel: false, cellWidth: 8, cellHeight: 16, sixelScale: 1 });
    expect(blocks.kind).toBe("blocks");
    if (blocks.kind === "blocks") {
      expect(blocks.lines).toHaveLength(1);
      expect(blocks.rows).toBe(1);
    }
    const six = await prepareImage(image, { cols: 60, sixel: true, cellWidth: 16, cellHeight: 16, sixelScale: 1 });
    expect(six.kind).toBe("sixel");
    if (six.kind === "sixel") {
      expect(six.escape).toStartWith('\x1bPq"1;1;');
      expect(six.rows).toBe(1);
    }
  });
});
