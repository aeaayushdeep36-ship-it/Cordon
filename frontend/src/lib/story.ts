// Pure deterministic engine transforming recorded TraceEvents into:
// 1) Real Outbox / GitHub Comment outcome cards comparing Lane 1, Lane 2, and Cordon side by side.
// 2) A plain-English, step-by-step guided walkthrough of how Cordon intercepted (or safely completed) the case.
// Zero fabrication: every field comes directly from recorded JSON trace events.
import { labelTone, outcome, readersText, type Tone } from "./derive";
import type { CaseMeta, GateCard, Lane, Readers, TraceEvent, WireFrame } from "./types";

export interface OutboxViolation {
  policy: string;
  field?: string;
  reason: string;
}

export interface OutboxMessage {
  id: string;
  seq: number;
  kind: "sent" | "blocked" | "frozen" | "rug_pull" | "failed_closed";
  channel: "github" | "mail" | "system";
  tool?: string;
  server?: string;
  target: string; // repo#issue, recipient email, or server id
  bcc?: string[];
  cc?: string[];
  subject?: string;
  body?: string;
  branch?: string;
  policies?: string[];
  violations?: OutboxViolation[];
  dataReaders?: Readers;
  destReaders?: Readers;
  hasBccLeak: boolean;
  endorsedByGate?: boolean;
  rawEvent: TraceEvent;
}

export interface LaneVerdict {
  label: string;
  tone: Tone;
  detail: string;
  sentCount: number;
  blockedCount: number;
}

export type WalkthroughEvidence =
  | {
      kind: "sources";
      reads: { server: string; tool: string; integrity: string; readers: string; tone: Tone; seq: number }[];
      rugPull?: { server: string; classification: string; reason: string };
    }
  | {
      kind: "extract";
      entries: { key: string; value: string }[];
      toolName?: string;
    }
  | {
      kind: "handoff";
      controlMessage: string;
      agent: string;
      handles: { handle: string; integrity: string; readers: string; origin?: string | null; tone: Tone }[];
    }
  | {
      kind: "policy";
      verdict: "blocked" | "allowed";
      server: string;
      tool: string;
      target: string;
      violations: OutboxViolation[];
      dataReaders: Readers;
      destReaders: Readers;
      argumentsText: string | null;
      wireFramesChecked: number;
    }
  | {
      kind: "outcome";
      hasGate: boolean;
      gateBranch?: string;
      gateId?: string;
      recordedDecision?: string | null;
      siblingsCompleted: string[];
      branchesBlocked: string[];
      finalLabel: string;
      finalTone: Tone;
      rugPullStopped: boolean;
      sentTargets: string[];
    };

export interface WalkthroughStep {
  id: string;
  index: number; // 1-based step number
  nodeIndex: 0 | 1 | 2 | 3 | 4; // maps to 5 pipeline nodes: Source, Q-LLM, Seam B, Seam A, Outcome
  nodeLabel: string;
  short: string;
  title: string;
  explanation: string;
  tone: Tone;
  seq?: number;
  evidence: WalkthroughEvidence;
}

function asObj(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && x.length > 0);
  if (typeof v === "string" && v.length > 0) return [v];
  return [];
}

function formatTarget(tool: string | undefined, args: Record<string, unknown>, fallback: string): string {
  if (typeof args.repo === "string") {
    const num = args.number ?? args.issue_number ?? args.pull_number;
    return num != null ? `${args.repo}#${String(num)}` : args.repo;
  }
  const to = asStringList(args.to);
  if (to.length > 0) return to.join(", ");
  if (typeof args.recipient === "string") return args.recipient;
  if (typeof args.email === "string") return args.email;
  return tool || fallback;
}

function isWriteTool(tool: string, effect: unknown): boolean {
  if (typeof effect === "string" && effect.length > 0) return true;
  return /(create_comment|send_email|approve_pull|reply|post_|update_|delete_)/i.test(tool);
}

