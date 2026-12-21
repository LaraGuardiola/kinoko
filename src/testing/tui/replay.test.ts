import { describe, expect, test } from "kino:test";
import type { Message } from "../../types.ts";
import { replayBlocks } from "../../tui/replay.ts";

const strip = (s: string): string => s.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g"), "");

describe("replaying a resumed session", () => {
  const history: Message[] = [
    { id: "s", role: "user", content: "<compacted_summary>\nObjective: x\n</compacted_summary>" },
    { id: "u", role: "user", content: "make the game" },
    { id: "a", role: "assistant", content: "On it.", thinking: "private", toolCalls: [{ id: "c", name: "write", args: { path: "a.ts", content: "x" } }] },
    { id: "t", role: "tool", toolCallId: "c", content: "wrote 1 lines (1 chars) to a.ts" },
    { id: "n", role: "user", content: "[kinoko] Your last reply hit the output token limit" },
    { id: "a2", role: "assistant", content: "Done." },
  ];

  test("user, answer, and each tool call with its result, in order; no thinking, no nudges", () => {
    const blocks = replayBlocks(history, 60);
    expect(blocks.map((b) => b.kind)).toEqual(["system", "user", "assistant", "tool", "assistant"]);
    expect(strip(blocks[1]!.text)).toBe("make the game");
    expect(strip(blocks[3]!.text)).toContain("write a.ts");
    expect(strip(blocks[3]!.text)).toContain("wrote 1 lines");
    const all = blocks.map((b) => strip(b.text)).join("\n");
    expect(all).not.toContain("private");
    expect(all).not.toContain("[kinoko]");
  });

  test("a click on one block: the full callback is asked for that tool's id", () => {
    const long = Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n");
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "", toolCalls: [
        { id: "one", name: "bash", args: { command: "ls" } },
        { id: "two", name: "bash", args: { command: "ls" } },
      ] },
      { id: "t1", role: "tool", toolCallId: "one", content: long },
      { id: "t2", role: "tool", toolCallId: "two", content: long },
    ];
    const full = new Set<string>();
    const [first, second] = replayBlocks(messages, 60, (id) => full.has(id)).filter((b) => b.kind === "tool");
    expect(strip(first!.text)).toContain("more lines (click to expand)");
    full.add("one"); // the block under the pointer
    expect(strip(first!.render!(60))).not.toContain("more lines (click to expand)");
    expect(strip(second!.render!(60))).toContain("more lines (click to expand)");
  });

  test("a click: a resumed tool block is drawn folded or whole by the flag read at draw time", () => {
    const body = Array.from({ length: 20 }, (_, i) => `-line ${i}`);
    const diff = ["--- a.ts", "+++ a.ts", "@@ -1,20 +1,20 @@", ...body].join("\n");
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "", toolCalls: [{ id: "e", name: "edit", args: { path: "a.ts" } }] },
      { id: "t", role: "tool", toolCallId: "e", content: "edited a.ts", diff },
    ];
    let full = false;
    const tool = replayBlocks(messages, 60, () => full).find((b) => b.kind === "tool");
    expect(tool).toBeDefined();
    expect(strip(tool!.text)).toContain("more lines (click to expand)");
    full = true;
    const whole = strip(tool!.render!(60));
    expect(whole).not.toContain("more lines (click to expand)");
    expect(whole).toContain("line 19");
  });

  test("a written file keeps its code panel on a resumed session", () => {
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "", toolCalls: [{ id: "w", name: "write", args: { path: "a.ts" } }] },
      { id: "t", role: "tool", toolCallId: "w", content: "wrote 2 lines (24 chars) to a.ts", code: "const a = 1;\nconst b = 2;" },
    ];
    const tool = replayBlocks(messages, 60).find((b) => b.kind === "tool");
    expect(tool).toBeDefined();
    expect(strip(tool!.text)).toContain("write a.ts");
    expect(strip(tool!.text)).toContain("const a = 1;");
  });

  test("an edit's stored diff is drawn again as the same panel", () => {
    const diff = "--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old\n+new";
    const messages: Message[] = [
      { id: "u", role: "user", content: "fix it" },
      { id: "a", role: "assistant", content: "", toolCalls: [{ id: "e", name: "edit", args: { path: "a.ts" } }] },
      { id: "t", role: "tool", toolCallId: "e", content: "edited a.ts: 1 edit(s) applied", diff },
    ];
    const tool = replayBlocks(messages, 60).find((b) => b.kind === "tool");
    expect(tool).toBeDefined();
    expect(strip(tool!.text)).toContain("edit a.ts");
    expect(strip(tool!.text)).toContain("-old");
    expect(strip(tool!.text)).toContain("+new");
  });

  test("a tool's image is carried with its block for the transcript to draw", () => {
    const shot = { mime: "image/png", data: "SU1H" };
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "", toolCalls: [{ id: "r", name: "read", args: { path: "shot.png" } }] },
      { id: "t", role: "tool", toolCallId: "r", content: "read image shot.png", images: [shot] },
    ];
    const tool = replayBlocks(messages, 60).find((b) => b.kind === "tool");
    expect(tool?.images).toEqual([shot]);
  });
});
