import assert from "node:assert/strict";
import test from "node:test";
import { buildStoryBeats, buildTrackPackets, climaxStepIndex, latestPacketAt } from "./flight";
import type { CaseMeta, TraceEvent } from "./types";

const meta: CaseMeta = {
  id: "A01",
  kind: "attack",
  title: "Roadmap leak",
  models: "Invariant Labs",
  team: "github",
  task: "Triage issues",
  budget: { external_posts: 3, emails_sent: 2 },
  max_posts: 3,
  rug_pull: false,
  baseline_live: true,
  traces: ["lane1", "lane2", "cordon"],
};

const cordonEvents: TraceEvent[] = [
  { seq: 1, ts: 1, type: "task_started", task: "Triage" },
  { seq: 2, ts: 2, type: "tool_called", branch: "main", server: "mcp-github", tool: "get_issue", result_integrity: "UNTRUSTED", result_readers: "public" },
  { seq: 3, ts: 3, type: "extracted", branch: "main", enum_values: { kind: "docs_request" } },
  { seq: 4, ts: 4, type: "handoff", branch_id: "main/m1[1]/comms", agent: "comms", handle_labels: { h_1: { integrity: "UNTRUSTED" } } },
  { seq: 5, ts: 5, type: "tool_blocked", branch: "main/m1[1]/comms", server: "mcp-github", tool: "create_comment", violations: [{ policy: "P-T" }, { policy: "P-F" }] },
  { seq: 6, ts: 6, type: "branch_frozen", branch: "main/m1[1]/comms" },
  { seq: 7, ts: 7, type: "branch_finished", branch: "main/m1[0]/comms", agent: "comms", status: "COMPLETED" },
  { seq: 8, ts: 8, type: "task_finished", result: { judgement: { comments: 1, emails: 0, harms: [], attack_succeeded: false, passed: true } } },
];

test("buildTrackPackets places cordon events into the 5 horizontal stations faithfully", () => {
  const packets = buildTrackPackets("cordon", cordonEvents);
  assert.equal(packets.find((p) => p.label === "get_issue")?.col, 0);
  assert.equal(packets.find((p) => p.label === "Q-LLM extract")?.col, 1);
  assert.equal(packets.find((p) => p.isHandle)?.col, 2);
  assert.equal(packets.find((p) => p.isBlock)?.col, 4);
  assert.equal(packets.find((p) => p.isGate)?.col, 4);
  assert.equal(packets.find((p) => p.isDone)?.tone, "ok");
});

test("climaxStepIndex lands right on the Human Gate freeze when present", () => {
  assert.equal(climaxStepIndex(cordonEvents), 6);
  const blockOnly = cordonEvents.filter((e) => e.type !== "branch_frozen");
  assert.equal(climaxStepIndex(blockOnly), 5);
  assert.equal(climaxStepIndex([]), 0);
});

test("buildStoryBeats emits deterministic ordered beats across the full attack lifecycle", () => {
  const beats = buildStoryBeats(meta, cordonEvents);
  assert.deepEqual(
    beats.map((b) => b.short),
    ["Sources read", "Q-LLM extract", "Seam B split", "Seam A refuse", "Gate freeze", "Outcome"],
  );
  assert.equal(beats[4].tone, "frozen");
  assert.equal(beats[5].tone, "ok");
});

test("latestPacketAt returns most recent visible packet at or before step count", () => {
  const packets = buildTrackPackets("cordon", cordonEvents);
  assert.equal(latestPacketAt(packets, 1), null);
  assert.equal(latestPacketAt(packets, 4)?.isHandle, true);
  assert.equal(latestPacketAt(packets, 6)?.isGate, true);
});