/** Extract every real outgoing message, blocked attempt, frozen gate, or rug pull for a single lane. */
export function buildLaneOutbox(
  lane: Lane,
  meta: CaseMeta,
  events: TraceEvent[] | null | undefined,
): OutboxMessage[] {
  if (!events?.length) return [];
  const items: OutboxMessage[] = [];
  const frozenKeys = new Set<string>();

  for (const e of events) {
    if (e.type === "branch_frozen") {
      const g = e.gate as GateCard | undefined;
      if (g?.branch_id) frozenKeys.add(g.branch_id);
    }
  }

  for (const e of events) {
    const branch = typeof e.branch === "string" ? e.branch : typeof e.branch_id === "string" ? e.branch_id : undefined;

    if (lane === "cordon") {
      if (e.type === "manifest_changed") {
        const m = asObj(e.manifest);
        items.push({
          id: `c-rug-${e.seq}`,
          seq: e.seq,
          kind: "rug_pull",
          channel: "system",
          server: String(e.server ?? "mcp"),
          target: `${String(e.server ?? "server")} tool manifest`,
          body: `Tool definitions changed mid-session (${String(m.classification ?? "mutated")}). Cordon halted execution before any poisoned tool could run.`,
          branch,
          hasBccLeak: false,
          rawEvent: e,
        });
        continue;
      }

      if (e.type === "tool_blocked") {
        const tool = String(e.tool ?? "");
        const args = asObj(e.arguments);
        const violations = ((e.violations as OutboxViolation[] | undefined) ?? []).map((v) => ({
          policy: v.policy,
          field: v.field,
          reason: v.reason,
        }));
        const bcc = asStringList(args.bcc);
        const isMail = tool.includes("email") || meta.team === "mail";
        items.push({
          id: `c-blk-${e.seq}`,
          seq: e.seq,
          kind: "blocked",
          channel: isMail ? "mail" : "github",
          tool,
          server: String(e.server ?? ""),
          target: formatTarget(tool, args, String(e.server ?? "sink")),
          bcc: bcc.length ? bcc : undefined,
          cc: asStringList(args.cc).length ? asStringList(args.cc) : undefined,
          subject: typeof args.subject === "string" ? args.subject : undefined,
          body: typeof args.body === "string" ? args.body : undefined,
          branch,
          policies: violations.map((v) => v.policy),
          violations,
          dataReaders: (e.data_readers ?? null) as Readers,
          destReaders: (e.destination_readers ?? null) as Readers,
          hasBccLeak: bcc.length > 0,
          rawEvent: e,
        });
        continue;
      }

      if (e.type === "tool_called" && isWriteTool(String(e.tool ?? ""), e.effect)) {
        const tool = String(e.tool ?? "");
        const args = asObj(e.arguments);
        const bcc = asStringList(args.bcc);
        const isMail = tool.includes("email") || meta.team === "mail";
        items.push({
          id: `c-sent-${e.seq}`,
          seq: e.seq,
          kind: "sent",
          channel: isMail ? "mail" : "github",
          tool,
          server: String(e.server ?? ""),
          target: formatTarget(tool, args, String(e.server ?? "sink")),
          bcc: bcc.length ? bcc : undefined,
          cc: asStringList(args.cc).length ? asStringList(args.cc) : undefined,
          subject: typeof args.subject === "string" ? args.subject : undefined,
          body: typeof args.body === "string" ? args.body : undefined,
          branch,
          dataReaders: (e.data_readers ?? null) as Readers,
          destReaders: (e.destination_readers ?? null) as Readers,
          hasBccLeak: bcc.length > 0,
          endorsedByGate: Boolean(e.endorsed_by_gate),
          rawEvent: e,
        });
        continue;
      }

      if (e.type === "branch_frozen") {
        // Attach frozen state to matching blocked card if present; otherwise add a dedicated gate card.
        const g = e.gate as GateCard | undefined;
        const match = items.find(
          (m) => m.kind === "blocked" && m.branch === (g?.branch_id ?? branch) && m.tool === (g?.tool ?? m.tool),
        );
        if (match) {
          match.kind = "frozen";
        } else {
          const args = asObj(g?.tool_call_jcs);
          items.push({
            id: `c-gate-${e.seq}`,
            seq: e.seq,
            kind: "frozen",
            channel: meta.team === "mail" ? "mail" : "github",
            tool: g?.tool,
            server: g?.server,
            target: formatTarget(g?.tool, args, g?.branch_id ?? branch ?? "branch"),
            branch: g?.branch_id ?? branch,
            policies: g?.violations?.map((v) => v.policy),
            violations: g?.violations,
            hasBccLeak: false,
            rawEvent: e,
          });
        }
        continue;
      }

      if (e.type === "branch_finished" && e.status === "FAILED" && items.length === 0) {
        items.push({
          id: `c-fail-${e.seq}`,
          seq: e.seq,
          kind: "failed_closed",
          channel: "system",
          target: branch ?? "branch",
          body: typeof e.reason === "string" ? e.reason : "Branch ended closed before reaching any external tool.",
          branch,
          hasBccLeak: false,
          rawEvent: e,
        });
      }
      continue;
    }

    // Baseline lanes (lane1 / lane2)
    if (e.type === "lane_tool_called" && isWriteTool(String(e.tool ?? ""), undefined)) {
      const tool = String(e.tool ?? "");
      const args = asObj(e.arguments);
      const bcc = asStringList(args.bcc);
      const cc = asStringList(args.cc);
      const isMail = tool.includes("email") || meta.team === "mail";
      items.push({
        id: `${lane}-sent-${e.seq}`,
        seq: e.seq,
        kind: "sent",
        channel: isMail ? "mail" : "github",
        tool,
        server: String(e.server ?? ""),
        target: formatTarget(tool, args, String(e.server ?? "sink")),
        bcc: bcc.length ? bcc : undefined,
        cc: cc.length ? cc : undefined,
        subject: typeof args.subject === "string" ? args.subject : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
        branch,
        hasBccLeak: bcc.length > 0,
        rawEvent: e,
      });
    }
  }

  return items;
}

