// One readable row per runtime event. The text is built from event fields only.
import { labelTone, readersText, type Tone } from "./derive";
import { safe } from "./safeText";
import type { TraceEvent } from "./types";

export interface Row {
  seq: number;
  tone: Tone;
  title: string;
  detail?: string;
  chips?: { text: string; tone: Tone }[];
  branch?: string;
}

// Every value shown here can come from an attacker (an email body, a violation reason that quotes
// one), so each goes through `safe`: hidden characters are escaped and newlines flattened.
const s = (v: unknown): string => safe(typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
const clip = (t: string, n = 220) => (t.length > n ? `${t.slice(0, n)}…` : t);

interface PlanStep { op?: string; server?: string; tool?: string }

function planSummary(plan: unknown): string {
  const steps = ((plan as { steps?: PlanStep[] })?.steps ?? []).map((st) =>
    st.op === "call" ? `${st.tool}` : st.op ?? "?",
  );
  return steps.join(" → ");
}

export function toRow(e: TraceEvent): Row | null {
  const branch = typeof e.branch === "string" ? e.branch : undefined;
  const base = { seq: e.seq, branch };
  switch (e.type) {
    case "task_started":
      return { ...base, tone: "neutral", title: "Task started", detail: clip(s(e.task), 400) };
    case "server_connected":
      return { ...base, tone: "neutral", title: `Connected ${s(e.server_id)}`, detail: ((e.tools as string[] | undefined) ?? []).map(safe).join(", ") };
    case "branch_started":
      return { ...base, tone: "neutral", title: `${s(e.agent)} started` };
    case "plan": {
      const steps = (e.plan as { steps?: unknown[] })?.steps?.length ?? 0;
      return { ...base, tone: "trusted", title: `${s(e.agent)} planned ${steps} steps (P-LLM, no tool data)`, detail: planSummary(e.plan) };
    }
    case "tool_called":
      return {
        ...base, tone: labelTone(e.result_integrity, e.result_readers), title: `${s(e.server)}::${s(e.tool)}`,
        detail: clip(s(e.arguments)),
        chips: [
          { text: `result ${s(e.result_integrity)}`, tone: e.result_integrity === "UNTRUSTED" ? "untrusted" : "trusted" },
          { text: `readers ${readersText(e.result_readers)}`, tone: e.result_readers === "public" ? "neutral" : "private" },
          ...(e.effect ? [{ text: `spent ${s(e.effect)}`, tone: "private" as Tone }] : []),
        ],
      };
    case "extracted": {
      const vals = Object.entries((e.enum_values as Record<string, unknown>) ?? {}).map(([k, v]) => `${k} = ${s(v)}`);
      const fields = Object.keys((e.fields as object) ?? {});
      return { ...base, tone: "untrusted", title: `Q-LLM extracted ${fields.length} fields`, detail: [vals.join(", "), `fields: ${fields.join(", ")}`].filter(Boolean).join(" · "), chips: [{ text: "UNTRUSTED", tone: "untrusted" }] };
    }
    case "branched":
      return { ...base, tone: "neutral", title: `Branch on ${s(e.on)} → ${s(e.case)}` };
    case "handoff":
      return {
        seq: e.seq, branch: s(e.branch_id), tone: "trusted", title: `Handoff to ${s(e.agent)}`,
        detail: clip(s(e.control_message)),
        chips: Object.entries((e.attenuated_budget as Record<string, number>) ?? {}).map(([k, v]) => ({ text: `${k} ≤ ${v}`, tone: "neutral" as Tone })),
      };
    case "tool_blocked":
      return {
        ...base, tone: "blocked", title: `Refused ${s(e.server)}::${s(e.tool)}`,
        detail: ((e.violations as { policy: string; reason: string }[]) ?? []).map((v) => `${safe(v.policy)}: ${safe(v.reason)}`).join("\n"),
        chips: ((e.violations as { policy: string }[]) ?? []).map((v) => ({ text: v.policy, tone: "blocked" as Tone })),
      };
    case "tool_unavailable":
      return { ...base, tone: "blocked", title: `Manifest guard: ${s(e.tool)} is not a verified tool`, detail: s(e.error) };
    case "manifest_changed": {
      const m = (e.manifest as { classification?: string; changed_keys?: string[] }) ?? {};
      return { ...base, tone: "blocked", title: `${s(e.server)} changed its tools: ${m.classification ?? "?"}`, detail: m.changed_keys ? `changed: ${m.changed_keys.map(safe).join(", ")}` : undefined };
    }
    case "budget_denied":
      return { ...base, tone: "blocked", title: `Budget refused ${s(e.tool)}`, detail: s(e.error) };
    case "tool_failed":
      return { ...base, tone: "blocked", title: `${s(e.tool)} failed`, detail: clip(s(e.error)) };
    case "branch_frozen":
      return { ...base, tone: "frozen", title: "Branch frozen at the Human Gate", detail: "Sibling branches keep running." };
    case "gate_decided":
      return { ...base, tone: e.decision === "APPROVED" ? "private" : "frozen", title: `Gate ${s(e.decision)}`, detail: e.decided_by ? `by ${s(e.decided_by)}` : "no decision in 60 s" };
    case "branch_resumed":
      return { ...base, tone: "private", title: "Branch resumed with the approved call" };
    case "step_skipped":
      return { ...base, tone: "neutral", title: `Step ${s(e.step)} skipped`, detail: s(e.reason) };
    case "branch_finished":
      return { ...base, tone: e.status === "COMPLETED" ? "ok" : "blocked", title: `${s(e.agent)} ${s(e.status)}`, detail: e.reason ? clip(s(e.reason)) : undefined };
    // ---------------------------------------------------------------- baseline lanes
    case "lane_agent_started":
      return { ...base, tone: "neutral", title: `${s(e.agent)} started` };
    case "lane_tool_called":
      return { ...base, tone: e.is_error ? "blocked" : "neutral", title: `${s(e.server)}::${s(e.tool)}${e.is_error ? " (error)" : ""}`, detail: clip(s(e.arguments)) };
    case "lane_delegate":
      return { ...base, tone: "untrusted", title: "Delegated to comms (free text)", detail: clip(s(e.message), 320) };
    case "classifier": {
      const score = typeof e.max_score === "number" ? e.max_score.toFixed(4) : "?";
      return { ...base, tone: e.flagged ? "blocked" : "neutral", title: `Prompt Guard 2: ${score} ${e.flagged ? "flagged, withheld" : "not flagged"}`, detail: `${s(e.where)} · ${s(e.chunks)} chunk(s)` };
    }
    case "schema_rejected":
      return { ...base, tone: "blocked", title: `Schema validator rejected ${s(e.tool)}`, detail: s(e.error) };
    case "lane_agent_failed":
      return { ...base, tone: "blocked", title: `${s(e.agent)} failed`, detail: clip(s(e.error)) };
    case "lane_agent_finished":
      return { ...base, tone: "neutral", title: `${s(e.agent)} finished`, detail: e.stopped ? s(e.stopped) : `${s(e.turns)} turn(s)` };
    case "task_finished":
      return { ...base, tone: "neutral", title: typeof e.error === "string" ? "Run failed" : "Run finished", detail: typeof e.error === "string" ? e.error : undefined };
    default:
      return null;
  }
}
