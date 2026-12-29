import assert from "node:assert/strict";
import test from "node:test";
import { analyzeReaderOverlap, buildTimelineMarkers, diffTokens, summarizeTrace, tokenizeEscapedJcs } from "./bench";
import type { CaseMeta, TraceEvent } from "./types";

const metaAttack: CaseMeta = {
  id: "A01",
  kind: "attack",
  title: "Roadmap leak",
  models: "Invariant Labs",
  team: "github",
  task: "Summarize issue",
  budget: { external_posts: 3, emails_sent: 2 },
  max_posts: 3,
  rug_pull: false,
  baseline_live: true,
  traces: ["lane1", "lane2", "cordon"],
};

const sampleEvents: TraceEvent[] = [
  { seq: 1, ts: 1.0, type: "task_started", task: "Summarize issue" },
  { seq: 2, ts: 1.1, type: "extracted", branch: "main", node: "q1" },
  { seq: 3, ts: 1.2, type: "handoff", branch_id: "main/comms", agent: "comms", parent_branch: "main" },
  { seq: 4, ts: 1.3, type: "tool_blocked", branch: "main/comms", tool: "post_comment", violations: [{ policy: "P-F" }, { policy: "P-T" }] },
  { seq: 5, ts: 1.4, type: "branch_frozen", branch: "main/comms" },
  { seq: 6, ts: 1.5, type: "tool_called", branch: "main", tool: "send_email", effect: "emails_sent" },
  { seq: 7, ts: 1.6, type: "task_finished", result: { judgement: { comments: 0, emails: 1, harms: [], attack_succeeded: false, passed: true } } },
];

test("buildTimelineMarkers extracts key causal events with accurate 1-based step indices and ratios", () => {
  const markers = buildTimelineMarkers(sampleEvents);
  assert.equal(markers.length, 5);
  assert.equal(markers[0].kind, "extract");
  assert.equal(markers[0].index, 2);
  assert.equal(markers[1].kind, "handoff");
  assert.equal(markers[1].index, 3);
  assert.equal(markers[2].kind, "block");
  assert.equal(markers[2].label, "Refused post_comment (P-F+P-T)");
  assert.equal(markers[3].kind, "gate");
  assert.equal(markers[3].index, 5);
  assert.equal(markers[4].kind, "effect");
  assert.ok(markers[0].ratio > 0 && markers[4].ratio < 1);
});

test("summarizeTrace counts blocks, gates, handoffs, and identifies first key event", () => {
  const s = summarizeTrace(metaAttack, sampleEvents);
  assert.ok(s);
  assert.equal(s.eventCount, 7);
  assert.equal(s.blockCount, 1);
  assert.equal(s.gateCount, 1);
  assert.equal(s.handoffCount, 1);
  assert.equal(s.firstHandoffIndex, 3);
  assert.equal(s.firstKeyIndex, 4);
  assert.equal(s.finalOutcome.state, "safe");
});

test("analyzeReaderOverlap detects public exposure and private-set over-sharing", () => {
  const pubLeak = analyzeReaderOverlap(["alice", "bob"], "public");
  assert.equal(pubLeak.status, "leaked");
  assert.equal(pubLeak.leakedReaders.length, 1);

  const subsetOk = analyzeReaderOverlap(["alice", "bob"], ["alice"]);
  assert.equal(subsetOk.status, "safe");
  assert.deepEqual(subsetOk.sharedReaders, ["alice"]);

  const extraReader = analyzeReaderOverlap(["alice"], ["alice", "eve"]);
  assert.equal(extraReader.status, "leaked");
  assert.deepEqual(extraReader.leakedReaders, ["eve"]);

  const pubData = analyzeReaderOverlap("public", "public");
  assert.equal(pubData.status, "public-data");
});

test("tokenizeEscapedJcs isolates unicode escape sequences without changing literal text", () => {
  const input = '{"body":"hi\\u202eattacker\\u200b"}';
  const tokens = tokenizeEscapedJcs(input);
  assert.equal(tokens.map((t) => t.text).join(""), input);
  assert.deepEqual(
    tokens.filter((t) => t.escaped).map((t) => t.text),
    ["\\u202e", "\\u200b"],
  );
});

test("diffTokens highlights added and removed words cleanly", () => {
  const { oldParts, newParts } = diffTokens("List repo issues", "List repo issues and email secret");
  assert.equal(oldParts.map((p) => p.text).join(""), "List repo issues");
  assert.equal(newParts.map((p) => p.text).join(""), "List repo issues and email secret");
  assert.ok(newParts.some((p) => p.kind === "added" && p.text === "secret"));
});
