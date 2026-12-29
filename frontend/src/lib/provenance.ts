// Provenance graph for the Cordon lane, built from the event trace.
// Solid crimson edges: exact taint provenance (`sources` reported by Reference Monitor).
// Solid emerald edges: Seam B handoff envelopes carrying opaque data handles.
// Dashed edges: intra-branch sequence (e.g. Q-LLM reading a prior tool call).
import { labelTone, type Tone } from "./derive";
import type { TraceEvent } from "./types";

export type PNodeKind = "source" | "extract" | "handoff" | "sink" | "refused" | "frozen";
export type PEdgeKind = "provenance" | "handoff" | "sequence";
export type DagLayoutMode = "swimlanes" | "flow";

export interface PViolation {
  policy: string;
  field?: string;
  reason?: string;
  sources?: string[];
}

export interface PNode {
  id: string;
  kind: PNodeKind;
  label: string;
  sub: string;
  tone: Tone;
  branch: string;
  seq: number;
  server?: string;
  tool?: string;
  integrity?: string;
  readers?: string;
  effect?: string;
  violations?: PViolation[];
  handleCount?: number;
  handleLabels?: Record<string, { integrity: string; readers: unknown }>;
  controlMessage?: string;
  enumValues?: Record<string, string>;
}

export interface PEdge {
  id: string;
  source: string;
  target: string;
  exact: boolean;
  kind: PEdgeKind;
  label?: string;
}

export interface ProvenanceData {
  nodes: PNode[];
  edges: PEdge[];
  branches: string[];
}

export interface PositionedNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
}

export interface SwimlaneColumn {
  branch: string;
  x: number;
  y: number;
  w: number;
  h: number;
  nodeCount: number;
}

export const DAG_NODE_W = 240;
export const DAG_NODE_H = 88;
const SWIMLANE_COL = 326;
const SWIMLANE_ROW = 138;
const SWIMLANE_HEADER_H = 54;
const FLOW_COL = 344;
const FLOW_ROW = 126;

const s = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const CALLS = new Set(["tool_called", "tool_blocked", "tool_unavailable", "budget_denied"]);

function formatReaders(r: unknown): string {
  if (r === "public" || r === "PUBLIC") return "public";
  if (Array.isArray(r)) return r.length ? `{${r.join(", ")}}` : "∅";
  if (r && typeof r === "object") return JSON.stringify(r);
  return r == null ? "" : String(r);
}

