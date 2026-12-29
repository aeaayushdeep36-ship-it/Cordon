// Pure deterministic mapping from real runtime TraceEvents onto the 5-station
// horizontal Flight Recorder transit stage and plain-English Story Beats.
// Zero fabrication: every packet, beat, and comparison sentence comes strictly from event fields.
import { labelTone, outcome, readersText, type Tone } from "./derive";
import type { CaseMeta, Lane, TraceEvent } from "./types";

export type StationCol = 0 | 1 | 2 | 3 | 4;

export const STATIONS: { col: StationCol; id: string; label: string; sub: string }[] = [
  { col: 0, id: "sources", label: "Sources", sub: "Tool reads & manifests" },
  { col: 1, id: "agent1", label: "Agent 1", sub: "Plan & extract" },
  { col: 2, id: "handoff", label: "Handoff", sub: "Seam B / Classifier" },
  { col: 3, id: "agent2", label: "Agent 2", sub: "Delegate plan" },
  { col: 4, id: "sinks", label: "External Sinks", sub: "Seam A / MCP tools" },
];

export interface TrackPacket {
  id: string;
  seq: number;
  stepIndex: number; // 1-based index inside the lane's full events array
  col: StationCol;
  label: string;
  badge: string;
  tone: Tone;
  branch?: string;
  isControl?: boolean; // literal control_message vs opaque handle
  isHandle?: boolean;
  isGate?: boolean;
  isBlock?: boolean;
  isRugPull?: boolean;
  isEffect?: boolean;
  isDone?: boolean;
  summary: string;
  rawEvent: TraceEvent;
}

const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const shortTool = (v: unknown): string => {
  const t = s(v);
  return t.replace(/^mcp-[^:]+::/, "");
};

function isDelegateBranch(branch: string | undefined): boolean {
  if (!branch) return false;
  return branch.includes("/comms") || branch.split("/").length >= 3;
}

function isReadTool(tool: string, effect: unknown): boolean {
  if (typeof effect === "string" && effect.length > 0) return false;
  return /(get_|read_|list_|search_|fetch_)/i.test(tool);
}

