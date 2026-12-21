import { describe, expect, test } from "kino:test";
import { renderMarkdown, setFenceRenderers } from "../../tui/markdown.ts";
import { highlightLine, SYNTAX } from "../../tui/highlight.ts";
import { copyFor, languageName } from "../../tui/code.ts";
import { visibleLength } from "../../tui/style.ts";

const ESC = String.fromCharCode(27);
const strip = (text: string): string => text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, "g"), "");
const plain = (text: string, width = 80): string => renderMarkdown(text, { color: false, width });
const rows = (text: string, width = 40): string[] => renderMarkdown(text, { width }).split("\n");
/** A stand-in inline math renderer: marks what it drew, gives up on "bad". */
const inlineMath = (source: string): string[] | undefined => (source === "bad" ? undefined : [`m<${source}>`]);

describe("markdown: inline", () => {
  test("bold, italic, strike and inline code drop their markers", () => {
    expect(plain("a **bold** *it* _also_ ~~gone~~ `code` here")).toBe("a bold it also gone code here");
    expect(renderMarkdown("**b**")).toBe("\x1b[1mb\x1b[0m");
  });

  test("spans nest: code inside bold keeps the bold after it", () => {
    const out = renderMarkdown("**`plan` tool**");
    expect(strip(out)).toBe("plan tool");
    // After the code span resets, bold is re-opened for " tool".
    expect(out).toContain("\x1b[0m\x1b[1m tool");
  });

  test("snake_case names and lone markers are left alone; escapes print the character", () => {
    expect(plain("call my_var_name now")).toBe("call my_var_name now");
    expect(plain("a **dangling and `open")).toBe("a **dangling and `open");
    expect(plain("2 \\* 3 = 6")).toBe("2 * 3 = 6");
  });

  test("links show their text, then the url", () => {
    expect(plain("see [the docs](https://x.dev) now")).toBe("see the docs (https://x.dev) now");
  });
});

describe("markdown: blocks", () => {
  test("headings lose their hashes; h1 is amanita red, h2 cream", () => {
    expect(plain("# Title\n## Sub\n### Small")).toBe("Title\nSub\nSmall");
    expect(renderMarkdown("# T")).toContain("\x1b[38;2;232;36;36m");
    expect(renderMarkdown("## T")).toContain("\x1b[38;2;238;222;186m");
  });

  test("bullets, numbers and task boxes; wrapped items hang under their text", () => {
    expect(plain("- one\n* two\n  - nested\n1. first\n- [ ] todo\n- [x] done")).toBe(
      "• one\n• two\n  • nested\n1. first\n☐ todo\n☑ done",
    );
    expect(plain("- alpha beta gamma delta", 13)).toBe("• alpha beta\n  gamma delta");
  });

  test("quotes get a bar on every row, rules span the width", () => {
    expect(plain("> quoted words here", 12)).toBe("│ quoted\n│ words here");
    expect(plain("---", 10)).toBe("─".repeat(10));
  });

  test("paragraphs wrap by word, never mid-word", () => {
    expect(plain("the quick brown fox jumps", 10)).toBe("the quick\nbrown fox\njumps");
  });
});

describe("markdown: tables", () => {
  const table = ["| Name | Size |", "| :--- | ---: |", "| **a** | 1 |", "| bb | 22 |"].join("\n");

  test("a box-drawn grid with inline styles and alignment", () => {
    expect(plain(table)).toBe(
      ["┌──────┬──────┐", "│ Name │ Size │", "├──────┼──────┤", "│ a    │    1 │", "│ bb   │   22 │", "└──────┴──────┘"].join("\n"),
    );
  });

  test("a table wider than the terminal shrinks and wraps its cells, every row the same width", () => {
    const wide = ["| key | description |", "| --- | --- |", `| x | ${"word ".repeat(20).trim()} |`].join("\n");
    const out = rows(wide, 30);
    for (const row of out) expect(visibleLength(row)).toBe(visibleLength(out[0] ?? ""));
    expect(visibleLength(out[0] ?? "")).toBeLessThanOrEqual(30);
    expect(out.length).toBeGreaterThan(6);
  });
});