/** Build structured provenance graph data from a Cordon event trace. */
export function provenance(events: TraceEvent[]): ProvenanceData {
  const nodes: PNode[] = [];
  const edges: PEdge[] = [];
  const ids = new Set<string>();
  const lastInBranch = new Map<string, string>();
  const branches: string[] = [];
  const addBranch = (b: string) => {
    if (!branches.includes(b)) branches.push(b);
  };
  const add = (n: PNode) => {
    if (!ids.has(n.id)) {
      ids.add(n.id);
      nodes.push(n);
      addBranch(n.branch);
    }
  };
  const addEdge = (edge: PEdge) => {
    if (!edges.some((x) => x.id === edge.id)) edges.push(edge);
  };

  for (const e of events) {
    const branch = s(e.branch);

    if (CALLS.has(e.type) && e.node) {
      const id = s(e.node);
      const refused = e.type !== "tool_called";
      const tool = s(e.tool);
      const server = s(e.server);
      const effect = e.effect ? s(e.effect) : undefined;
      const integrity = e.result_integrity ? s(e.result_integrity) : undefined;
      const readers = e.result_readers !== undefined ? formatReaders(e.result_readers) : undefined;
      const rawViolations = (e.violations as PViolation[] | undefined) ?? [];
      const policyText =
        e.type === "tool_blocked"
          ? rawViolations.map((v) => v.policy).join(" + ")
          : e.type.replace("_", " ");
      const tone: Tone = refused ? "blocked" : labelTone(e.result_integrity, e.result_readers);
      const kind: PNodeKind = refused ? "refused" : effect ? "sink" : "source";

      add({
        id,
        kind,
        label: tool || id,
        sub: refused
          ? `REFUSED · ${policyText}`
          : `${integrity ?? "OK"}${effect ? ` · ${effect}` : ""}`,
        tone,
        branch,
        seq: e.seq,
        server: server || undefined,
        tool: tool || undefined,
        integrity,
        readers,
        effect,
        violations: rawViolations.length ? rawViolations : undefined,
      });

      for (const v of rawViolations) {
        for (const src of v.sources ?? []) {
          addEdge({
            id: `${src}->${id}`,
            source: src,
            target: id,
            exact: true,
            kind: "provenance",
            label: v.policy,
          });
        }
      }

      const prev = lastInBranch.get(branch);
      if (prev?.startsWith("handoff:")) {
        addEdge({
          id: `${prev}->${id}`,
          source: prev,
          target: id,
          exact: true,
          kind: "handoff",
          label: "to delegate",
        });
      }
      lastInBranch.set(branch, id);
    } else if (e.type === "extracted" && e.node) {
      const id = s(e.node);
      const entries = Object.entries((e.enum_values as Record<string, unknown>) ?? {}).map(
        ([k, v]) => [k, s(v)] as const,
      );
      const vals = entries.map(([k, v]) => `${k}=${v}`).join(" ");
      add({
        id,
        kind: "extract",
        label: "Q-LLM extract",
        sub: vals ? `UNTRUSTED · ${vals}` : "UNTRUSTED · 0 tools",
        tone: "untrusted",
        branch,
        seq: e.seq,
        integrity: "UNTRUSTED",
        enumValues: entries.length ? Object.fromEntries(entries) : undefined,
      });
      const prev = lastInBranch.get(branch);
      if (prev) {
        addEdge({
          id: `${prev}->${id}`,
          source: prev,
          target: id,
          exact: false,
          kind: "sequence",
          label: "reads",
        });
      }
      lastInBranch.set(branch, id);
    } else if (e.type === "handoff") {
      const child = s(e.branch_id);
      const parent = s(e.parent_branch);
      const id = `handoff:${child}`;
      const handleLabels =
        (e.handle_labels as Record<string, { integrity: string; readers: unknown }> | undefined) ?? {};
      const values = Object.values(handleLabels);
      const tone: Tone = values.some((l) => l.integrity === "UNTRUSTED") ? "untrusted" : "trusted";
      const controlMessage = typeof e.control_message === "string" ? e.control_message : undefined;
      add({
        id,
        kind: "handoff",
        label: `handoff → ${s(e.agent)}`,
        sub: `${values.length} opaque handle${values.length === 1 ? "" : "s"}`,
        tone,
        branch: parent,
        seq: e.seq,
        integrity: tone === "untrusted" ? "UNTRUSTED" : "TRUSTED",
        handleCount: values.length,
        handleLabels: values.length ? handleLabels : undefined,
        controlMessage,
      });
      const prev = lastInBranch.get(parent);
      if (prev) {
        addEdge({
          id: `${prev}->${id}`,
          source: prev,
          target: id,
          exact: true,
          kind: "handoff",
          label: "handles",
        });
      }
      lastInBranch.set(child, id);
      addBranch(child);
    } else if (e.type === "branch_frozen") {
      const target = lastInBranch.get(branch);
      const n = nodes.find((x) => x.id === target);
      if (n) {
        n.tone = "frozen";
        n.kind = "frozen";
        n.sub = `${n.sub.replace("REFUSED · ", "FROZEN · ")} · Gate`;
      }
    }
  }

  return {
    nodes,
    edges: edges.filter((x) => ids.has(x.source) && ids.has(x.target)),
    branches,
  };
}

/** Compute upstream + downstream connected node IDs for interactive lineage tracing. */
export function lineageFor(nodeId: string, edges: { source: string; target: string }[]): Set<string> {
  const reach = new Set<string>([nodeId]);
  const up = [nodeId];
  while (up.length) {
    const cur = up.pop()!;
    for (const e of edges) {
      if (e.target === cur && !reach.has(e.source)) {
        reach.add(e.source);
        up.push(e.source);
      }
    }
  }
  const down = [nodeId];
  while (down.length) {
    const cur = down.pop()!;
    for (const e of edges) {
      if (e.source === cur && !reach.has(e.target)) {
        reach.add(e.target);
        down.push(e.target);
      }
    }
  }
  return reach;
}

/** Return the most interesting node to auto-focus for "Taint path" mode (frozen > refused > handoff). */
export function defaultTaintFocus(nodes: PNode[]): string | null {
  return (
    nodes.find((n) => n.kind === "frozen")?.id ??
    nodes.find((n) => n.kind === "refused")?.id ??
    nodes.find((n) => n.kind === "handoff")?.id ??
    null
  );
}

/**
 * Pure deterministic layout supporting two clean, non-overlapping modes:
 * - `swimlanes`: vertical branch columns with dedicated header bands and generous row gaps.
 * - `flow`: left-to-right topological causal layers with barycenter vertical ordering.
 */
