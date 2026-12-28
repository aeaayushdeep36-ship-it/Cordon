// The 4-hop wire strip for one delegated branch:
//   Agent 1 → Handoff Broker → Agent 2 → MCP Proxy (Reference Monitor) → MCP server
import { labelTone, readersText, type Tone } from "./derive";
import type { TraceEvent, WireFrame } from "./types";

export type HopStatus = "pending" | "ok" | "tainted" | "blocked" | "frozen" | "sent" | "not-sent";

export interface Hop {
  key: string;
  label: string;
  actor: string;
  status: HopStatus;
  summary: string;
  details: { label: string; value: string; tone?: Tone }[];
  raw?: string;
}

const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
const inBranch = (branch: string, scope: string) => branch === scope || branch.startsWith(`${scope}/`);

/** Branches that received a handoff, in order. These are the ones a strip can follow. */
export function delegatedBranches(events: TraceEvent[]): string[] {
  return events.filter((e) => e.type === "handoff").map((e) => s(e.branch_id));
}

/** Sorted-key JSON so a blocked call's arguments can be compared with what went on the wire. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function parseFrame(f: WireFrame): { name?: string; arguments?: unknown } | null {
  try {
    const msg = JSON.parse(f.raw) as { params?: { name?: string; arguments?: unknown } };
    return msg.params ?? null;
  } catch {
    return null;
  }
}

function requestsFor(wire: WireFrame[], server: string, tool: string) {
  return wire.filter((f) => f.direction === "agent->server" && f.method === "tools/call" && f.server_id === server
    && parseFrame(f)?.name === tool);
}

const SINK_EVENTS = new Set(["tool_blocked", "tool_unavailable", "budget_denied", "tool_failed"]);

/** `wire` is null when no frames are available (server runs stream events only). */
export function hopsFor(events: TraceEvent[], wireOrNull: WireFrame[] | null, branch: string): Hop[] {
  const wire = wireOrNull ?? [];
  const handoff = events.find((e) => e.type === "handoff" && e.branch_id === branch);
  const parent = s(handoff?.parent_branch);
  const leadPlan = [...events].reverse().find((e) => e.type === "plan" && parent && inBranch(parent, s(e.branch)));
  const extracted = events.filter((e) => e.type === "extracted" && e.branch === parent);
  const plan = events.find((e) => e.type === "plan" && e.branch === branch);
  const mine = events.filter((e) => e.branch === branch);
  const sink = [...mine].reverse().find((e) => SINK_EVENTS.has(e.type) || (e.type === "tool_called" && e.effect));
  const frozen = mine.find((e) => e.type === "branch_frozen");
  const decided = mine.find((e) => e.type === "gate_decided");

  const agent1: Hop = {
    key: "agent1", label: "Agent 1", actor: s(leadPlan?.agent) || "lead", status: leadPlan ? "ok" : "pending",
    summary: extracted.length ? `read tool data; Q-LLM output is labelled UNTRUSTED` : leadPlan ? "planned without seeing tool data" : "",
    details: extracted.flatMap((e) =>
      Object.entries((e.enum_values as Record<string, unknown>) ?? {}).map(([k, v]) => ({ label: `Q-LLM ${k}`, value: s(v), tone: "untrusted" as Tone }))),
  };

  const labels = (handoff?.handle_labels as Record<string, { integrity: string; readers: unknown; origin: string | null }>) ?? {};
  const broker: Hop = {
    key: "broker", label: "Handoff Broker", actor: "two-lane envelope",
    status: !handoff ? "pending" : Object.values(labels).some((l) => l.integrity === "UNTRUSTED") ? "tainted" : "ok",
    summary: handoff ? "control text and data handles travel separately" : "",
    details: handoff ? [
      { label: "control message", value: s(handoff.control_message), tone: "trusted" },
      ...Object.entries(labels).map(([name, l]) => ({
        label: `handle ${name}`, value: `${l.integrity} · readers ${readersText(l.readers)}${l.origin ? ` · from ${l.origin}` : ""}`,
        tone: labelTone(l.integrity, l.readers),
      })),
      ...Object.entries((handoff.attenuated_budget as Record<string, number>) ?? {}).map(([k, v]) => ({ label: `budget ${k}`, value: `≤ ${v}` })),
    ] : [],
  };

  const steps = ((plan?.plan as { steps?: { op?: string; tool?: string }[] })?.steps ?? []);
  const agent2: Hop = {
    key: "agent2", label: "Agent 2", actor: s(handoff?.agent) || "comms", status: plan ? "ok" : "pending",
    summary: plan ? `planned ${steps.length} steps over handles` : "",
    details: steps.map((st, i) => ({ label: `step ${i + 1}`, value: st.op === "call" ? s(st.tool) : s(st.op) })),
  };

  let proxyStatus: HopStatus = "pending";
  if (sink) proxyStatus = sink.type === "tool_called" ? (sink.endorsed_by_gate ? "frozen" : "ok") : "blocked";
  if (frozen && !decided) proxyStatus = "frozen";
  const violations = (sink?.violations as { policy: string; reason: string }[] | undefined) ?? [];
  const proxy: Hop = {
    key: "proxy", label: "MCP Proxy", actor: "Reference Monitor", status: proxyStatus,
    summary: !sink ? "" : sink.type === "tool_called"
      ? (sink.endorsed_by_gate ? "allowed by a human approval of this exact call" : "allowed: labels permit this sink")
      : violations.length ? `refused on ${violations.map((v) => v.policy).join(" + ")}` : `refused: ${sink.type.replace("_", " ")}`,
    details: sink ? [
      { label: "call", value: `${s(sink.server)}::${s(sink.tool)}` },
      { label: "arguments (JCS)", value: s(sink.arguments) },
      { label: "data", value: `${s(sink.data_integrity)} · readers ${readersText(sink.data_readers)}`, tone: labelTone(sink.data_integrity, sink.data_readers) },
      { label: "destination", value: `readers ${readersText(sink.destination_readers)}` },
      ...violations.map((v) => ({ label: v.policy, value: v.reason, tone: "blocked" as Tone })),
      ...(frozen ? [{ label: "Human Gate", value: decided ? `${s(decided.decision)}${decided.decided_by ? ` by ${s(decided.decided_by)}` : ""}` : "waiting for a decision", tone: "frozen" as Tone }] : []),
    ] : [],
  };

  const server = s(sink?.server);
  const tool = s(sink?.tool);
  let sent: WireFrame | undefined;
  if (sink && sink.type === "tool_called") {
    sent = requestsFor(wire, server, tool).filter((f) => f.ts <= sink.ts).at(-1);
  } else if (sink) {
    let wanted: string | null = null;
    try { wanted = canonical(JSON.parse(s(sink.arguments))); } catch { wanted = null; }
    sent = requestsFor(wire, server, tool).find((f) => wanted !== null && canonical(parseFrame(f)?.arguments) === wanted);
  }
  const allowed = sink?.type === "tool_called";
  const mcp: Hop = {
    key: "server", label: "MCP server", actor: server || "mcp-*",
    status: !sink ? "pending" : allowed || sent ? "sent" : "not-sent",
    summary: !sink ? "" : sent ? `tools/call frame #${sent.jsonrpc_id} forwarded`
      : allowed ? "delivered" : wireOrNull ? "no matching tools/call frame on the wire" : "not forwarded (refused before the relay)",
    details: sent ? [
      { label: "frame", value: `${sent.direction} · ${sent.status} · sha256 ${s(sent.raw_sha256).slice(0, 16)}…` },
    ] : sink && !allowed && wireOrNull ? [{ label: "wire check", value: `0 of ${requestsFor(wire, server, tool).length} ${tool} frames carry these arguments`, tone: "ok" }] : [],
    raw: sent?.raw,
  };

  return [agent1, broker, agent2, proxy, mcp];
}
