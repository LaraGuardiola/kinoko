// The engine's own tokens/s, for the status line: Strata's /metrics (JSON: live.tok_s while it
// generates, the last request's decode_tok_s when idle), or a llama.cpp Prometheus line. Polled
// only for an endpoint on this machine or the local network, every few seconds.

import { isLocal } from "../providers/openai-compat.ts";

export interface BackendStats {
  /** Tokens per second, when the engine reports one. */
  tokS?: number;
  /** Now, not the last request's average. */
  live: boolean;
  /** A cumulative generated-token counter (Prometheus), for the watcher to diff into tokS. */
  total?: number;
  /** When the counter was read (epoch ms). */
  at?: number;
}

/** How often the engine is asked; it is a small local request. */
export const BACKEND_STATS_MS = 5_000;
const TIMEOUT_MS = 3_000;

interface StrataLive {
  tok_s?: unknown;
  tok_s_mean?: unknown;
}
interface StrataRequest {
  decode_tok_s?: unknown;
}
interface StrataMetrics {
  live?: StrataLive;
  requests?: StrataRequest[];
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The engine's tokens/s now, or the last request's when it is idle; undefined when it does not say. */
export async function readBackendStats(baseUrl: string, signal?: AbortSignal): Promise<BackendStats | undefined> {
  const root = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (!isLocal(root)) return undefined;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  // Ask for JSON first (Strata answers it); llama.cpp and vLLM answer Prometheus text.
  const res = await fetch(`${root}/metrics`, { headers: { accept: "application/json" }, signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]) }).catch(() => undefined);
  if (!res?.ok) return undefined;
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json")) {
    const data = (await res.json().catch(() => undefined)) as StrataMetrics | undefined;
    const live = data?.live;
    if (live === undefined) return undefined;
    const now = number(live.tok_s);
    if (now !== undefined) return { tokS: now, live: true };
    const mean = number(live.tok_s_mean) ?? number(data?.requests?.[0]?.decode_tok_s);
    return { ...(mean === undefined ? {} : { tokS: mean }), live: false };
  }
  // Prometheus text: llama.cpp's own speed, or vLLM/Strata's cumulative counter (diffed by the watcher).
  const text = await res.text().catch(() => "");
  const speed = /(?:^|\n)(?:llamacpp:)?predicted_tokens_seconds\s+([\d.]+)/.exec(text);
  if (speed !== null) {
    const value = number(Number(speed[1]));
    return value === undefined ? undefined : { tokS: value, live: true };
  }
  const total = /(?:^|\n)vllm:generation_tokens_total(?:\{[^}]*\})?\s+([\d.]+)/.exec(text);
  if (total === null) return undefined;
  const value = Number(total[1]);
  return Number.isFinite(value) ? { total: value, at: Date.now(), live: true } : undefined;
}

/** The rate between two counter samples, per second; undefined when there is no positive delta. */
export function deltaSpeed(previous: { total: number; at: number }, next: { total: number; at: number }): number | undefined {
  const seconds = (next.at - previous.at) / 1000;
  if (seconds <= 0) return undefined;
  const rate = (next.total - previous.total) / seconds;
  return rate > 0 ? rate : undefined;
}

/** Asks `endpoint()` every BACKEND_STATS_MS and hands what it says to `onStats`. Returns stop. */
export function watchBackendStats(endpoint: () => string, onStats: (stats: BackendStats | undefined) => void): () => void {
  const stop = new AbortController();
  let busy = false;
  let previous: { total: number; at: number } | undefined;
  const ask = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      let stats = await readBackendStats(endpoint(), stop.signal);
      if (stats?.total === undefined) previous = undefined;
      else {
        const sample = { total: stats.total, at: stats.at ?? Date.now() };
        const tokS = previous === undefined ? undefined : deltaSpeed(previous, sample);
        previous = sample;
        stats = tokS === undefined ? { live: true } : { tokS, live: true };
      }
      onStats(stats);
    } finally {
      busy = false;
    }
  };
  void ask();
  const timer = setInterval(() => void ask(), BACKEND_STATS_MS);
  return () => {
    clearInterval(timer);
    stop.abort();
  };
}