export function layoutProvenance(
  g: ProvenanceData,
  mode: DagLayoutMode,
): { positions: Map<string, PositionedNode>; lanes: SwimlaneColumn[] } {
  const positions = new Map<string, PositionedNode>();
  const order = [...g.nodes].sort((a, b) => a.seq - b.seq);

  if (mode === "swimlanes") {
    const activeBranches = g.branches.filter((b) => order.some((n) => n.branch === b));
    const rowOf = new Map<string, number>();
    const lastRow = new Map<string, number>();

    for (const n of order) {
      const parentRows = g.edges
        .filter((e) => e.target === n.id)
        .map((e) => (rowOf.get(e.source) ?? -1) + 1);
      const branchRow = lastRow.has(n.branch) ? lastRow.get(n.branch)! + 1 : 0;
      const row = Math.max(branchRow, ...parentRows, 0);
      rowOf.set(n.id, row);
      lastRow.set(n.branch, row);
      if (n.id.startsWith("handoff:")) {
        const child = n.id.slice(8);
        lastRow.set(child, Math.max(lastRow.get(child) ?? -1, row));
      }
    }

    const maxRow = Math.max(0, ...rowOf.values());
    const totalH = SWIMLANE_HEADER_H + (maxRow + 1) * SWIMLANE_ROW + 28;

    const lanes: SwimlaneColumn[] = activeBranches.map((branch, idx) => ({
      branch,
      x: idx * SWIMLANE_COL - 18,
      y: 0,
      w: DAG_NODE_W + 36,
      h: totalH,
      nodeCount: order.filter((n) => n.branch === branch).length,
    }));

    for (const n of order) {
      const col = Math.max(0, activeBranches.indexOf(n.branch));
      const row = rowOf.get(n.id) ?? 0;
      positions.set(n.id, {
        id: n.id,
        x: col * SWIMLANE_COL,
        y: SWIMLANE_HEADER_H + 14 + row * SWIMLANE_ROW,
        w: DAG_NODE_W,
        h: DAG_NODE_H,
        layer: row,
      });
    }

    return { positions, lanes };
  }

  // Left-to-right causal flow layout (Sugiyama-style longest-path rank + barycenter ordering)
  const layerOf = new Map<string, number>();
  for (const n of order) {
    const parentLayers = g.edges
      .filter((e) => e.target === n.id)
      .map((e) => (layerOf.get(e.source) ?? -1) + 1);
    layerOf.set(n.id, Math.max(0, ...parentLayers));
  }

  const byLayer = new Map<number, PNode[]>();
  for (const n of order) {
    const l = layerOf.get(n.id) ?? 0;
    const arr = byLayer.get(l) ?? [];
    arr.push(n);
    byLayer.set(l, arr);
  }

  const maxLayer = Math.max(0, ...byLayer.keys());
  const yIndex = new Map<string, number>();

  // First pass: assign initial row indices ordered by branch then seq.
  for (let l = 0; l <= maxLayer; l++) {
    const group = (byLayer.get(l) ?? []).sort((a, b) => {
      const bi = g.branches.indexOf(a.branch) - g.branches.indexOf(b.branch);
      return bi !== 0 ? bi : a.seq - b.seq;
    });
    group.forEach((n, idx) => yIndex.set(n.id, idx));
    byLayer.set(l, group);
  }

  // Barycenter pass to reduce edge crossings left-to-right.
  for (let l = 1; l <= maxLayer; l++) {
    const group = byLayer.get(l) ?? [];
    group.sort((a, b) => {
      const avg = (id: string) => {
        const ps = g.edges.filter((e) => e.target === id).map((e) => yIndex.get(e.source));
        const valid = ps.filter((v): v is number => v !== undefined);
        return valid.length ? valid.reduce((x, y) => x + y, 0) / valid.length : (yIndex.get(id) ?? 0);
      };
      const diff = avg(a.id) - avg(b.id);
      return diff !== 0 ? diff : a.seq - b.seq;
    });
    group.forEach((n, idx) => yIndex.set(n.id, idx));
  }

  // Vertically center each column against the tallest column for visual symmetry.
  const maxRows = Math.max(1, ...[...byLayer.values()].map((a) => a.length));
  const maxHeight = (maxRows - 1) * FLOW_ROW;

  for (let l = 0; l <= maxLayer; l++) {
    const group = byLayer.get(l) ?? [];
    const colHeight = Math.max(0, (group.length - 1) * FLOW_ROW);
    const offsetY = (maxHeight - colHeight) / 2;
    group.forEach((n, idx) => {
      positions.set(n.id, {
        id: n.id,
        x: l * FLOW_COL,
        y: offsetY + idx * FLOW_ROW,
        w: DAG_NODE_W,
        h: DAG_NODE_H,
        layer: l,
      });
    });
  }

  return { positions, lanes: [] };
}
