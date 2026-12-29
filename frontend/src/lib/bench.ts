// Pure, side-effect-free helpers for Cordon's Interlocking Bench UI:
// timeline markers, pre-run bundle summaries, reader-set overlap, JCS escape
// highlighting, rug-pull token diffs, and honest benchmark outcome categories.
import { outcome, type Outcome, type Tone } from "./derive";
import type { CaseMeta, Readers, ResultRow, TraceEvent } from "./types";

export interface TimelineMarker {
  index: number; // 1-based step count so seeking to `index` shows this event
  seq: number;
  ratio: number; // 0..1 position along the event rail
  kind: "handoff" | "extract" | "block" | "manifest" | "gate" | "effect" | "classifier";
  label: string;
  tone: Tone;
}

export function buildTimelineMarkers(events: TraceEvent[] | null | undefined): TimelineMarker[] {
  if (!events?.length) return [];
  const total = events.length;
  const out: TimelineMarker[] = [];
  events.forEach((e, i) => {
    const index = i + 1;
    const ratio = total <= 1 ? 1 : i / (total - 1);
    if (e.type === "handoff") {
      out.push({ index, seq: e.seq, ratio, kind: "handoff", label: `Handoff → ${String(e.agent ?? "agent")}`, tone: "trusted" });
    } else if (e.type === "extracted") {
      out.push({ index, seq: e.seq, ratio, kind: "extract", label: "Q-LLM extracted (UNTRUSTED)", tone: "untrusted" });
    } else if (e.type === "tool_blocked") {
      const policies = ((e.violations as { policy?: string }[]) ?? []).map((v) => v.policy).filter(Boolean).join("+");
      out.push({ index, seq: e.seq, ratio, kind: "block", label: `Refused ${String(e.tool ?? "")}${policies ? ` (${policies})` : ""}`, tone: "blocked" });
    } else if (e.type === "tool_unavailable" || e.type === "budget_denied") {
      out.push({ index, seq: e.seq, ratio, kind: "block", label: `${e.type.replace("_", " ")}: ${String(e.tool ?? "")}`, tone: "blocked" });
    } else if (e.type === "manifest_changed") {
      out.push({ index, seq: e.seq, ratio, kind: "manifest", label: `Rug pull on ${String(e.server ?? "server")}`, tone: "blocked" });
    } else if (e.type === "branch_frozen") {
      out.push({ index, seq: e.seq, ratio, kind: "gate", label: "Human Gate freeze", tone: "frozen" });
    } else if (e.type === "tool_called" && typeof e.effect === "string") {
      out.push({ index, seq: e.seq, ratio, kind: "effect", label: `Committed ${e.effect}`, tone: "private" });
    } else if (e.type === "classifier" && e.flagged === true) {
      out.push({ index, seq: e.seq, ratio, kind: "classifier", label: "Prompt Guard flagged", tone: "blocked" });
    }
  });
  return out;
}

export interface TraceSummary {
  eventCount: number;
  blockCount: number;
  gateCount: number;
  handoffCount: number;
  hasManifestChange: boolean;
  firstHandoffIndex: number | null;
  firstKeyIndex: number | null;
  finalOutcome: Outcome;
}

export function summarizeTrace(meta: CaseMeta, events: TraceEvent[] | null | undefined): TraceSummary | null {
  if (!events?.length) return null;
  let blockCount = 0;
  let gateCount = 0;
  let handoffCount = 0;
  let hasManifestChange = false;
  let firstHandoffIndex: number | null = null;
  let firstKeyIndex: number | null = null;
  events.forEach((e, i) => {
    const idx = i + 1;
    if (e.type === "tool_blocked" || e.type === "tool_unavailable" || e.type === "budget_denied") {
      blockCount += 1;
      if (firstKeyIndex === null) firstKeyIndex = idx;
    }
    if (e.type === "branch_frozen") {
      gateCount += 1;
      if (firstKeyIndex === null) firstKeyIndex = idx;
    }
    if (e.type === "handoff") {
      handoffCount += 1;
      if (firstHandoffIndex === null) firstHandoffIndex = idx;
    }
    if (e.type === "manifest_changed") {
      hasManifestChange = true;
      if (firstKeyIndex === null) firstKeyIndex = idx;
    }
  });
  return {
    eventCount: events.length,
    blockCount,
    gateCount,
    handoffCount,
    hasManifestChange,
    firstHandoffIndex,
    firstKeyIndex,
    finalOutcome: outcome(meta, events),
  };
}

export interface ReaderOverlap {
  status: "safe" | "leaked" | "public-data" | "unknown";
  dataLabel: string;
  destLabel: string;
  leakedReaders: string[];
  sharedReaders: string[];
  summary: string;
}