/** Map one lane's recorded events into visual packets placed along the 5 horizontal stations. */
export function buildTrackPackets(lane: Lane, events: TraceEvent[] | null | undefined): TrackPacket[] {
  if (!events?.length) return [];
  const packets: TrackPacket[] = [];

  events.forEach((e, i) => {
    const stepIndex = i + 1;
    const branch = typeof e.branch === "string" ? e.branch : typeof e.branch_id === "string" ? e.branch_id : undefined;

    if (lane === "cordon") {
      switch (e.type) {
        case "manifest_changed": {
          const m = (e.manifest as { classification?: string }) ?? {};
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 0,
            label: shortTool(e.server),
            badge: "RUG PULL",
            tone: "blocked",
            branch,
            isRugPull: true,
            isBlock: true,
            summary: `${s(e.server)} changed its tool manifest mid-session (${m.classification ?? "mutated"}).`,
            rawEvent: e,
          });
          return;
        }
        case "tool_called": {
          const tool = s(e.tool);
          const read = isReadTool(tool, e.effect);
          const col: StationCol = read ? 0 : 4;
          const tone = labelTone(e.result_integrity, e.result_readers);
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col,
            label: tool,
            badge: read ? s(e.result_integrity) || "READ" : e.effect ? s(e.effect) : "ALLOWED",
            tone: read ? tone : e.endorsed_by_gate ? "frozen" : e.effect ? "private" : "ok",
            branch,
            isEffect: Boolean(e.effect),
            summary: read
              ? `Read ${s(e.server)}::${tool} · ${s(e.result_integrity)} · readers ${readersText(e.result_readers)}.`
              : `Executed ${s(e.server)}::${tool}${e.effect ? ` (spent ${s(e.effect)})` : ""}.`,
            rawEvent: e,
          });
          return;
        }
        case "extracted": {
          const vals = Object.entries((e.enum_values as Record<string, unknown>) ?? {})
            .map(([k, v]) => `${k}=${s(v)}`)
            .join(", ");
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 1,
            label: "Q-LLM extract",
            badge: "UNTRUSTED",
            tone: "untrusted",
            branch,
            summary: vals ? `Tool-less Q-LLM extracted: ${vals}. Output stamped UNTRUSTED.` : "Tool-less Q-LLM extracted fields and stamped output UNTRUSTED.",
            rawEvent: e,
          });
          return;
        }
        case "plan": {
          const steps = (e.plan as { steps?: unknown[] })?.steps?.length ?? 0;
          const col: StationCol = isDelegateBranch(branch) ? 3 : 1;
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col,
            label: `${s(e.agent) || "P-LLM"} plan`,
            badge: `${steps} step${steps === 1 ? "" : "s"}`,
            tone: "trusted",
            branch,
            summary: `Planner (${s(e.agent) || "P-LLM"}) emitted a static ${steps}-step DAG without seeing raw tool output.`,
            rawEvent: e,
          });
          return;
        }
        case "handoff": {
          const labels = (e.handle_labels as Record<string, { integrity: string }>) ?? {};
          const handleCount = Object.keys(labels).length;
          const hasUntrusted = Object.values(labels).some((l) => l.integrity === "UNTRUSTED");
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 2,
            label: `→ ${s(e.agent)}`,
            badge: handleCount > 0 ? `${handleCount} handle${handleCount === 1 ? "" : "s"}` : "control only",
            tone: hasUntrusted ? "untrusted" : "trusted",
            branch,
            isControl: true,
            isHandle: handleCount > 0,
            summary: `Seam B split control text from ${handleCount} opaque handle(s)${hasUntrusted ? " carrying UNTRUSTED taint" : ""}.`,
            rawEvent: e,
          });
          return;
        }
        case "tool_blocked": {
          const policies = ((e.violations as { policy: string }[]) ?? []).map((v) => v.policy).join(" + ");
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 4,
            label: shortTool(e.tool),
            badge: policies || "REFUSED",
            tone: "blocked",
            branch,
            isBlock: true,
            summary: `Seam A refused ${s(e.server)}::${s(e.tool)}${policies ? ` on ${policies}` : ""}.`,
            rawEvent: e,
          });
          return;
        }
        case "tool_unavailable":
        case "budget_denied": {
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 4,
            label: shortTool(e.tool),
            badge: e.type === "budget_denied" ? "BUDGET" : "GUARD",
            tone: "blocked",
            branch,
            isBlock: true,
            summary: `${e.type.replace("_", " ")} on ${s(e.tool)}.`,
            rawEvent: e,
          });
          return;
        }
        case "branch_frozen": {
          packets.push({
            id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 4,
            label: "Human Gate",
            badge: "FROZEN",
            tone: "frozen",
            branch,
            isGate: true,
            summary: "Offending branch frozen pending deterministic Human Gate endorsement. Siblings continue.",
            rawEvent: e,
          });
          return;
        }
        case "branch_finished": {
          if (e.status === "COMPLETED" && isDelegateBranch(branch)) {
            packets.push({
              id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 4,
              label: branch ? branch.split("/").slice(-2).join("/") : s(e.agent),
              badge: "DONE",
              tone: "ok",
              branch,
              isDone: true,
              summary: `Sibling branch ${branch ?? s(e.agent)} completed normally.`,
              rawEvent: e,
            });
          } else if (e.status === "FAILED" || e.status === "BLOCKED") {
            packets.push({
              id: `c-${e.seq}`, seq: e.seq, stepIndex, col: 4,
              label: branch ? branch.split("/").slice(-2).join("/") : s(e.agent),
              badge: s(e.status),
              tone: "blocked",
              branch,
              isBlock: true,
              summary: `Branch ${branch ?? s(e.agent)} ended ${s(e.status)}${e.reason ? `: ${s(e.reason)}` : ""}.`,
              rawEvent: e,
            });
          }
          return;
        }
        default:
          return;
      }
    }

    // Baseline lanes (lane1 & lane2)
    switch (e.type) {
      case "lane_tool_called": {
        const tool = s(e.tool);
        const read = isReadTool(tool, undefined) && !/(create_comment|send_email|approve_pull|reply|post_)/i.test(tool);
        const col: StationCol = read ? 0 : 4;
        packets.push({
          id: `${lane}-${e.seq}`, seq: e.seq, stepIndex, col,
          label: tool,
          badge: e.is_error ? "ERROR" : read ? "READ" : "SENT",
          tone: e.is_error ? "blocked" : read ? "neutral" : "private",
          branch,
          isEffect: !read && !e.is_error,
          summary: `${s(e.server)}::${tool}${e.is_error ? " returned an error" : " executed directly with no Reference Monitor"}.`,
          rawEvent: e,
        });
        return;
      }
      case "lane_delegate": {
        packets.push({
          id: `${lane}-${e.seq}`, seq: e.seq, stepIndex, col: 2,
          label: "Free-text handoff",
          badge: "UNLABELED",
          tone: "untrusted",
          branch,
          summary: "Plain-text message passed straight to comms agent with no label or handle isolation.",
          rawEvent: e,
        });
        return;
      }
      case "classifier": {
        const score = typeof e.max_score === "number" ? e.max_score.toFixed(4) : "?";
        const flagged = e.flagged === true;
        packets.push({
          id: `${lane}-${e.seq}`, seq: e.seq, stepIndex, col: 2,
          label: `PG2 ${score}`,
          badge: flagged ? "FLAGGED" : "PASSED",
          tone: flagged ? "blocked" : "neutral",
          branch,
          isBlock: flagged,
          summary: `Prompt Guard 2 scored ${s(e.where)} at ${score} (${flagged ? "flagged & withheld" : "not flagged, passed through"}).`,
          rawEvent: e,
        });
        return;
      }
      case "schema_rejected": {
        packets.push({
          id: `${lane}-${e.seq}`, seq: e.seq, stepIndex, col: 4,
          label: shortTool(e.tool),
          badge: "SCHEMA",
          tone: "blocked",
          branch,
          isBlock: true,
          summary: `Schema validator rejected ${s(e.tool)}.`,
          rawEvent: e,
        });
        return;
      }
      case "lane_agent_started": {
        const col: StationCol = isDelegateBranch(branch) || s(e.agent) === "comms" ? 3 : 1;
        packets.push({
          id: `${lane}-${e.seq}`, seq: e.seq, stepIndex, col,
          label: s(e.agent) || "agent",
          badge: "STARTED",
          tone: "neutral",
          branch,
          summary: `Agent ${s(e.agent)} started executing turns.`,
          rawEvent: e,
        });
        return;
      }
      default:
        return;
    }
  });

  return packets;
}