describe("markdown: code blocks", () => {
  const code = ["intro", "```ts", "const a = 1; // one", "function f() { return \"s\"; }", "```", "after"].join("\n");

  test("an editor pane: language label, no line numbers, a two-column margin, every row the full width", () => {
    const out = rows(code, 40);
    expect(out[0]).toBe("intro");
    expect(out.at(-1)).toBe("after");
    const pane = out.slice(1, -1);
    for (const row of pane) expect(visibleLength(row)).toBe(40);
    // A padding row, then the full language name top right and the copy mark, two columns in from the edge.
    expect(strip(pane[0] ?? "").trim()).toBe("");
    expect(strip(pane[1] ?? "")).toMatch(/ {20,}TypeScript ⧉ $/);
    expect(strip(pane[2] ?? "")).toStartWith("  const a = 1;");
    expect(strip(pane[3] ?? "")).toStartWith("  function f()");
    // The panel background is never cut mid-row by a full reset.
    for (const row of pane) expect(row.slice(0, -4)).not.toMatch(new RegExp(`${ESC}\\[0m(?!${ESC}\\[48)`));
  });

  test("code is coloured but never inline-formatted", () => {
    const out = renderMarkdown("```js\nconst a = **b**;\n```", { width: 40 });
    expect(strip(out)).toContain("const a = **b**;");
    expect(out).toContain(`${SYNTAX.keyword}const`);
  });

  test("a run with no break opportunity is cut by column, the rest hanging two columns in", () => {
    const out = rows(`\`\`\`\n${"x".repeat(50)}\n\`\`\``, 30);
    expect(out).toHaveLength(5); // top padding, label row, two cut rows, bottom padding
    for (const row of out) expect(visibleLength(row)).toBe(30);
    expect(strip(out[2] ?? "")).toStartWith("  xxx");
    expect(strip(out[3] ?? "")).toStartWith("    xxx");
  });

  test("long lines soft-wrap at token boundaries, hanging under their own indentation", () => {
    const line = '  const errors = messages.filter(m => m.role === "tool").some(m => m.text.startsWith("E"));';
    const out = rows(`\`\`\`ts\n${line}\n\`\`\``, 62).map(strip);
    expect(out[2]?.trimEnd()).toBe('    const errors = messages.filter(m => m.role === "tool")');
    // The continuation hangs two columns past the line's indentation and starts at the dot.
    expect(out[3]).toStartWith("      .some(m => m.text");
    for (const row of out) expect(row.length).toBe(62);
  });

  test("language labels are full names", () => {
    expect(languageName("ts")).toBe("TypeScript");
    expect(languageName("py")).toBe("Python");
    expect(languageName("sh")).toBe("Shell");
    expect(languageName("elixir")).toBe("Elixir");
  });

  test("a fence still streaming (no closing line) renders what has arrived", () => {
    const out = rows("```py\ndef f():", 30);
    expect(strip(out[2] ?? "")).toStartWith("  def f():");
  });
});

