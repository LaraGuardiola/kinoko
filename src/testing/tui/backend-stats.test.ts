import { afterAll, expect, test } from "kino:test";
import { BACKEND_STATS_MS, deltaSpeed, readBackendStats, watchBackendStats } from "../../tui/backend-stats.ts";
import type { BackendStats } from "../../tui/backend-stats.ts";
import { statusLine } from "../../tui/view.ts";

let mode: "json" | "prom" = "json";
const server = Kino.serve({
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

function waitUntil(check: () => boolean, ms = 1_500): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      if (check()) resolve();
      else if (Date.now() - started > ms) reject(new Error("timed out waiting for backend stats"));
      else setTimeout(tick, 5);
    };
    tick();
  });
}

test("the watcher polls once a second", () => {
  expect(BACKEND_STATS_MS).toBe(1_000);
});

test("Strata's live tok_s, then the mean or the last request's when idle", async () => {
  expect(await readBackendStats(base)).toEqual({ tokS: 50.4, live: true });
  mode = "prom";
  expect(await readBackendStats(base)).toEqual({ tokS: 52.3, live: true });
  mode = "json";
});

test("Strata idle: tok_s null falls back to the mean, then to the last request", async () => {
  const idle = Kino.serve({ port: 0, fetch: () => Response.json({ live: { tok_s: null, tok_s_mean: 44.2 }, requests: [] }) });
  expect(await readBackendStats(`http://127.0.0.1:${idle.port}/v1`)).toEqual({ tokS: 44.2, live: false });
  idle.stop(true);
  const last = Kino.serve({ port: 0, fetch: () => Response.json({ live: { tok_s: null, tok_s_mean: null }, requests: [{ decode_tok_s: 48.7 }] }) });
  expect(await readBackendStats(`http://127.0.0.1:${last.port}/v1`)).toEqual({ tokS: 48.7, live: false });
  last.stop(true);
});

test("a vLLM/Strata or llama.cpp Prometheus counter is read, and its delta becomes a rate", async () => {
  const prom = Kino.serve({ port: 0, fetch: () => new Response('vllm:generation_tokens_total{model_name="m"} 100\n', { headers: { "content-type": "text/plain" } }) });
  expect((await readBackendStats(`http://127.0.0.1:${prom.port}/v1`))?.total).toBe(100);
  prom.stop(true);
  const llama = Kino.serve({
    port: 0,
    fetch: () => new Response("llamacpp:predicted_tokens_total 250\nllamacpp:predicted_tokens_seconds 52.3\n", { headers: { "content-type": "text/plain" } }),
  });
  const read = await readBackendStats(`http://127.0.0.1:${llama.port}/v1`);
  expect(read?.total).toBe(250);
  expect(read?.tokS).toBe(52.3);
  llama.stop(true);
  expect(deltaSpeed({ total: 100, at: 1_000 }, { total: 350, at: 6_000 })).toBe(50);
  expect(deltaSpeed({ total: 350, at: 6_000 }, { total: 350, at: 11_000 })).toBeUndefined();
});

test("the watcher follows live speed, marks the last rate idle, and clears on endpoint change or failure", async () => {
  let total = 100;
  let frozen = false;
  const counter = Kino.serve({
    port: 0,
    fetch() {
      if (!frozen) total += 100;
      return new Response(`llamacpp:predicted_tokens_total ${total}\nllamacpp:predicted_tokens_seconds 52.3\n`, { headers: { "content-type": "text/plain" } });
    },
  });
  let live: number | null = 70;
  let fail = false;
  const json = Kino.serve({
    port: 0,
    fetch() {
      if (fail) return new Response("down", { status: 500 });
      return Response.json({ live: { tok_s: live, tok_s_mean: null }, requests: [{ decode_tok_s: 66 }] });
    },
  });
  let current = `http://127.0.0.1:${counter.port}/v1`;
  const seen: Array<BackendStats | undefined> = [];
  const stop = watchBackendStats(() => current, (stats) => seen.push(stats), 15);
  try {
    await waitUntil(() => seen.some((s) => s?.live === true && s.tokS !== undefined));
    const rate = seen.find((s) => s?.live === true)?.tokS;
    expect(rate).toBeGreaterThan(0);
    frozen = true;
    await waitUntil(() => seen.at(-1)?.live === false && seen.at(-1)?.tokS === rate);
    expect(seen.at(-1)).toEqual({ tokS: rate, live: false });

    const switchedAt = seen.length;
    current = `http://127.0.0.1:${json.port}/v1`;
    await waitUntil(() => seen.at(-1)?.live === true && seen.at(-1)?.tokS === 70);
    expect(seen.slice(switchedAt).some((s) => s === undefined)).toBe(true);

    live = null;
    await waitUntil(() => seen.at(-1)?.live === false && seen.at(-1)?.tokS === 66);
    expect(seen.at(-1)).toEqual({ tokS: 66, live: false });

    fail = true;
    await waitUntil(() => seen.at(-1) === undefined);
    expect(seen.at(-1)).toBeUndefined();
  } finally {
    stop();
    counter.stop(true);
    json.stop(true);
  }
});

test("a cloud endpoint is never asked; an endpoint without metrics says nothing", async () => {
  expect(await readBackendStats("https://api.openai.com/v1")).toBeUndefined();
  expect(await readBackendStats(`http://127.0.0.1:${server.port}/nothing`)).toBeUndefined();
});

test("the status line shows a live speed, a last-request speed, or nothing", () => {
  const parts = { running: false, model: "m", tokens: { context: 0, input: 0, cacheRead: 0, output: 0 }, contextWindow: 1000, cost: 0 };
  expect(statusLine({ ...parts, backend: { tokS: 50.4, live: true } })).toContain("🍄 50.4 tok/s");
  expect(statusLine({ ...parts, backend: { tokS: 50.4, live: false } })).toContain("~ 50.4 tok/s");
  expect(statusLine({ ...parts, backend: { live: false } })).not.toContain("tok/s");
});