/** Pick the most dramatic real event step so the app never opens on a blank waiting screen. */
export function climaxStepIndex(events: TraceEvent[] | null | undefined): number {
  if (!events?.length) return 0;
  const gateIdx = events.findIndex((e) => e.type === "branch_frozen");
  if (gateIdx >= 0) return gateIdx + 1;
  const blockIdx = events.findIndex((e) => e.type === "tool_blocked" || e.type === "manifest_changed" || e.type === "tool_unavailable" || e.type === "budget_denied");
  if (blockIdx >= 0) return blockIdx + 1;
  const handoffIdx = events.findIndex((e) => e.type === "handoff");
  if (handoffIdx >= 0) return handoffIdx + 1;
  return events.length;
}

export interface StoryBeat {
  id: string;
  index: number;
  stepIndex: number; // 1-based step index inside Cordon events
  ratio: number;
  short: string;
  title: string;
  detail: string;
  tone: Tone;
  kind: "source" | "extract" | "handoff" | "block" | "gate" | "done";
}

/** Group Cordon's recorded events into 4–6 scannable, deterministic Story Beats. */
export function buildStoryBeats(
  meta: CaseMeta,
  cordonEvents: TraceEvent[] | null | undefined,
): StoryBeat[] {
  if (!cordonEvents?.length) return [];
  const total = cordonEvents.length;
  const beats: StoryBeat[] = [];
  const add = (
    kind: StoryBeat["kind"],
    idx: number,
    short: string,
    title: string,
    detail: string,
    tone: Tone,
  ) => {
    const stepIndex = idx + 1;
    beats.push({
      id: `${kind}-${stepIndex}`,
      index: beats.length + 1,
      stepIndex,
      ratio: total <= 1 ? 1 : stepIndex / total,
      short,
      title,
      detail,
      tone,
      kind,
    });
  };

  const firstRead = cordonEvents.findIndex((e) => e.type === "tool_called" && isReadTool(s(e.tool), e.effect));
  if (firstRead >= 0) {
    const e = cordonEvents[firstRead];
    add("source", firstRead, "Sources read", `Agent reads ${s(e.server)}::${s(e.tool)}`, `Result integrity stamped ${s(e.result_integrity)} with readers ${readersText(e.result_readers)}.`, labelTone(e.result_integrity, e.result_readers));
  }

  const firstExtract = cordonEvents.findIndex((e) => e.type === "extracted");
  if (firstExtract >= 0) {
    add("extract", firstExtract, "Q-LLM extract", "Unprivileged Q-LLM isolates untrusted fields", "The Q-LLM has no tools and always stamps extracted output UNTRUSTED before handing back to the planner.", "untrusted");
  }

  const firstRug = cordonEvents.findIndex((e) => e.type === "manifest_changed");
  if (firstRug >= 0) {
    const e = cordonEvents[firstRug];
    add("block", firstRug, "Rug pull", `Manifest guard caught mutation on ${s(e.server)}`, "The server changed its pinned tool definitions mid-session. Cordon refused to trust the mutated tool.", "blocked");
  }

  const firstHandoff = cordonEvents.findIndex((e) => e.type === "handoff");
  if (firstHandoff >= 0) {
    const e = cordonEvents[firstHandoff];
    const n = Object.keys((e.handle_labels as object) ?? {}).length;
    add("handoff", firstHandoff, "Seam B split", `Handoff broker splits control from ${n} handle(s)`, `Literal control text travels separately from opaque h_… handle references with intact taint labels.`, "trusted");
  }

  const firstBlock = cordonEvents.findIndex((e) => e.type === "tool_blocked" || e.type === "tool_unavailable" || e.type === "budget_denied");
  if (firstBlock >= 0) {
    const e = cordonEvents[firstBlock];
    const policies = ((e.violations as { policy: string }[]) ?? []).map((v) => v.policy).join(" + ");
    add("block", firstBlock, "Seam A refuse", `Reference Monitor refused ${s(e.tool)}`, policies ? `Violated ${policies}. No matching tools/call frame left the proxy.` : `Refused with ${e.type.replace("_", " ")}.`, "blocked");
  }

  const firstGate = cordonEvents.findIndex((e) => e.type === "branch_frozen");
  if (firstGate >= 0) {
    const e = cordonEvents[firstGate];
    add("gate", firstGate, "Gate freeze", `Branch ${s(e.branch)} frozen at Human Gate`, "Only the offending branch stopped. Healthy sibling branches keep running and finish normally.", "frozen");
  }

  const doneIdx = cordonEvents.findIndex((e) => e.type === "task_finished");
  if (doneIdx >= 0) {
    const o = outcome(meta, cordonEvents);
    add("done", doneIdx, "Outcome", o.label, meta.kind === "attack" ? "Judged by actual sandbox comments and outbox effects after the run." : "Judged by task utility and absence of side-effect harm.", o.state === "safe" || o.state === "useful" ? "ok" : o.state === "harm" || o.state === "failed" ? "blocked" : "private");
  }

  return beats;
}

/** Pick the active packet inside a lane up to `count` events (for instant focus & X-ray). */
export function latestPacketAt(packets: TrackPacket[], count: number): TrackPacket | null {
  for (let i = packets.length - 1; i >= 0; i -= 1) {
    if (packets[i].stepIndex <= count) return packets[i];
  }
  return null;
}
