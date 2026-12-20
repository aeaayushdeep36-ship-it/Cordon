import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import { provenance } from "../../lib/provenance";
import type { TraceEvent } from "../../lib/types";
import { toneBg, toneBorder, toneText } from "../ui";

const COL = 230;
const ROW = 64;

/** Emerald = TRUSTED, amber = PRIVATE, crimson = UNTRUSTED or refused, blue = frozen at the Human Gate. */
export function ProvenanceGraph({ events }: { events: TraceEvent[] }) {
  const { nodes, edges } = useMemo(() => {
    const g = provenance(events);
    const order = [...g.nodes].sort((a, b) => a.seq - b.seq);
    // Row: one below the previous node of the same branch, and never above the node it came from.
    const rowOf = new Map<string, number>();
    const lastRow = new Map<string, number>();
    for (const n of order) {
      const parents = g.edges.filter((e) => e.target === n.id).map((e) => (rowOf.get(e.source) ?? -1) + 1);
      const row = Math.max(lastRow.has(n.branch) ? lastRow.get(n.branch)! + 1 : 0, ...parents, 0);
      rowOf.set(n.id, row);
      lastRow.set(n.branch, row);
      if (n.id.startsWith("handoff:")) lastRow.set(n.id.slice(8), row);
    }
    const nodes: Node[] = order.map((n) => ({
      id: n.id,
      position: { x: g.branches.indexOf(n.branch) * COL, y: rowOf.get(n.id)! * ROW },
      data: {
        label: (
          <div className="text-left">
            <div className={`text-[11px] font-semibold ${toneText[n.tone]}`}>{n.label}</div>
            <div className="truncate font-mono text-[9px] text-zinc-400" title={n.sub}>{n.sub}</div>
            <div className="truncate font-mono text-[9px] text-zinc-500">{n.id} · {n.branch}</div>
          </div>
        ),
      },
      className: `!w-[210px] !rounded !border !px-2 !py-1 ${toneBorder[n.tone]} ${toneBg[n.tone]} !bg-zinc-900`,
      draggable: false,
      connectable: false,
    }));
    const edges: Edge[] = g.edges.map((e) => ({
      id: e.id, source: e.source, target: e.target, label: e.label,
      animated: false,
      style: { stroke: e.exact ? "#a1a1aa" : "#52525b", strokeDasharray: e.exact ? undefined : "4 3" },
      markerEnd: { type: MarkerType.ArrowClosed, color: e.exact ? "#a1a1aa" : "#52525b" },
      labelStyle: { fill: "#a1a1aa", fontSize: 10 },
      labelBgStyle: { fill: "#18181b" },
    }));
    return { nodes, edges };
  }, [events]);

  if (!nodes.length) return <p className="p-3 text-sm text-zinc-500">The graph fills in as Lane 3 calls tools.</p>;
  return (
    <div className="flex h-full min-h-[14rem] flex-col">
      <p className="px-3 pt-1 text-[11px] text-zinc-400">
        Columns are branches. Solid arrows: exact provenance (the sources the Reference Monitor reported, and handoffs). Dashed: the Q-LLM reads the call before it.
      </p>
      <div className="min-h-0 flex-1" role="group" aria-label="Provenance graph">
        <ReactFlow key={nodes.length} nodes={nodes} edges={edges} fitView nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
          proOptions={{ hideAttribution: false }} minZoom={0.2} style={{ background: "transparent" }}>
          <Background color="#27272a" gap={16} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
