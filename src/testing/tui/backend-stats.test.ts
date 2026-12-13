import { afterAll, expect, test } from "bun:test";
import { deltaSpeed, readBackendStats } from "../../tui/backend-stats.ts";
import { statusLine } from "../../tui/view.ts";

let mode: "json" | "prom" = "json";
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname !== "/metrics") return new Response("not found", { status: 404 });
    if (mode === "prom") return new Response("llamacpp:predicted_tokens_seconds 52.3\n", { headers: { "content-type": "text/plain" } });
    return Response.json({ live: { tok_s: 50.4, tok_s_mean: null }, requests: [{ decode_tok_s: 49.1 }] });
  },
});
afterAll(() => server.stop(true));

const base = `http://127.0.0.1:${server.port}/v1`;

test("Strata's live tok_s, then the mean or the last request's when idle", async () => {
  expect(await readBackendStats(base)).toEqual({ tokS: 50.4, live: true });
  mode = "prom";
  expect(await readBackendStats(base)).toEqual({ tokS: 52.3, live: true });
  mode = "json";
});

test("Strata idle: tok_s null falls back to the mean, then to the last request", async () => {
  const idle = Bun.serve({ port: 0, fetch: () => Response.json({ live: { tok_s: null, tok_s_mean: 44.2 }, requests: [] }) });
  expect(await readBackendStats(`http://127.0.0.1:${idle.port}/v1`)).toEqual({ tokS: 44.2, live: false });
  idle.stop(true);
  const last = Bun.serve({ port: 0, fetch: () => Response.json({ live: { tok_s: null, tok_s_mean: null }, requests: [{ decode_tok_s: 48.7 }] }) });
  expect(await readBackendStats(`http://127.0.0.1:${last.port}/v1`)).toEqual({ tokS: 48.7, live: false });
  last.stop(true);
});

test("a vLLM/Strata Prometheus counter is read, and its delta becomes a rate", async () => {
  const prom = Bun.serve({ port: 0, fetch: () => new Response('vllm:generation_tokens_total{model_name="m"} 100\n', { headers: { "content-type": "text/plain" } }) });
  expect((await readBackendStats(`http://127.0.0.1:${prom.port}/v1`))?.total).toBe(100);
  prom.stop(true);
  expect(deltaSpeed({ total: 100, at: 1_000 }, { total: 350, at: 6_000 })).toBe(50);
  expect(deltaSpeed({ total: 350, at: 6_000 }, { total: 350, at: 11_000 })).toBeUndefined();
});

test("a cloud endpoint is never asked; an endpoint without metrics says nothing", async () => {
  expect(await readBackendStats("https://api.openai.com/v1")).toBeUndefined();
  expect(await readBackendStats(`http://127.0.0.1:${server.port}/nothing`)).toBeUndefined();
});

test("the status line shows a live speed, a last-request speed, or nothing", () => {
  const parts = { running: false, model: "m", tokens: { context: 0, input: 0, cacheRead: 0, output: 0 }, contextWindow: 1000, cost: 0 };
  expect(statusLine({ ...parts, backend: { tokS: 50.4, live: true } })).toContain("⚡ 50.4 tok/s");
  expect(statusLine({ ...parts, backend: { tokS: 50.4, live: false } })).toContain("~ 50.4 tok/s");
  expect(statusLine({ ...parts, backend: { live: false } })).not.toContain("tok/s");
});
