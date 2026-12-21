import { describe, expect, test } from "kino:test";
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

  test("sixel: raster size, percentage colours, carriage returns between colours in a band, and ST", () => {
    const png = decodePng(PNG);
    const out = sixel(png.width, png.height, png.data);
    expect(out).toStartWith('\x1bP0;1q"1;1;2;2');
    expect(out).toContain(";2;100;0;0"); // red
    expect(out).toContain(";2;0;100;0"); // green
    expect(out).toContain(";2;0;0;100"); // blue
    expect(out).toContain(";2;100;100;0"); // yellow
    // Four colours in the same 6-row band must be separated by three `$` carriage returns so they overlap.
    const body = out.slice(out.indexOf("2;2") + 3, -2);
    expect(body.split("$")).toHaveLength(4);
    expect(out).toEndWith("\x1b\\");
    // A solid 10x1 strip is one run of the top bit: '@' repeated ten times.
    const solid = new Uint8Array(10 * 4);
    for (let i = 0; i < 10; i++) solid.set([255, 0, 0, 255], i * 4);
    expect(sixel(10, 1, solid)).toContain("!10@");
    // Multiple bands (12 rows = 2 bands) are joined by `-`.
    const tall = new Uint8Array(2 * 12 * 4);
    for (let i = 0; i < 24; i++) tall.set([0, 128, 255, 255], i * 4);
    expect(sixel(2, 12, tall)).toContain("-");
  });

  test("prepareImage: a Sixel escape sized in rows, or coloured half blocks", async () => {
    const blocks = await prepareImage(image, { cols: 60, sixel: false, cellWidth: 8, cellHeight: 16 });
    expect(blocks.kind).toBe("blocks");
    if (blocks.kind === "blocks") {
      expect(blocks.lines).toHaveLength(1);
      expect(blocks.rows).toBe(1);
    }
    const six = await prepareImage(image, { cols: 60, sixel: true, cellWidth: 16, cellHeight: 16 });
    expect(six.kind).toBe("sixel");
    if (six.kind === "sixel") {
      expect(six.escape).toStartWith('\x1bP0;1q"1;1;2;2');
      expect(six.rows).toBe(1);
    }
  });
});
