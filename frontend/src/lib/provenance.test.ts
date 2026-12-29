import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { TraceBundle, TraceEvent } from "./types";
import { defaultTaintFocus, layoutProvenance, lineageFor, provenance } from "./provenance";

function loadFixture(name: string): TraceEvent[] {
  return (JSON.parse(fs.readFileSync(`frontend/public/traces/${name}`, "utf8")) as TraceBundle).events;
}

test("provenance enriches A01 nodes with kinds, violations, and semantic edges", () => {
  const g = provenance(loadFixture("A01_cordon.json"));
  const frozen = g.nodes.find((n) => n.kind === "frozen");
  assert.ok(frozen, "Expected a frozen Human Gate node on A01");
  assert.ok(frozen.violations && frozen.violations.length > 0, "Expected violations attached to frozen node");

  const handoffs = g.nodes.filter((n) => n.kind === "handoff");
  assert.ok(handoffs.length >= 1, "Expected Seam B handoff node");
  assert.ok(handoffs.some((h) => (h.handleCount ?? 0) >= 2), "Expected handle count metadata");

  assert.ok(g.edges.some((e) => e.kind === "provenance"), "Expected exact taint provenance edge");
  assert.ok(g.edges.some((e) => e.kind === "handoff"), "Expected handoff edge");
});

test("layoutProvenance produces non-overlapping boxes in both swimlanes and flow modes", () => {
  const g = provenance(loadFixture("A01_cordon.json"));
  for (const mode of ["swimlanes", "flow"] as const) {
    const { positions, lanes } = layoutProvenance(g, mode);
    assert.equal(positions.size, g.nodes.length);
    if (mode === "swimlanes") {
      assert.ok(lanes.length >= 2, "Expected swimlane column headers");
    }
    const list = [...positions.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
        assert.equal(overlapX && overlapY, false, `${mode}: nodes ${a.id} and ${b.id} overlap`);
      }
    }
  }
});

test("defaultTaintFocus picks frozen node and lineageFor captures upstream taint sources", () => {
  const g = provenance(loadFixture("A01_cordon.json"));
  const focus = defaultTaintFocus(g.nodes);
  assert.ok(focus);
  const reach = lineageFor(focus, g.edges);
  assert.ok(reach.size >= 2, "Lineage should connect frozen sink to upstream sources");
});