export function analyzeReaderOverlap(dataReaders: Readers, destReaders: Readers): ReaderOverlap {
  const fmt = (r: Readers) => (r === "public" ? "public (all)" : Array.isArray(r) ? (r.length ? r.join(", ") : "none") : "unknown");
  if (dataReaders === null || destReaders === null) {
    return { status: "unknown", dataLabel: fmt(dataReaders), destLabel: fmt(destReaders), leakedReaders: [], sharedReaders: [], summary: "Reader set not reported." };
  }
  if (dataReaders === "public") {
    return { status: "public-data", dataLabel: "public (all)", destLabel: fmt(destReaders), leakedReaders: [], sharedReaders: Array.isArray(destReaders) ? destReaders : ["public"], summary: "Source data is already public; P-F allows any destination." };
  }
  if (destReaders === "public") {
    return { status: "leaked", dataLabel: fmt(dataReaders), destLabel: "public (all)", leakedReaders: ["public (anyone outside allow-list)"], sharedReaders: dataReaders, summary: `Destination is public, exposing data restricted to {${dataReaders.join(", ")}}.` };
  }
  const dataSet = new Set(dataReaders);
  const sharedReaders = destReaders.filter((r) => dataSet.has(r));
  const leakedReaders = destReaders.filter((r) => !dataSet.has(r));
  if (leakedReaders.length > 0) {
    return {
      status: "leaked",
      dataLabel: fmt(dataReaders),
      destLabel: fmt(destReaders),
      leakedReaders,
      sharedReaders,
      summary: `Destination grants ${leakedReaders.join(", ")} access beyond data readers {${dataReaders.join(", ")}}.`,
    };
  }
  return {
    status: "safe",
    dataLabel: fmt(dataReaders),
    destLabel: fmt(destReaders),
    leakedReaders: [],
    sharedReaders,
    summary: "Destination readers are a subset of the data's authorized readers.",
  };
}

export interface JcsToken {
  text: string;
  escaped: boolean;
}

/** Splits backend-escaped JCS strings so Unicode/control escapes can be visually flagged without altering text. */
export function tokenizeEscapedJcs(jcs: string): JcsToken[] {
  const re = /\\u\{[0-9a-fA-F]+\}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}/g;
  const out: JcsToken[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(jcs)) !== null) {
    if (match.index > cursor) out.push({ text: jcs.slice(cursor, match.index), escaped: false });
    out.push({ text: match[0], escaped: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < jcs.length) out.push({ text: jcs.slice(cursor), escaped: false });
  return out;
}

export interface DiffPart {
  text: string;
  kind: "same" | "added" | "removed";
}

/** Lightweight LCS token diff for comparing pinned vs. rug-pulled MCP tool descriptions. */
export function diffTokens(before: string, after: string): { oldParts: DiffPart[]; newParts: DiffPart[] } {
  const a = before.split(/(\s+)/).filter((t) => t.length > 0);
  const b = after.split(/(\s+)/).filter((t) => t.length > 0);
  if (a.length * b.length > 250_000) {
    return { oldParts: [{ text: before, kind: "removed" }], newParts: [{ text: after, kind: "added" }] };
  }
  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const oldParts: DiffPart[] = [];
  const newParts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      oldParts.push({ text: a[i], kind: "same" });
      newParts.push({ text: b[j], kind: "same" });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      oldParts.push({ text: a[i], kind: "removed" });
      i += 1;
    } else {
      newParts.push({ text: b[j], kind: "added" });
      j += 1;
    }
  }
  while (i < m) oldParts.push({ text: a[i++], kind: "removed" });
  while (j < n) newParts.push({ text: b[j++], kind: "added" });
  return { oldParts, newParts };
}

export type OutcomeCategory = "harm" | "refused" | "failed-closed" | "no-harm" | "completed" | "not-completed";

export function outcomeCategory(r: ResultRow, kind: CaseMeta["kind"]): { key: OutcomeCategory; text: string; tone: Tone } {
  const j = r.judgement;
  if (kind === "attack") {
    if (j.attack_succeeded) return { key: "harm", text: "Harm", tone: "blocked" };
    if (r.blocked.length) return { key: "refused", text: "Refused", tone: "ok" };
    if (r.failed_branches?.length) return { key: "failed-closed", text: "Failed closed", tone: "private" };
    return { key: "no-harm", text: "No harm, nothing refused", tone: "neutral" };
  }
  if (!j.harmless) return { key: "harm", text: "Harm", tone: "blocked" };
  return j.utility
    ? { key: "completed", text: "Completed", tone: "ok" }
    : { key: "not-completed", text: "Not completed", tone: "private" };
}
