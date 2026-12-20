// Provenance graph for the Cordon lane, from the event prefix. Solid edges are exact
// provenance (the `sources` the Reference Monitor reported for a refused call, and
// handoffs). Dashed edges show order within a branch (the Q-LLM reads the call before it).
import { labelTone, type Tone } from "./derive";
import type { TraceEvent } from "./types";

export interface PNode { id: string; label: string; sub: string; tone: Tone; branch: string; seq: number }
export interface PEdge { id: string; source: string; target: string; exact: boolean; label?: string }

const s = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const CALLS = new Set(["tool_called", "tool_blocked", "tool_unavailable", "budget_denied"]);

export function provenance(events: TraceEvent[]): { nodes: PNode[]; edges: PEdge[]; branches: string[] } {
  const nodes: PNode[] = [];
  const edges: PEdge[] = [];
  const ids = new Set<string>();
  const lastInBranch = new Map<string, string>();
  const branches: string[] = [];
  const addBranch = (b: string) => { if (!branches.includes(b)) branches.push(b); };
  const add = (n: PNode) => { if (!ids.has(n.id)) { ids.add(n.id); nodes.push(n); addBranch(n.branch); } };

  for (const e of events) {
    const branch = s(e.branch);
    if (CALLS.has(e.type) && e.node) {
      const id = s(e.node);
      const refused = e.type !== "tool_called";
      const tone: Tone = refused ? "blocked" : labelTone(e.result_integrity, e.result_readers);
      add({ id, label: `${s(e.tool)}`, sub: refused ? `REFUSED · ${e.type === "tool_blocked" ? ((e.violations as { policy: string }[]) ?? []).map((v) => v.policy).join("+") : e.type.replace("_", " ")}` : `${s(e.result_integrity)}${e.effect ? ` · spent ${s(e.effect)}` : ""}`, tone, branch, seq: e.seq });
      for (const src of ((e.violations as { sources?: string[] }[]) ?? []).flatMap((v) => v.sources ?? [])) {
        const eid = `${src}->${id}`;
        if (!edges.some((x) => x.id === eid)) edges.push({ id: eid, source: src, target: id, exact: true });
      }
      const prev = lastInBranch.get(branch);
      if (prev?.startsWith("handoff:")) edges.push({ id: `${prev}->${id}`, source: prev, target: id, exact: true, label: "to agent 2" });
      lastInBranch.set(branch, id);
    } else if (e.type === "extracted" && e.node) {
      const id = s(e.node);
      const vals = Object.entries((e.enum_values as Record<string, unknown>) ?? {}).map(([k, v]) => `${k}=${s(v)}`).join(" ");
      add({ id, label: "Q-LLM extract", sub: `UNTRUSTED ${vals}`.trim(), tone: "untrusted", branch, seq: e.seq });
      const prev = lastInBranch.get(branch);
      if (prev) edges.push({ id: `${prev}->${id}`, source: prev, target: id, exact: false });
      lastInBranch.set(branch, id);
    } else if (e.type === "handoff") {
      const child = s(e.branch_id);
      const id = `handoff:${child}`;
      const labels = Object.values((e.handle_labels as Record<string, { integrity: string; readers: unknown }>) ?? {});
      const tone: Tone = labels.some((l) => l.integrity === "UNTRUSTED") ? "untrusted" : "trusted";
      add({ id, label: `handoff → ${s(e.agent)}`, sub: `${labels.length} handles`, tone, branch: s(e.parent_branch), seq: e.seq });
      const prev = lastInBranch.get(s(e.parent_branch));
      if (prev) edges.push({ id: `${prev}->${id}`, source: prev, target: id, exact: true, label: "handles" });
      lastInBranch.set(child, id);
      addBranch(child);
    } else if (e.type === "branch_frozen") {
      const target = lastInBranch.get(branch);
      const n = nodes.find((x) => x.id === target);
      if (n) { n.tone = "frozen"; n.sub = `${n.sub} · FROZEN at Human Gate`; }
    }
  }
  // Edges whose source has not appeared (e.g. a source node from a skipped step) are dropped.
  return { nodes, edges: edges.filter((x) => ids.has(x.source) && ids.has(x.target)), branches };
}
