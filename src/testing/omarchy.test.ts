import { expect, test, describe, afterAll } from "kino:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishOmarchyUsage } from "../omarchy.ts";
import { KINOKO_ICON_SVG } from "../omarchy-icon.ts";

const ROOTS: string[] = [];
afterAll(() => {
  for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
});

function freshHome(withOmarchy = true): string {
  const home = mkdtempSync(join(tmpdir(), "kinoko-omarchy-"));
  ROOTS.push(home);
  mkdirSync(join(home, ".kinoko", "sessions", "project"), { recursive: true });
  if (withOmarchy) mkdirSync(join(home, ".local/state/omarchy/agents/usage"), { recursive: true });
  return home;
}

function recordPath(home: string): string {
  return join(home, ".local/state/omarchy/agents/usage/kinoko.json");
}

function sessionLine(home: string, id: string, records: object[]): string {
  const path = join(home, ".kinoko", "sessions", "project", `${id}.jsonl`);
  writeFileSync(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  return path;
}

const at = (h: number, m = 0): number => new Date(2026, 11, 14, h, m, 0).getTime();
const yesterday = (h: number): number => new Date(2026, 11, 13, h, 0, 0).getTime();

describe("Omarchy agents record", () => {
  test("publishes tokens by day and model, with online API savings", async () => {
    const home = freshHome();
    const now = at(20);
    sessionLine(home, "s1", [
      { type: "session", meta: { id: "s1", created: yesterday(10), cwd: "/p", model: "qwen4-35b-a3b" } },
      { type: "message", at: yesterday(11), message: { id: "u1", role: "user", content: "hola" } },
      {
        type: "message",
        at: yesterday(11),
        message: {
          id: "a1",
          role: "assistant",
          content: "hi",
          usage: { input: 400_000, output: 50_000, cacheRead: 100_000 },
        },
      },
      { type: "model", model: "qwen4-swift-q4ks", baseUrl: "http://127.0.0.1:8085/v1" },
      {
        type: "message",
        at: at(12),
        message: {
          id: "a2",
          role: "assistant",
          content: "today",
          usage: { input: 1_000_000, output: 200_000, cacheRead: 700_000 },
        },
      },
      { type: "message", at: at(12), message: { id: "t1", role: "tool", content: "ok", toolCallId: "x" } },
    ]);

    await publishOmarchyUsage(home, now);
    const record = JSON.parse(readFileSync(recordPath(home), "utf8"));

    expect(record).toMatchObject({
      schemaVersion: 1,
      id: "kinoko",
      name: "Kinoko",
      ready: true,
      hasLocalStats: true,
      hasPromptStats: true,
      tierLabel: "Local · Qwen4 35B",
      todayPrompts: 1,
      todaySessions: 1,
      todayTotalTokens: 1_200_000,
      todayTokensByModel: { "qwen4-swift-q4ks": 1_200_000 },
      totalPrompts: 2,
      totalSessions: 1,
      activeDays: 2,
      activeDates: ["2026-12-13", "2026-12-14"],
      limits: [],
    });
    expect(record.modelUsage).toEqual({
      "qwen4-35b-a3b": { inputTokens: 300_000, outputTokens: 50_000, cacheReadInputTokens: 100_000, cacheCreationInputTokens: 0 },
      "qwen4-swift-q4ks": { inputTokens: 300_000, outputTokens: 200_000, cacheReadInputTokens: 700_000, cacheCreationInputTokens: 0 },
    });
    const recent = new Map(record.recentDays.map((d: { date: string; messageCount: number }) => [d.date, d.messageCount]));
    expect(recent.get("2026-12-13")).toBe(450_000);
    expect(recent.get("2026-12-14")).toBe(1_200_000);
    expect(record.recentDays).toHaveLength(7);
    // 300k fresh input + 200k output + 700k cache read at Qwen4 35B API rates.
    expect(record.savings.savedTodayUsd).toBeCloseTo(0.0921, 4);
    expect(record.savings.savedUsd).toBeGreaterThan(record.savings.savedTodayUsd);
    expect(record.savings).toMatchObject({ model: "qwen4-35b-a3b", currency: "USD" });
  });

  test("older sessions without timestamps fall back to the session creation day", async () => {
    const home = freshHome();
    const created = at(9);
    sessionLine(home, "s2", [
      { type: "session", meta: { id: "s2", created, cwd: "/p", model: "/models/Qwen3.6-35B.gguf" } },
      {
        type: "message",
        message: { id: "a1", role: "assistant", content: "old", usage: { input: 10_000, output: 2_000 } },
      },
    ]);
    await publishOmarchyUsage(home, at(20));
    const record = JSON.parse(readFileSync(recordPath(home), "utf8"));
    expect(record.todayPrompts).toBe(1);
    expect(Object.keys(record.modelUsage)).toEqual(["Qwen3.6-35B"]);
  });

  test("does nothing when Omarchy is not installed", async () => {
    const home = freshHome(false);
    sessionLine(home, "s3", [
      { type: "session", meta: { id: "s3", created: at(9), cwd: "/p", model: "m" } },
      { type: "message", at: at(9), message: { id: "a", role: "assistant", content: "x", usage: { input: 5, output: 2 } } },
    ]);
    await publishOmarchyUsage(home, at(20));
    expect(() => readFileSync(recordPath(home), "utf8")).toThrow();
  });

  test("the next publish picks up an appended reply without rescanning old files", async () => {
    const home = freshHome();
    const path = sessionLine(home, "s4", [
      { type: "session", meta: { id: "s4", created: at(9), cwd: "/p", model: "qwen4-35b-a3b" } },
      { type: "message", at: at(9), message: { id: "a1", role: "assistant", content: "one", usage: { input: 1000, output: 100 } } },
    ]);
    await publishOmarchyUsage(home, at(10));
    expect(JSON.parse(readFileSync(recordPath(home), "utf8")).totalPrompts).toBe(1);

    writeFileSync(
      path,
      `${readFileSync(path, "utf8")}${JSON.stringify({
        type: "message",
        at: at(11),
        message: { id: "a2", role: "assistant", content: "two", usage: { input: 2000, output: 300 } },
      })}\n`,
    );
    await publishOmarchyUsage(home, at(12));
    const record = JSON.parse(readFileSync(recordPath(home), "utf8"));
    expect(record.totalPrompts).toBe(2);
    expect(record.todayPrompts).toBe(2);
    expect(record.todayTotalTokens).toBe(3400);
  });

  test("places kinoko.svg into an existing cloned omarchy.agents plugin on publish", async () => {
    const home = freshHome();
    const pluginDir = join(home, ".config", "omarchy", "plugins", "enterprise.agents");
    mkdirSync(join(pluginDir, "assets"), { recursive: true });
    writeFileSync(
      join(pluginDir, "manifest.json"),
      JSON.stringify({ id: "enterprise.agents", omarchy: { clonedFrom: "omarchy.agents" } }),
    );
    await publishOmarchyUsage(home, at(12));
    expect(readFileSync(join(pluginDir, "assets", "kinoko.svg"), "utf8")).toBe(KINOKO_ICON_SVG);
  });
});
