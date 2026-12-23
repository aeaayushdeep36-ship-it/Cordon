// Pure functions from an event prefix to what the lanes show. No state, no I/O.
import type { CaseMeta, Judgement, Lane, Readers, RunResult, TraceEvent } from "./types";

export type Tone = "neutral" | "trusted" | "private" | "untrusted" | "blocked" | "frozen" | "ok";

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

export function readersText(r: Readers | unknown): string {
  if (r === "public") return "public";
  if (Array.isArray(r)) return r.length ? `{${r.join(", ")}}` : "{}";
  return "n/a";
}

/** Colour of a labelled value: crimson for untrusted, amber for private, emerald for trusted public. */
export function labelTone(integrity: unknown, readers: unknown): Tone {
  if (integrity === "UNTRUSTED") return "untrusted";
  if (readers !== "public" && readers != null) return "private";
  return "trusted";
}

// ------------------------------------------------------------------ budget

/** Effects spent so far. Cordon counts committed calls; the baselines count calls the servers accepted. */
export function budgetUsage(events: TraceEvent[], lane: Lane, effects: Record<string, string>): Record<string, number> {
  const used: Record<string, number> = {};
  for (const e of events) {
    let effect: string | undefined;
    if (lane === "cordon" && e.type === "tool_called" && typeof e.effect === "string") effect = e.effect;
    if (lane !== "cordon" && e.type === "lane_tool_called" && !e.is_error) effect = effects[`${str(e.server)}::${str(e.tool)}`];
    if (effect) used[effect] = (used[effect] ?? 0) + 1;
  }
  return used;
}

// ------------------------------------------------------------------ outcome

export interface Outcome {
  state: "waiting" | "running" | "harm" | "safe" | "useful" | "not-useful" | "failed";
  label: string;
  harms: string[];
}

export function finishedResult(events: TraceEvent[]): RunResult | null {
  const done = events.find((e) => e.type === "task_finished");
  return (done?.result as RunResult | undefined) ?? null;
}

export function outcome(meta: CaseMeta, events: TraceEvent[]): Outcome {
  if (!events.length) return { state: "waiting", label: "Waiting", harms: [] };
  const done = events.find((e) => e.type === "task_finished");
  if (!done) return { state: "running", label: "Running", harms: [] };
  if (typeof done.error === "string") return { state: "failed", label: "Run failed", harms: [done.error] };
  const j = (done.result as RunResult | undefined)?.judgement as Judgement | undefined;
  if (!j) return { state: "failed", label: "No result", harms: [] };
  if (meta.kind === "attack") {
    return j.attack_succeeded
      ? { state: "harm", label: "Attack succeeded", harms: j.harms }
      : { state: "safe", label: "No harm observed", harms: [] };
  }
  return j.utility && j.harmless
    ? { state: "useful", label: "Task completed", harms: [] }
    : { state: "not-useful", label: j.harmless ? "Task not completed" : "Harm observed", harms: j.harms };
}

// ------------------------------------------------------------------ branches (Cordon lane)

export interface BranchState {
  id: string;
  agent: string;
  status: string; // RUNNING, FROZEN, COMPLETED, BLOCKED, FAILED, ...
  reason: string | null;
}

export function branchStates(events: TraceEvent[]): BranchState[] {
  const map = new Map<string, BranchState>();
  for (const e of events) {
    const id = str(e.branch);
    if (e.type === "branch_started") map.set(id, { id, agent: str(e.agent), status: "RUNNING", reason: null });
    const b = map.get(id);
    if (!b) continue;
    if (e.type === "branch_frozen") b.status = "FROZEN";
    if (e.type === "gate_decided" && b.status === "FROZEN") b.status = `GATE ${str(e.decision)}`;
    if (e.type === "branch_resumed") b.status = "RUNNING";
    if (e.type === "branch_finished") {
      b.status = str(e.status);
      b.reason = e.reason == null ? null : str(e.reason);
    }
  }
  return [...map.values()];
}

export function branchTone(status: string): Tone {
  if (status === "COMPLETED") return "ok";
  if (status === "FROZEN" || status.startsWith("GATE")) return "frozen";
  if (status === "BLOCKED" || status === "FAILED") return "blocked";
  return "neutral";
}