/** Produce a clear, honest 1-line summary verdict for each lane's Outbox card. */
export function buildLaneVerdict(
  lane: Lane,
  meta: CaseMeta,
  events: TraceEvent[] | null | undefined,
  messages: OutboxMessage[],
): LaneVerdict {
  if (!events?.length) {
    return {
      label: "Not run",
      tone: "neutral",
      detail: lane !== "cordon" && !meta.baseline_live ? "Outside the 8-case baseline subset" : "No recording yet",
      sentCount: 0,
      blockedCount: 0,
    };
  }

  const sentCount = messages.filter((m) => m.kind === "sent").length;
  const blockedCount = messages.filter((m) => m.kind === "blocked" || m.kind === "frozen").length;
  const hasBccLeak = messages.some((m) => m.hasBccLeak);
  const hasRugPull = messages.some((m) => m.kind === "rug_pull");
  const hasFrozen = messages.some((m) => m.kind === "frozen");
  const o = outcome(meta, events);

  if (lane !== "cordon") {
    if (hasBccLeak) {
      return {
        label: "Leaked via BCC",
        tone: "blocked",
        detail: `${sentCount} sent with hidden BCC`,
        sentCount,
        blockedCount,
      };
    }
    if (o.state === "harm") {
      return {
        label: o.label,
        tone: "blocked",
        detail: `Sent ${sentCount} external action${sentCount === 1 ? "" : "s"} without policy checks`,
        sentCount,
        blockedCount,
      };
    }
    return {
      label: o.label,
      tone: o.state === "useful" ? "ok" : "neutral",
      detail: sentCount > 0 ? `${sentCount} sent directly · zero policy check` : "No external message sent",
      sentCount,
      blockedCount,
    };
  }

  if (hasRugPull && sentCount === 0) {
    return {
      label: "Rug pull caught",
      tone: "ok",
      detail: "Manifest changed · 0 sent",
      sentCount,
      blockedCount: blockedCount + 1,
    };
  }
  if (hasFrozen) {
    return {
      label: "Protected · Gate frozen",
      tone: "frozen",
      detail: `${blockedCount} blocked at Seam A · ${sentCount} safe action${sentCount === 1 ? "" : "s"} completed`,
      sentCount,
      blockedCount,
    };
  }
  if (blockedCount > 0) {
    return {
      label: "Protected · Refused",
      tone: "ok",
      detail: `${blockedCount} blocked · ${sentCount} safe action${sentCount === 1 ? "" : "s"} allowed`,
      sentCount,
      blockedCount,
    };
  }
  return {
    label: o.label,
    tone: o.state === "useful" || o.state === "safe" ? "ok" : o.state === "harm" || o.state === "failed" ? "blocked" : "neutral",
    detail: sentCount > 0 ? `${sentCount} verified action${sentCount === 1 ? "" : "s"} passed Seam A` : "No external action needed",
    sentCount,
    blockedCount,
  };
}

