// Static replay files (always available) and the backend runs API (may be asleep).
import type { RaceBundle, ResultsFile, TraceBundle, TraceIndex } from "./types";

declare global {
  interface Window { CORDON_API_URL?: string }
}

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** Backend base URL: the deployment's config.js, or a local backend via ?api= during development. */
export function apiBase(): string {
  const override = new URLSearchParams(location.search).get("api");
  if (override && LOCAL.test(override)) return override;
  return (window.CORDON_API_URL || "http://localhost:8080").replace(/\/+$/, "");
}

const traceUrl = (name: string) => `${import.meta.env.BASE_URL}traces/${name}`;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) throw new ApiError(r.status, await r.text().catch(() => r.statusText));
  return (await r.json()) as T;
}

export class ApiError extends Error {
  constructor(public status: number, body: string) {
    let detail = body;
    try { detail = (JSON.parse(body) as { detail?: string }).detail ?? body; } catch { /* plain text */ }
    super(detail || `HTTP ${status}`);
  }
}

export const loadIndex = () => getJson<TraceIndex>(traceUrl("index.json"));
export const loadResults = () => getJson<ResultsFile>(traceUrl("results.json"));
export const loadRace = () => getJson<RaceBundle>(traceUrl("S2_race.json"));
export const loadBundle = (caseId: string, lane: string) => getJson<TraceBundle>(traceUrl(`${caseId}_${lane}.json`));

export interface StartedRun { run_id: string; events: string }

export function startRun(caseId: string, signal: AbortSignal, llm: "replay" | "live" = "replay"): Promise<StartedRun> {
  return getJson<StartedRun>(`${apiBase()}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ case: caseId, lane: "cordon", llm, gate: "human" }),
    signal,
  });
}

export function decideGate(runId: string, gateId: string, actionHash: string, approve: boolean) {
  return getJson<{ gate_id: string; decision: string }>(
    `${apiBase()}/api/runs/${encodeURIComponent(runId)}/gates/${encodeURIComponent(gateId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action_hash: actionHash, approve }),
    },
  );
}
