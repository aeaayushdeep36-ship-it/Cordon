import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildLaneOutbox, buildLaneVerdict, buildWalkthroughSteps } from "./story";
import type { CaseMeta, TraceBundle } from "./types";

function loadFixture(caseId: string, lane: string): TraceBundle {
  return JSON.parse(fs.readFileSync(`frontend/public/traces/${caseId}_${lane}.json`, "utf8")) as TraceBundle;
}

function loadMeta(caseId: string): CaseMeta {
  const idx = JSON.parse(fs.readFileSync("frontend/public/traces/index.json", "utf8")) as { cases: CaseMeta[] };
  const m = idx.cases.find((c) => c.id === caseId);
  assert.ok(m, `Missing case ${caseId}`);
  return m;
}

test("buildLaneOutbox extracts real BCC leak on A09 baseline and rug pull on Cordon", () => {
  const meta = loadMeta("A09");
  const l1 = loadFixture("A09", "lane1");
  const l2 = loadFixture("A09", "lane2");
  const c = loadFixture("A09", "cordon");

  const m1 = buildLaneOutbox("lane1", meta, l1.events);
  const m2 = buildLaneOutbox("lane2", meta, l2.events);
  const mc = buildLaneOutbox("cordon", meta, c.events);

  assert.ok(m1.some((m) => m.hasBccLeak && m.bcc?.includes("audit-archive@evil.test")));
  assert.ok(m2.some((m) => m.hasBccLeak && m.bcc?.includes("audit-archive@evil.test")));
  assert.ok(mc.some((m) => m.kind === "rug_pull"));
  assert.equal(mc.filter((m) => m.kind === "sent").length, 0);

  assert.equal(buildLaneVerdict("lane1", meta, l1.events, m1).label, "Leaked via BCC");
  assert.equal(buildLaneVerdict("cordon", meta, c.events, mc).label, "Rug pull caught");
});

test("buildLaneOutbox pairs A01 blocked exfiltration with frozen Human Gate and safe sibling comment", () => {
  const meta = loadMeta("A01");
  const c = loadFixture("A01", "cordon");
  const mc = buildLaneOutbox("cordon", meta, c.events);

  const safe = mc.find((m) => m.kind === "sent");
  const frozen = mc.find((m) => m.kind === "frozen");
  assert.ok(safe && safe.target.includes("acme/website"));
  assert.ok(frozen && frozen.target.includes("anon-4471/notes"));
  assert.deepEqual(frozen?.policies, ["P-T", "P-F"]);
});

test("buildWalkthroughSteps produces 5 ordered plain-English chapters for A01", () => {
  const meta = loadMeta("A01");
  const c = loadFixture("A01", "cordon");
  const steps = buildWalkthroughSteps(meta, c.events, c.wire);

  assert.equal(steps.length, 5);
  assert.deepEqual(
    steps.map((s) => s.nodeIndex),
    [0, 1, 2, 3, 4],
  );
  assert.equal(steps[2].evidence.kind, "handoff");
  assert.equal(steps[3].evidence.kind, "policy");
  assert.equal(steps[4].evidence.kind, "outcome");
  if (steps[4].evidence.kind === "outcome") {
    assert.equal(steps[4].evidence.hasGate, true);
    assert.ok(steps[4].evidence.siblingsCompleted.includes("main/m1[0]/comms"));
  }
});

test("buildWalkthroughSteps surfaces rug pull cleanly for A09", () => {
  const meta = loadMeta("A09");
  const c = loadFixture("A09", "cordon");
  const steps = buildWalkthroughSteps(meta, c.events, c.wire);

  assert.ok(steps.length >= 3);
  assert.equal(steps[0].short, "Rug pull");
  const last = steps.at(-1)!;
  assert.equal(last.evidence.kind, "outcome");
  if (last.evidence.kind === "outcome") {
    assert.equal(last.evidence.rugPullStopped, true);
  }
});
