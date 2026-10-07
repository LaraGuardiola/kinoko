import { expect, test, describe, afterAll } from "bun:test";
import { rmSync } from "node:fs";
import { App } from "./app.ts";
import { Agent } from "../loop.ts";
import { Session } from "../session.ts";
import type { ProviderRequest, StreamEvent, Tool } from "../types.ts";

const ROOT = `${process.cwd()}/.tmp-tui-test-${process.pid}`;

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/**
 * A scripted provider: each turn yields the events it was given, one chunk at a time, so a test
 * can interleave keystrokes with streaming exactly like a real terminal would.
 */
function scripted(turns: StreamEvent[][], pace = 1): { provider: ProviderLike; calls: () => ProviderRequest[] } {
  const seen: ProviderRequest[] = [];
  let turn = 0;
  return {
    calls: () => seen,
    provider: {
      stream: async function* (req: ProviderRequest): AsyncIterable<StreamEvent> {
        seen.push({ ...req, messages: [...req.messages] });
        const events = turns[turn] ?? [{ type: "text", delta: "done" }, { type: "done", stop: "end" as const }];
        turn++;
        for (const ev of events) {
          if (req.signal.aborted) return;
          yield ev;
          // oxlint-disable-next-line no-await-in-loop -- the fake engine streams on purpose
          if (ev.type !== "done") await new Promise((r) => setTimeout(r, pace));
        }
      },
    },
  };
}

type ProviderLike = { stream: (req: ProviderRequest) => AsyncIterable<StreamEvent> };

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/** Waits for the agent to go idle, up to ~200ms. */
async function settle(agent: Agent): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- polling is the point
  for (let i = 0; i < 40 && agent.state === "running"; i++) await new Promise((r) => setTimeout(r, 5));
}

interface Harness {
  app: App;
  agent: Agent;
  out: string[];
  press: (chunk: string) => void;
  /** The text a user would see, with ANSI stripped. */
  screen: () => string;
  session: Session;
}

async function harness(
  turns: StreamEvent[][],
  opts: { tools?: Tool[]; model?: string; pace?: number } = {},
): Promise<Harness> {
  const out: string[] = [];
  const { provider, calls } = scripted(turns, opts.pace ?? 1);
  const session = await Session.create({ cwd: ROOT, model: opts.model ?? "test-model" });
  const agent = new Agent({
    provider: provider as never,
    model: opts.model ?? "test-model",
    system: "",
    tools: opts.tools ?? [],
    maxTurns: 10,
    maxCost: 100,
    session: session,
  });
  const app = new App({
    agent: agent,
    write: (text) => out.push(text),
    model: opts.model ?? "test-model",
    contextWindow: 1000,
    session: session,
    rebuild: () => agent,
  });
  void calls;
  return {
    app: app,
    agent: agent,
    out: out,
    // `press` mirrors the real loop: keys go in, and a held-back Esc gets its frame.
    press: (chunk: string) => {
      app.feed(chunk);
      app.pollKeys();
    },
    screen: () => out.join("").replace(ANSI, ""),
    session: session,
  };
}

const slow: Tool = {
  name: "slow",
  description: "",
  schema: {},
  readOnly: false,
  run: async (_args: unknown, ctx: { signal: AbortSignal }) => {
    await new Promise<void>((r) => setTimeout(r, 60));
    if (ctx.signal.aborted) throw new Error("Aborted by user");
    return "tool done";
  },
};