describe("syntax highlighting", () => {
  test("keywords, strings, numbers, comments, calls and types", () => {
    const { text } = highlightLine('const x: Foo = bar(42, "s"); // note', "ts");
    expect(text).toContain(`${SYNTAX.keyword}const`);
    expect(text).toContain(`${SYNTAX.type}Foo`);
    expect(text).toContain(`${SYNTAX.fn}bar`);
    expect(text).toContain(`${SYNTAX.number}42`);
    expect(text).toContain(`${SYNTAX.string}"s"`);
    expect(text).toContain(`${SYNTAX.comment}// note`);
    expect(strip(text)).toBe('const x: Foo = bar(42, "s"); // note');
  });

  test("lowercase built-in types are types too", () => {
    const { text } = highlightLine("function f(a: string, n: number): boolean {}", "ts");
    for (const type of ["string", "number", "boolean"]) expect(text).toContain(`${SYNTAX.type}${type}`);
    expect(highlightLine("let x: i32 = 0;", "rust").text).toContain(`${SYNTAX.type}i32`);
    expect(highlightLine("def f(a: int) -> str:", "py").text).toContain(`${SYNTAX.type}str`);
  });

  test("a block comment carries over to the next line", () => {
    const first = highlightLine("a /* open", "c");
    expect(first.state.inBlock).toBe(true);
    const second = highlightLine("still */ b", "c", first.state);
    expect(second.text).toStartWith(`${SYNTAX.comment}still */`);
    expect(second.state.inBlock).toBe(false);
  });

  test("json keys, shell variables and comments, python, diff", () => {
    expect(highlightLine('{"name": "x"}', "json").text).toContain(`${SYNTAX.property}"name"`);
    const sh = highlightLine("echo $HOME # hi", "bash").text;
    expect(sh).toContain(`${SYNTAX.variable}$HOME`);
    expect(sh).toContain(`${SYNTAX.comment}# hi`);
    expect(highlightLine("url#anchor", "sh").text).not.toContain(SYNTAX.comment);
    expect(highlightLine("def f(): pass", "python").text).toContain(`${SYNTAX.keyword}def`);
    expect(highlightLine("+added", "diff").text).toBe(`${SYNTAX.added}+added\x1b[39m`);
  });

  test("interpolations are code: ${expr} in template literals, $VAR in shell double quotes", () => {
    const { text } = highlightLine("`a ${count} b ${x.f()}`", "ts");
    expect(text).toContain(`${SYNTAX.interp}\${`);
    expect(text).toContain(`${SYNTAX.plain}count`);
    expect(text).toContain(`${SYNTAX.fn}f`);
    expect(text).toContain(`${SYNTAX.string} b `);
    expect(strip(text)).toBe("`a ${count} b ${x.f()}`");
    expect(highlightLine('echo "at $HOME now"', "sh").text).toContain(`${SYNTAX.variable}$HOME`);
    expect(highlightLine("'no $HOME here'", "sh").text).not.toContain(SYNTAX.variable);
  });

  test("an unknown language is plain text", () => {
    expect(strip(highlightLine("whatever **x**", "nope").text)).toBe("whatever **x**");
  });
});

describe("markdown: fences an extension draws", () => {
  test("a closed fence is drawn by its renderer, in the panel; an open one stays source", () => {
    const calls: string[] = [];
    const draw = (source: string, width: number): string[] => {
      calls.push(source);
      return [`drawn ${width}`];
    };
    setFenceRenderers((lang) => (lang === "mermaid" ? draw : undefined));
    try {
      const closed = strip(renderMarkdown("```mermaid\ngraph TD\n```", { width: 40 }));
      expect(closed).toContain("Mermaid");
      expect(closed).toContain("drawn 37");
      expect(strip(renderMarkdown("```mermaid\ngraph TD", { width: 40 }))).toContain("graph TD"); // still streaming
      renderMarkdown("```mermaid\ngraph TD\n```", { width: 40 });
      expect(calls).toEqual(["graph TD"]); // drawn once, then remembered
    } finally {
      setFenceRenderers(() => undefined);
    }
  });

  test("math: $$ and \\[ blocks go to the math renderer, $…$ and \\(…\\) inline to math-inline; money stays", () => {
    const seen: string[] = [];
    const block = (source: string): string[] => (seen.push(source), [`BLOCK<${source}>`]);
    setFenceRenderers((lang) => (lang === "math" ? block : lang === "math-inline" ? inlineMath : undefined));
    try {
      // A formula as LaTeX sets it: centred, no code panel; the Math label and its ⧉ above, on the right.
      const [labelRow, formulaRow] = strip(renderMarkdown("$$x^2$$", { width: 40 })).split("\n");
      expect(labelRow).toBe(`${" ".repeat(33)}Math ⧉`);
      expect(formulaRow).toBe(`${" ".repeat(15)}BLOCK<x^2>`);
      // A click on that ⧉ copies the TeX: the rows under it are the formula's.
      expect(copyFor([formulaRow!])).toBe("x^2");
      expect(strip(renderMarkdown("$$\n\\frac{a}{b}\n$$", { width: 40 }))).toContain("BLOCK<\\frac{a}{b}>");
      expect(strip(renderMarkdown("\\[\na = b\n\\]", { width: 40 }))).toContain("BLOCK<a = b>");
      expect(strip(renderMarkdown("$$\nx = 1", { width: 40 }))).not.toContain("BLOCK"); // still streaming
      expect(seen).toEqual(["x^2", "\\frac{a}{b}", "a = b"]);
      // A math fence is a formula too: its label is the first row (a panel has a padding row above it).
      expect(strip(renderMarkdown("```math\nx\n```", { width: 40 })).split("\n")[0]).toContain("Math ⧉");
      expect(copyFor([`${" ".repeat(15)}BLOCK<x>`])).toBe("x");
      expect(strip(renderMarkdown("area $\\pi r^2$ and \\(e^x\\)"))).toBe("area m<\\pi r^2> and m<e^x>");
      expect(strip(renderMarkdown("costs $5 and $10 today"))).toBe("costs $5 and $10 today");
      expect(strip(renderMarkdown("a \\$ sign, $ alone"))).toBe("a $ sign, $ alone");
      expect(strip(renderMarkdown("left $bad$ as it is"))).toBe("left $bad$ as it is"); // the renderer gave up
      expect(strip(renderMarkdown("`$x$` in code"))).toBe("$x$ in code");
    } finally {
      setFenceRenderers(() => undefined);
    }
    // No math extension: nothing changes.
    expect(strip(renderMarkdown("area $\\pi r^2$"))).toBe("area $\\pi r^2$");
    expect(strip(renderMarkdown("$$x^2$$"))).toBe("$$x^2$$");
  });

  test("a renderer that gives up, throws or draws too wide leaves the source", () => {
    const answers: Record<string, () => string[] | undefined> = {
      none: () => undefined,
      boom: () => {
        throw new Error("x");
      },
      wide: () => ["x".repeat(100)],
    };
    setFenceRenderers((lang) => answers[lang]);
    try {
      for (const lang of Object.keys(answers)) expect(strip(renderMarkdown(`\`\`\`${lang}\nsource here\n\`\`\``, { width: 40 }))).toContain("source here");
    } finally {
      setFenceRenderers(() => undefined);
    }
  });
});

