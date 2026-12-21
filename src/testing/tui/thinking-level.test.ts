import { expect, test } from "kino:test";
import { Agent } from "../../loop.ts";
import { THINKING } from "../../tui/menu-pages.ts";
import { ThinkingLevel } from "../../tui/thinking-level.ts";
import type { Provider } from "../../types.ts";

test("ThinkingLevel persists every level picked via choose or chooseByName", () => {
  const agent = new Agent({ provider: {} as Provider, model: "m", system: "", tools: [], maxTurns: 1, maxCost: 1 });
  const saved: string[] = [];
  const notes: string[] = [];
  const level = new ThinkingLevel({
    agent: () => agent,
    budgets: true,
    told: (n) => notes.push(n),
    save: (name) => saved.push(name),
  });

  const low = THINKING.find((p) => p.name === "low")!;
  level.choose(low);
  expect(level.name).toBe("low");
  expect(level.label).toBe("LOW · 2048");
  expect(saved).toEqual(["low"]);

  expect(level.chooseByName("off")).toContain("OFF");
  expect(level.name).toBe("off");
  expect(saved).toEqual(["low", "off"]);

  expect(level.chooseByName("nope")).toBe("no thinking profile nope");
  expect(saved).toEqual(["low", "off"]);
  expect(notes.length).toBe(2);
});