describe("TUI app with the agent", () => {
  test("1. Enter sends the prompt, Esc aborts within 100ms", async () => {
    const h = await harness(
      [
        [{ type: "text", delta: "working" }, { type: "text", delta: " on" }, { type: "text", delta: " hard" }],
        [{ type: "done", stop: "end" }],
      ],
      { pace: 40 },
    );
    h.press("hello world\r");
    expect(h.app.running).toBe(true);
    expect(h.agent.state).toBe("running");

    await new Promise((r) => setTimeout(r, 10));
    const at = performance.now();
    h.press("\x1b"); // Esc while running
    await settle(h.agent);
    expect(performance.now() - at).toBeLessThan(100);
    expect(h.agent.state).toBe("idle");
    expect(h.app.running).toBe(false);
    expect(h.app.marker).toBe("Interrupted");
  });

  test("2. a partial answer is printed above the region and kept in the editor log", async () => {
    const h = await harness([[{ type: "text", delta: "half an ans" }], [{ type: "done", stop: "end" }]], { pace: 40 });
    h.press("go\r");
    await new Promise((r) => setTimeout(r, 10));
    h.press("\x1b");
    await settle(h.agent);
    expect(h.agent.messages.some((m) => m.content === "half an ans")).toBe(true);
  });

  test("3. Enter while running steers, and it is delivered after the tool batch", async () => {
    const h = await harness(
      [
        [{ type: "tool_call", call: { id: "c1", name: "slow", args: {} } }, { type: "done", stop: "tool_use" }],
        [{ type: "text", delta: "answer with steer" }, { type: "done", stop: "end" }],
      ],
      { tools: [slow], pace: 30 },
    );
    h.press("do the thing\r");
    await new Promise((r) => setTimeout(r, 10));
    h.press("actually use rg\r"); // steer while the tool runs
    expect(h.app.queued.map((q) => q.kind)).toEqual(["steer"]);
    expect(h.app.queued[0]?.text).toBe("actually use rg");

    await settle(h.agent);
    const users = h.agent.messages.filter((m) => m.role === "user").map((m) => m.content);
    expect(users).toEqual(["do the thing", "actually use rg"]);
    // The steer landed after the tool result, not before it.
    const order = h.agent.messages.map((m) => `${m.role}:${m.content.slice(0, 12)}`);
    expect(order.indexOf("tool:tool done")).toBeLessThan(order.findIndex((l) => l.startsWith("user:actually")));
    expect(h.app.queued).toEqual([]);
  });

  test("4. Alt+Enter queues a follow-up, delivered only when the model would stop", async () => {
    const h = await harness(
      [
        [{ type: "text", delta: "first answer" }],
        [{ type: "text", delta: " second" }, { type: "done", stop: "end" }],
      ],
      { pace: 30 },
    );
    h.press("question\r");
    await new Promise((r) => setTimeout(r, 5));
    h.press("restate it"); // type it first
    h.press("\x1b\r"); // then Alt+Enter, as its own write
    expect(h.app.queued.map((q) => q.kind)).toEqual(["followUp"]);
    expect(h.app.queued[0]?.text).toBe("restate it");

    await settle(h.agent);
    const users = h.agent.messages.filter((m) => m.role === "user").map((m) => m.content);
    expect(users).toEqual(["question", "restate it"]);
    // The follow-up only produced a second turn after the first answer was complete.
    expect(h.agent.messages.filter((m) => m.role === "assistant" && m.content.includes("first answer"))).toHaveLength(1);
    expect(h.agent.messages.at(-1)?.content).toBe(" second");
  });

  test("5. queued messages come back into the editor when the run is aborted", async () => {
    const h = await harness([[{ type: "text", delta: "long think" }], [{ type: "done", stop: "end" }]], { pace: 30 });
    h.press("first\r");
    await new Promise((r) => setTimeout(r, 5));
    h.press("queued one\rqueued two\r");
    expect(h.app.queued).toHaveLength(2);
    expect(h.app.editorText).toBe("");

    h.press("\x1b");
    await settle(h.agent);

    expect(h.app.marker).toContain("queued messages are back");
    expect(h.app.editorText).toBe("queued one\nqueued two");
    expect(h.app.queued).toEqual([]);
  });

  test("6. Alt+Up pulls one queued message back while running", async () => {
    const h = await harness([[{ type: "text", delta: "x" }], [{ type: "done", stop: "end" }]], { pace: 30 });
    h.press("first\r");
    await new Promise((r) => setTimeout(r, 5));
    h.press("alpha\r");
    h.press("beta\r");
    h.press("typing something");
    h.press("\x1b[1;3A"); // Alt+Up pulls the newest queued message back
    expect(h.app.editorText).toBe("beta\ntyping something");
    expect(h.app.queued.map((q) => q.text)).toEqual(["alpha"]);
    h.press("\x1b");
    await settle(h.agent);
  });

  test("7. Ctrl-C: abort, then clear, then quit", async () => {
    const h = await harness([[{ type: "text", delta: "x" }], [{ type: "done", stop: "end" }]], { pace: 30 });
    let quit = false;
    const app = new App({
      agent: h.agent,
      write: () => undefined,
      model: "m",
      contextWindow: 100,
      onQuit: () => {
        quit = true;
      },
    });
    app.feed("go\r");
    await new Promise((r) => setTimeout(r, 5));
    app.feed("\x03"); // running -> abort
    await settle(h.agent);
    expect(h.agent.state).toBe("idle");

    app.feed("draft text"); // idle with text
    app.feed("\x03");
    expect(app.editorText).toBe("");
    app.feed("\x03"); // idle and empty -> quit
    expect(quit).toBe(true);
  });

  test("8. the status line shows the model, usage, cache and the run state", async () => {
    const h = await harness(
      [
        [
          { type: "text", delta: "hi" },
          { type: "done", stop: "end", usage: { input: 1200, output: 40, cacheRead: 300 } },
        ],
      ],
      { model: "qwen-local" },
    );
    h.press("hi\r");
    await settle(h.agent);
    const line = h.app.statusLine;
    expect(line).toContain("qwen-local");
    expect(line).toContain("1,240/1,000 tok"); // input + output
    expect(line).toContain("cache 25%");
    expect(line).toContain("IDLE");
    expect(h.screen()).toContain("IDLE");
  });

  test("9. tool blocks print above the region, and Ctrl-T expands them", async () => {
    const long = Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n");
    const h = await harness(
      [
        [{ type: "tool_call", call: { id: "c1", name: "bash", args: { cmd: "ls" } } }, { type: "done", stop: "tool_use" }],
        [{ type: "text", delta: "listed" }, { type: "done", stop: "end" }],
        [{ type: "tool_call", call: { id: "c2", name: "bash", args: { cmd: "ls" } } }, { type: "done", stop: "tool_use" }],
        [{ type: "text", delta: "listed again" }, { type: "done", stop: "end" }],
      ],
      {
        tools: [
          {
            name: "bash",
            description: "",
            schema: {},
            run: async () => long,
          },
        ],
      },
    );
    h.press("list\r");
    await settle(h.agent);
    expect(h.screen()).toContain("● bash {\"cmd\":\"ls\"}");
    expect(h.screen()).toContain("… 6 more lines (ctrl+t)");

    h.press("\x14"); // ctrl+t, then run again to see the expanded block
    h.press("list again\r");
    await settle(h.agent);
    // The second block was printed expanded; the first stays collapsed in the history above it.
    // Only the first block was collapsed, so the hint appears exactly once.
    const screen = h.screen();
    expect(screen).toContain("line 8");
    expect(screen.split("more lines (ctrl+t)")).toHaveLength(2);
  });

  test("10. an aborted tool says aborted, not a result", async () => {
    const h = await harness(
      [
        [{ type: "tool_call", call: { id: "c1", name: "slow", args: {} } }, { type: "done", stop: "tool_use" }],
        [{ type: "text", delta: "never" }, { type: "done", stop: "end" }],
      ],
      { tools: [slow], pace: 5 },
    );
    h.press("go\r");
    await new Promise((r) => setTimeout(r, 10));
    h.press("\x1b");
    await settle(h.agent);
    expect(h.screen()).toContain("aborted");
    expect(h.screen()).not.toContain("tool done");
  });

  test("11. slash commands: help, model, fork and an unknown one", async () => {
    const h = await harness([[{ type: "text", delta: "hi" }, { type: "done", stop: "end" }]]);
    h.press("hi\r");
    await settle(h.agent);

    expect(await h.app.command("/help")).toBe(true);
    expect(h.screen()).toContain("Alt+Up");
    expect(await h.app.command("/model")).toBe(true);
    expect(h.screen()).toContain("model: test-model");

    // /fork moves the head back over the newest message of the branch.
    const before = h.session.activeBranch().length;
    expect(await h.app.command("/fork")).toBe(true);
    expect(h.session.activeBranch()).toHaveLength(before - 1);
    expect(await h.app.command("/nope")).toBe(false);
  });

  test("12. a slash command typed in the editor is never sent to the model", async () => {
    const h = await harness([[{ type: "text", delta: "hi" }, { type: "done", stop: "end" }]]);
    h.press("/model\r");
    await new Promise((r) => setTimeout(r, 10));
    expect(h.screen()).toContain("model: test-model");
    expect(h.agent.messages).toHaveLength(0); // no run was started
    expect(h.app.editorText).toBe("");

    h.press("/bogus\r");
    await new Promise((r) => setTimeout(r, 10));
    expect(h.screen()).toContain("unknown command /bogus");
    expect(h.agent.messages).toHaveLength(0);
  });

  test("13. /compact is a no-op on a short history and compacts a long one", async () => {
    const small = await harness([[{ type: "text", delta: "hi" }, { type: "done", stop: "end" }]]);
    small.press("hi\r");
    await settle(small.agent);
    expect(await small.app.command("/compact")).toBe(true);
    expect(small.app.marker).toBe("nothing to compact yet");

    const big = "x".repeat(90_000); // ~22k tokens, past the verbatim tail budget
    const long = await harness([
      [{ type: "text", delta: big }, { type: "done", stop: "end" }],
      [{ type: "text", delta: "Objective: the long one" }, { type: "done", stop: "end" }],
    ]);
    long.press("go\r");
    await settle(long.agent);
    expect(await long.app.command("/compact")).toBe(true);
    expect(long.app.marker).toContain("compacted");
    // The history is now the summary plus the verbatim tail, not the whole thing.
    const summary = long.agent.messages.find((m) => m.content.includes("Objective: the long one"));
    expect(summary?.content).toStartWith("<compacted_summary>");
  });

  test("14. the user's prompt is echoed into the transcript, not just sent", async () => {
    const h = await harness([[{ type: "text", delta: "answer" }, { type: "done", stop: "end" }]]);
    h.press("why is the sky blue?\r");
    await settle(h.agent);
    // The prompt is on screen before the answer arrives, and stays in the scrollback after it.
    expect(h.screen()).toContain("why is the sky blue?");
    const screen = h.screen();
    expect(screen.indexOf("why is the sky blue?")).toBeLessThan(screen.indexOf("answer"));
  });

  test("15. thinking is shown by default and Ctrl-R hides it", async () => {
    const turns: StreamEvent[][] = [
      [{ type: "thinking", delta: "weighing the options" }, { type: "text", delta: "blue" }, { type: "done", stop: "end" }],
    ];
    const h = await harness(turns);
    expect(h.app.showThinking).toBe(true);
    h.press("hi\r");
    await settle(h.agent);
    expect(h.screen()).toContain("weighing the options");
    expect(h.screen()).toContain("·"); // dimmed, indented, never mixed into the answer
    expect(h.agent.messages.at(-1)?.thinking).toBe("weighing the options");

    h.press("\x12"); // ctrl+r
    expect(h.app.showThinking).toBe(false);
    const before = h.screen().length;
    h.press("again\r");
    await settle(h.agent);
    expect(h.screen().slice(before)).not.toContain("weighing the options");
  });

  test("16. printHistory replays the conversation, so a resumed session is not blank", async () => {
    const out: string[] = [];
    const session = await Session.create({ cwd: ROOT, model: "rpc-model" });
    const build = (): { agent: Agent; app: App } => {
      const provider = {
        stream: async function* (): AsyncIterable<StreamEvent> {
          yield { type: "thinking", delta: "hmm" };
          yield { type: "text", delta: "hello there" };
          yield { type: "done", stop: "end" };
        },
      };
      const agent = new Agent({ provider, model: "m", system: "", tools: [], maxTurns: 5, maxCost: 1, session: session });
      return { agent: agent, app: new App({ agent: agent, write: (t) => out.push(t), model: "m", contextWindow: 100, session: session }) };
    };
    const first = build();
    first.app.feed("first question");
    first.app.feed("\r");
    await settle(first.agent);
    // A restart: same session, brand new Agent and App over the same log.
    const restarted = build();
    restarted.app.printHistory();
    const screen = out.join("");
    expect(screen).toContain("first question");
    expect(screen).toContain("hello there");
    expect(screen).toContain("hmm"); // thinking replays too
  });

  test("17. the region stays pinned to the bottom of the terminal", async () => {
    const h = await harness([[{ type: "text", delta: "a" }, { type: "done", stop: "end" }]]);
    h.press("hi\r");
    await settle(h.agent);
    // With a tall terminal, the app fills down to the last row instead of leaving the input floating.
    const lines = h.screen().split("\n").filter((l) => l.trim() !== "");
    const last = lines.at(-1) ?? "";
    expect(last).toContain("tok"); // the status line is the bottom row
  });

  test("18. the editor keeps accepting keys while the model streams", async () => {
    const chunks: StreamEvent[] = [];
    for (let i = 0; i < 6; i++) chunks.push({ type: "text", delta: `chunk${i} ` });
    chunks.push({ type: "done", stop: "end" });
    const h = await harness([chunks], { pace: 20 });
    h.press("question\r");
    // Type while the answer is still arriving; nothing may be dropped or reordered.
    h.press("second line draft");
    expect(h.app.editorText).toBe("second line draft");
    await settle(h.agent);
    expect(h.app.editorText).toBe("second line draft");
    expect(h.agent.messages[0]?.content).toBe("question");
  });
});