describe("markdown: markup and boxes", () => {
  test("Vue, Svelte, HTML: tags and attributes coloured, the script as JavaScript, comments dim", () => {
    const tag = highlightLine('<button @click="go" :disabled="busy">', "vue").text;
    expect(tag).toContain(`${SYNTAX.keyword}button`);
    expect(tag).toContain(`${SYNTAX.property}@click`);
    expect(tag).toContain(`${SYNTAX.property}:disabled`);
    expect(tag).toContain(`${SYNTAX.string}"go"`); // a value, not a key, even before :disabled
    expect(highlightLine("const a = useCounter()", "svelte").text).toContain(`${SYNTAX.keyword}const`);
    expect(highlightLine("<!-- note -->", "html").text).toContain(SYNTAX.comment);
    expect(languageName("vue")).toBe("Vue");
  });

  test("a box drawn in text is not a directory tree: no tree label, no comment italics", () => {
    const box = ["```", "┌────────────┐", "│  TITLE     │", "├────────────┤", "│ <script>   │", "├────────────┤", "└────────────┘", "```"].join("\n");
    const out = strip(renderMarkdown(box, { width: 40 }));
    expect(out).not.toContain("Tree");
    expect(renderMarkdown(box, { width: 40 })).not.toContain(`${ESC}[3m`);
  });
});

describe("markdown: the copy mark", () => {
  test("the rows under a block's label find its code; a longer block beats one its rows begin like", () => {
    const short = renderMarkdown("```ts\nconst a = 1;\n```", { width: 40 }).split("\n");
    const long = renderMarkdown("```ts\nconst a = 1;\nconst b = 2;\n```", { width: 40 }).split("\n");
    // On screen: the rows printed under the label, with the renderer's margin and whatever follows.
    expect(copyFor(short.slice(2).map((r) => ` ${r}`).concat([" next paragraph"]))).toBe("const a = 1;");
    expect(copyFor(long.slice(2).map((r) => ` ${r}`))).toBe("const a = 1;\nconst b = 2;");
    expect(copyFor([" nothing drawn like this"])).toBeUndefined();
  });
});
