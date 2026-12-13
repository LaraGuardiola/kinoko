// The engine's own tokens/s, for the status line: Strata's /metrics (JSON: live.tok_s while it
// generates, the last request's decode_tok_s when idle), or a llama.cpp Prometheus line. Polled
// only for an endpoint on this machine or the local network, every few seconds.

import { isLocal } from "../providers/openai-compat.ts";

export interface BackendStats {
  /** Tokens per second, when the engine reports one. */
  tokS?: number;
  /** Now, not the last request's average. */
  live: boolean;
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
  const res = await fetch(`${root}/metrics`, { headers: { accept: "application/json, text/plain" }, signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]) }).catch(() => undefined);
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
  // llama.cpp's Prometheus form: `llamacpp:predicted_tokens_seconds 52.3`.
  const text = await res.text().catch(() => "");
  const match = /(?:^|\n)(?:llamacpp:)?predicted_tokens_seconds\s+([\d.]+)/.exec(text);
  const value = match === null ? undefined : number(Number(match[1]));
  return value === undefined ? undefined : { tokS: value, live: true };
}

/** Asks `endpoint()` every BACKEND_STATS_MS and hands what it says to `onStats`. Returns stop. */
export function watchBackendStats(endpoint: () => string, onStats: (stats: BackendStats | undefined) => void): () => void {
  const stop = new AbortController();
  let busy = false;
  const ask = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      onStats(await readBackendStats(endpoint(), stop.signal));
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
