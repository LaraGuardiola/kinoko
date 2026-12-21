import { describe, expect, test } from "kino:test";
import { diffStat, lineDiff, unifiedDiff } from "../../tools/diff.ts";

describe("the edit diff", () => {
  test("lines that changed, with three of context and a hunk header", () => {
    expect(unifiedDiff("a\nb\nc\n", "a\nB\nc\n", "x.ts")).toBe(
      ["--- x.ts", "+++ x.ts", "@@ -1,3 +1,3 @@", " a", "-b", "+B", " c"].join("\n"),
    );
  });

  test("an insertion at the top and a removal at the end", () => {
    expect(unifiedDiff("b\nc\n", "a\nb\nc\n", "x.ts")).toBe(
      ["--- x.ts", "+++ x.ts", "@@ -1,2 +1,3 @@", "+a", " b", " c"].join("\n"),
    );
    expect(unifiedDiff("a\nb\n", "a\n", "x.ts")).toBe(
      ["--- x.ts", "+++ x.ts", "@@ -1,2 +1,1 @@", " a", "-b"].join("\n"),
    );
  });

  test("changes far apart become separate hunks with their own line numbers", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
    const after = before.replace("line 2", "line two").replace("line 18", "line eighteen");
    const patch = unifiedDiff(before, after, "x.ts");
    expect(patch.match(/^@@ /gm)).toHaveLength(2);
    expect(patch).toContain("@@ -1,5 +1,5 @@");
    expect(patch).toContain("@@ -15,6 +15,6 @@");
    expect(patch).toContain("-line 18");
    expect(patch).toContain("+line eighteen");
  });

  test("CRLF reads as LF, and identical texts have no diff", () => {
    expect(unifiedDiff("a\r\nb\r\n", "a\nB\n", "x.ts")).toBe(
      ["--- x.ts", "+++ x.ts", "@@ -1,2 +1,2 @@", " a", "-b", "+B"].join("\n"),
    );
    expect(unifiedDiff("a\nb\n", "a\nb\n", "x.ts")).toBe("");
  });

  test("the walk keeps common lines, and the stat counts changed ones only", () => {
    expect(lineDiff("a\nb\nc", "a\nx\ny\nc")).toEqual([
      { kind: " ", text: "a" },
      { kind: "-", text: "b" },
      { kind: "+", text: "x" },
      { kind: "+", text: "y" },
      { kind: " ", text: "c" },
    ]);
    expect(diffStat("--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n+more")).toEqual({ added: 2, removed: 1 });
  });
});