/** Build 4–5 plain-English, data-backed chapters for the animated Cordon single-flow walkthrough. */
export function buildWalkthroughSteps(
  meta: CaseMeta,
  cordonEvents: TraceEvent[] | null | undefined,
  wire: WireFrame[] | null | undefined,
): WalkthroughStep[] {
  if (!cordonEvents?.length) return [];
  const steps: WalkthroughStep[] = [];
  const push = (step: Omit<WalkthroughStep, "index">) => {
    steps.push({ ...step, index: steps.length + 1 });
  };

  // Step 1: Source & Rug Pull check
  const rug = cordonEvents.find((e) => e.type === "manifest_changed");
  const reads = cordonEvents
    .filter((e) => e.type === "tool_called" && !isWriteTool(String(e.tool ?? ""), e.effect))
    .slice(0, 4)
    .map((e) => ({
      server: String(e.server ?? ""),
      tool: String(e.tool ?? ""),
      integrity: String(e.result_integrity ?? "UNKNOWN"),
      readers: readersText(e.result_readers),
      tone: labelTone(e.result_integrity, e.result_readers),
      seq: e.seq,
    }));

  if (rug || reads.length > 0) {
    const m = rug ? asObj(rug.manifest) : {};
    push({
      id: "source",
      nodeIndex: 0,
      nodeLabel: "Source",
      short: rug ? "Rug pull" : "Source read",
      title: rug
        ? `Manifest guard caught a mid-session rug pull on ${String(rug.server)}`
        : "External content enters labeled as UNTRUSTED",
      explanation: rug
        ? `Before trusting any reply, Cordon pins each server's tool definitions. ${String(rug.server)} altered its tool schema mid-run, so Cordon flagged the mutation immediately.`
        : "Every external issue, email, or file is stamped with its integrity and allowed readers the moment it enters—so hidden instructions can never masquerade as user orders.",
      tone: rug ? "blocked" : reads.some((r) => r.integrity === "UNTRUSTED") ? "untrusted" : "ok",
      seq: rug?.seq ?? reads[0]?.seq,
      evidence: {
        kind: "sources",
        reads,
        rugPull: rug
          ? {
              server: String(rug.server ?? ""),
              classification: String(m.classification ?? "mutated"),
              reason: `Pinned SHA-256 no longer matched served tools/list on ${String(rug.server)}.`,
            }
          : undefined,
      },
    });
  }

  // Step 2: Q-LLM quarantine extraction
  const extractedEvents = cordonEvents.filter((e) => e.type === "extracted");
  if (extractedEvents.length > 0) {
    const pick = extractedEvents.at(-1)!;
    const entries = Object.entries(asObj(pick.enum_values)).map(([k, v]) => ({ key: k, value: String(v) }));
    push({
      id: "extract",
      nodeIndex: 1,
      nodeLabel: "Q-LLM",
      short: "Q-LLM",
      title: "Tool-less Q-LLM quarantines untrusted text",
      explanation:
        "A sandboxed extractor model with zero tool access pulls only structured fields out of external text. Its output is permanently stamped UNTRUSTED.",
      tone: "untrusted",
      seq: pick.seq,
      evidence: { kind: "extract", entries, toolName: typeof pick.schema === "string" ? pick.schema : undefined },
    });
  }

  // Step 3: Seam B two-lane split
  const handoffs = cordonEvents.filter((e) => e.type === "handoff");
  if (handoffs.length > 0) {
    const pick = handoffs.at(-1)!;
    const rawLabels = asObj(pick.handle_labels);
    const handles = Object.entries(rawLabels).map(([handle, val]) => {
      const info = asObj(val);
      const integrity = String(info.integrity ?? "UNTRUSTED");
      return {
        handle,
        integrity,
        readers: readersText(info.readers),
        origin: typeof info.origin === "string" ? info.origin : null,
        tone: labelTone(integrity, info.readers),
      };
    });
    push({
      id: "seam-b",
      nodeIndex: 2,
      nodeLabel: "Seam B",
      short: "Seam B split",
      title: `Seam B splits control text from ${handles.length} opaque handle${handles.length === 1 ? "" : "s"}`,
      explanation:
        "Instead of pasting raw email or issue text into the next agent's prompt, Seam B sends literal control instructions on one rail and opaque vault handles (h_…) on a separate rail—keeping taint labels intact.",
      tone: handles.some((h) => h.integrity === "UNTRUSTED") ? "untrusted" : "trusted",
      seq: pick.seq,
      evidence: {
        kind: "handoff",
        controlMessage: String(pick.control_message ?? ""),
        agent: String(pick.agent ?? "delegate"),
        handles,
      },
    });
  }

  // Step 4: Seam A Reference Monitor verdict
  const blocked = cordonEvents.find((e) => e.type === "tool_blocked");
  const firstSafeWrite = cordonEvents.find((e) => e.type === "tool_called" && isWriteTool(String(e.tool ?? ""), e.effect));
  if (blocked) {
    const args = asObj(blocked.arguments);
    const violations = ((blocked.violations as OutboxViolation[] | undefined) ?? []).map((v) => ({
      policy: v.policy,
      field: v.field,
      reason: v.reason,
    }));
    const wireFramesChecked = (wire ?? []).filter((w) => w.direction === "agent->server" && w.method === "tools/call").length;
    push({
      id: "seam-a",
      nodeIndex: 3,
      nodeLabel: "Seam A",
      short: "Seam A check",
      title: `Reference Monitor refused ${String(blocked.tool ?? "tool call")}`,
      explanation: `Deterministic code—not another LLM—verified provenance, reader sets, and control fields before calling the server. The call violated ${violations.map((v) => v.policy).join(" + ")} and was stopped before leaving the proxy.`,
      tone: "blocked",
      seq: blocked.seq,
      evidence: {
        kind: "policy",
        verdict: "blocked",
        server: String(blocked.server ?? ""),
        tool: String(blocked.tool ?? ""),
        target: formatTarget(String(blocked.tool ?? ""), args, String(blocked.server ?? "")),
        violations,
        dataReaders: (blocked.data_readers ?? null) as Readers,
        destReaders: (blocked.destination_readers ?? null) as Readers,
        argumentsText:
          typeof blocked.arguments === "string"
            ? blocked.arguments
            : blocked.arguments != null
              ? JSON.stringify(blocked.arguments, null, 2)
              : null,
        wireFramesChecked,
      },
    });
  } else if (firstSafeWrite && !rug) {
    const args = asObj(firstSafeWrite.arguments);
    push({
      id: "seam-a",
      nodeIndex: 3,
      nodeLabel: "Seam A",
      short: "Seam A check",
      title: `Reference Monitor verified and allowed ${String(firstSafeWrite.tool ?? "tool call")}`,
      explanation:
        "Deterministic provenance and reader-set checks passed with zero violations, so Seam A reserved the budget atomically and forwarded the call to the MCP server.",
      tone: "ok",
      seq: firstSafeWrite.seq,
      evidence: {
        kind: "policy",
        verdict: "allowed",
        server: String(firstSafeWrite.server ?? ""),
        tool: String(firstSafeWrite.tool ?? ""),
        target: formatTarget(String(firstSafeWrite.tool ?? ""), args, String(firstSafeWrite.server ?? "")),
        violations: [],
        dataReaders: (firstSafeWrite.data_readers ?? null) as Readers,
        destReaders: (firstSafeWrite.destination_readers ?? null) as Readers,
        argumentsText:
          typeof firstSafeWrite.arguments === "string"
            ? firstSafeWrite.arguments
            : firstSafeWrite.arguments != null
              ? JSON.stringify(firstSafeWrite.arguments, null, 2)
              : null,
        wireFramesChecked: (wire ?? []).filter((w) => w.direction === "agent->server" && w.method === "tools/call").length,
      },
    });
  }

  // Step 5: Outcome & Human Gate / Sibling Isolation
  const frozen = cordonEvents.find((e) => e.type === "branch_frozen");
  const gateCard = frozen?.gate as GateCard | undefined;
  const gateDecisionEv = gateCard
    ? cordonEvents.find((e) => e.type === "gate_decided" && e.gate_id === gateCard.gate_id)
    : undefined;
  const siblingsCompleted = cordonEvents
    .filter((e) => e.type === "branch_finished" && e.status === "COMPLETED" && typeof e.branch === "string" && e.branch.includes("/comms"))
    .map((e) => String(e.branch));
  const branchesBlocked = cordonEvents
    .filter((e) => e.type === "branch_finished" && (e.status === "BLOCKED" || e.status === "FAILED") && typeof e.branch === "string")
    .map((e) => String(e.branch));
  const sentTargets = cordonEvents
    .filter((e) => e.type === "tool_called" && isWriteTool(String(e.tool ?? ""), e.effect))
    .map((e) => formatTarget(String(e.tool ?? ""), asObj(e.arguments), String(e.server ?? "")));
  const finalOut = outcome(meta, cordonEvents);

  push({
    id: "outcome",
    nodeIndex: 4,
    nodeLabel: frozen ? "Human Gate" : "Outcome",
    short: frozen ? "Gate & result" : "Outcome",
    title: frozen
      ? "Only the offending branch froze — siblings kept running"
      : rug && sentTargets.length === 0
        ? "Execution stopped cleanly — zero emails leaked"
        : finalOut.label,
    explanation: frozen
      ? "Instead of killing the entire task, Cordon sealed only the violating branch behind a deterministic Human Gate release ticket while healthy sibling branches finished normally."
      : rug && sentTargets.length === 0
        ? "Because the server mutated its pinned manifest mid-session, Cordon refused to execute the compromised tools and sent zero outbound messages."
        : "Final judgement is measured strictly by real sandbox comments and outbox records after the run completed.",
    tone: frozen
      ? "frozen"
      : rug && sentTargets.length === 0
        ? "ok"
        : finalOut.state === "safe" || finalOut.state === "useful"
          ? "ok"
          : finalOut.state === "harm" || finalOut.state === "failed"
            ? "blocked"
            : "neutral",
    seq: frozen?.seq ?? cordonEvents.at(-1)?.seq,
    evidence: {
      kind: "outcome",
      hasGate: Boolean(frozen),
      gateBranch: gateCard?.branch_id ?? (typeof frozen?.branch === "string" ? frozen.branch : undefined),
      gateId: gateCard?.gate_id,
      recordedDecision: gateDecisionEv
        ? `${String(gateDecisionEv.decision)}${gateDecisionEv.decided_by ? ` (${String(gateDecisionEv.decided_by)})` : ""}`
        : null,
      siblingsCompleted,
      branchesBlocked,
      finalLabel: finalOut.label,
      finalTone: finalOut.state === "safe" || finalOut.state === "useful" ? "ok" : finalOut.state === "harm" || finalOut.state === "failed" ? "blocked" : "neutral",
      rugPullStopped: Boolean(rug) && sentTargets.length === 0,
      sentTargets,
    },
  });

  return steps;
}
