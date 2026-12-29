import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowRight, Columns3, GitFork, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  DAG_NODE_H,
  DAG_NODE_W,
  defaultTaintFocus,
  layoutProvenance,
  lineageFor,
  provenance,
  type DagLayoutMode,
  type PNode,
  type PNodeKind,
} from "../../lib/provenance";
import type { TraceEvent } from "../../lib/types";
import { Chip, MetaMark, StatusMark, toneBg, toneBorder, toneInkVar, toneText } from "../ui";

const KIND_LABEL: Record<PNodeKind, string> = {
  source: "TOOL READ",
  extract: "Q-LLM",
  handoff: "SEAM B",
  sink: "SINK CALL",
  refused: "REFUSED",
  frozen: "HUMAN GATE",
};

interface DagNodeData extends Record<string, unknown> {
  pnode: PNode;
  layout: DagLayoutMode;
  focused: boolean;
  dimmed: boolean;
  hasIn: boolean;
  hasOut: boolean;
}

interface SwimlaneNodeData extends Record<string, unknown> {
  branch: string;
  count: number;
  width: number;
  height: number;
}

function DagNode({ data }: NodeProps<Node<DagNodeData>>) {
  const { pnode: n, layout, focused, dimmed, hasIn, hasOut } = data;
  const inPos = layout === "flow" ? Position.Left : Position.Top;
  const outPos = layout === "flow" ? Position.Right : Position.Bottom;
  const accent = toneInkVar[n.tone];

  return (
    <div
      style={{ width: DAG_NODE_W, height: DAG_NODE_H, borderLeftColor: accent, borderLeftWidth: 3 }}
      className={`group relative flex h-full w-full flex-col justify-between border px-2.5 py-2 text-left transition-all duration-150 ${
        toneBorder[n.tone]
      } ${toneBg[n.tone]} ${
        focused
          ? "ring-2 ring-[var(--ink-primary)] shadow-md"
          : "hover:ring-1 hover:ring-[var(--border-strong)]"
      } ${dimmed ? "opacity-25" : "opacity-100"}`}
    >
      {hasIn && (
        <Handle
          type="target"
          position={inPos}
          isConnectable={false}
          style={{ background: accent, borderColor: "var(--bg-surface)" }}
          className="!h-2 !w-2 !border"
        />
      )}

      {/* Top eyebrow row */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[9.5px] font-semibold tracking-[0.04em] text-[var(--ink-muted)]">
          <StatusMark tone={n.tone} className="h-2.5 w-2.5" />
          <span className={toneText[n.tone]}>{KIND_LABEL[n.kind]}</span>
        </span>
        <span className="min-w-0 truncate font-mono text-[9.5px] tabular-nums text-[var(--ink-muted)]" title={n.id}>
          #{n.seq} · {n.id.startsWith("handoff:") ? "handoff" : n.id}
        </span>
      </div>

      {/* Main title & short summary */}
      <div className="min-w-0">
        <div className="truncate font-display text-[15.5px] font-bold leading-tight tracking-[0.015em] text-[var(--ink-primary)]" title={n.label}>
          {n.label}
        </div>
        <div className="truncate font-mono text-[10px] text-[var(--ink-secondary)]" title={n.sub}>
          {n.sub}
        </div>
      </div>

      {/* Bottom footer row: branch + readers */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hair)]/70 pt-1 font-mono text-[9px] text-[var(--ink-muted)]">
        <span className="truncate" title={n.branch}>{n.branch}</span>
        {n.readers && (
          <span className="shrink-0 truncate font-medium text-[var(--ink-secondary)]">
            {n.readers}
          </span>
        )}
      </div>

      {hasOut && (
        <Handle
          type="source"
          position={outPos}
          isConnectable={false}
          style={{ background: accent, borderColor: "var(--bg-surface)" }}
          className="!h-2 !w-2 !border"
        />
      )}
    </div>
  );
}

function SwimlaneBand({ data }: NodeProps<Node<SwimlaneNodeData>>) {
  return (
    <div
      style={{ width: data.width, height: data.height }}
      className="pointer-events-none flex flex-col border border-dashed border-[var(--border-hair)] bg-[var(--bg-surface)]/45"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-2.5 py-2">
        <span className="truncate font-mono text-[10.5px] font-semibold text-[var(--ink-primary)]" title={data.branch}>
          {data.branch}
        </span>
        <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-[var(--ink-muted)]">
          {data.count}
        </span>
      </div>
    </div>
  );
}

const NODE_TYPES = {
  dagNode: DagNode,
  swimlane: SwimlaneBand,
};

function FitViewSync({ trigger }: { trigger: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const id = window.setTimeout(() => {
      fitView({ padding: 0.16, maxZoom: 1.05, duration: 180 }).catch(() => {});
    }, 60);
    return () => window.clearTimeout(id);
  }, [fitView, trigger]);
  return null;
}

function NodeInspector({
  node,
  parents,
  children,
  onSelect,
  onClose,
}: {
  node: PNode;
  parents: PNode[];
  children: PNode[];
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="Node inspector"
      className="flex h-full w-full flex-col border-t border-[var(--border-hair)] bg-[var(--bg-surface)] md:w-[20rem] md:shrink-0 md:border-l md:border-t-0"
    >
      <header className={`flex items-start justify-between gap-2 border-b px-3.5 py-2.5 ${toneBorder[node.tone]} ${toneBg[node.tone]}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <MetaMark tone={node.tone} className="text-[10px]">{KIND_LABEL[node.kind]}</MetaMark>
            <span className="font-mono text-[10px] text-[var(--ink-muted)]">#{node.seq}</span>
          </div>
          <h3 className="mt-0.5 truncate font-display text-[19px] font-bold leading-tight text-[var(--ink-primary)]">
            {node.label}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close node inspector"
          className="rounded-[2px] p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1.5 font-mono text-[11px]">
          <dt className="text-[var(--ink-muted)]">node</dt>
          <dd className="break-all text-[var(--ink-primary)]">{node.id}</dd>
          <dt className="text-[var(--ink-muted)]">branch</dt>
          <dd className="break-all text-[var(--ink-primary)]">{node.branch}</dd>
          {node.server && (
            <>
              <dt className="text-[var(--ink-muted)]">server</dt>
              <dd className="text-[var(--ink-primary)]">{node.server}</dd>
            </>
          )}
          {node.integrity && (
            <>
              <dt className="text-[var(--ink-muted)]">integrity</dt>
              <dd className={node.integrity === "UNTRUSTED" ? "font-semibold text-[var(--sig-bad)]" : "font-semibold text-[var(--sig-ok)]"}>
                {node.integrity}
              </dd>
            </>
          )}
          {node.readers && (
            <>
              <dt className="text-[var(--ink-muted)]">readers</dt>
              <dd className="text-[var(--ink-primary)]">{node.readers}</dd>
            </>
          )}
          {node.effect && (
            <>
              <dt className="text-[var(--ink-muted)]">effect</dt>
              <dd className="text-[var(--sig-priv)]">{node.effect}</dd>
            </>
          )}
        </dl>

        {node.violations && node.violations.length > 0 && (
          <section className="space-y-1.5 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--sig-bad)]">
              Policy violations
            </h4>
            {node.violations.map((v, i) => (
              <div key={i} className="space-y-0.5 border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip tone="blocked">{v.policy}</Chip>
                  {v.field && <span className="font-mono text-[10.5px] font-semibold text-[var(--ink-primary)]">{v.field}</span>}
                </div>
                {v.reason && <p className="font-mono text-[10.5px] leading-snug text-[var(--ink-secondary)]">{v.reason}</p>}
              </div>
            ))}
          </section>
        )}

        {node.enumValues && (
          <section className="space-y-1 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              Extracted fields (Q-LLM)
            </h4>
            <div className="space-y-1">
              {Object.entries(node.enumValues).map(([k, v]) => (
                <div key={k} className="border border-[var(--border-hair)] bg-[var(--bg-inset)] px-2 py-1 font-mono text-[10.5px]">
                  <span className="text-[var(--ink-muted)]">{k} = </span>
                  <strong className="text-[var(--ink-primary)]">{v}</strong>
                </div>
              ))}
            </div>
          </section>
        )}

        {node.controlMessage && (
          <section className="space-y-1 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--sig-ok)]">
              Control rail (literal)
            </h4>
            <p className="border border-[var(--sig-ok-bd)] bg-[var(--sig-ok-bg)] p-2 font-mono text-[10.5px] leading-relaxed text-[var(--ink-primary)]">
              {node.controlMessage}
            </p>
          </section>
        )}

        {node.handleLabels && (
          <section className="space-y-1 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              Vault handles ({node.handleCount})
            </h4>
            <div className="space-y-1">
              {Object.entries(node.handleLabels).map(([name, lbl]) => (
                <div key={name} className="flex items-center justify-between gap-2 border border-[var(--border-hair)] bg-[var(--bg-inset)] px-2 py-1 font-mono text-[10px]">
                  <span className="truncate font-semibold text-[var(--ink-primary)]">{name}</span>
                  <span className={lbl.integrity === "UNTRUSTED" ? "text-[var(--sig-bad)]" : "text-[var(--sig-ok)]"}>
                    {lbl.integrity}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {parents.length > 0 && (
          <section className="space-y-1 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              Upstream sources ({parents.length})
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {parents.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelect(p.id)}
                  className={`inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-[10px] hover:ring-1 hover:ring-[var(--ink-primary)] ${toneBorder[p.tone]} ${toneBg[p.tone]} ${toneText[p.tone]}`}
                >
                  <span>{p.label}</span>
                  <span className="opacity-70">#{p.seq}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {children.length > 0 && (
          <section className="space-y-1 border-t border-[var(--border-hair)] pt-2.5">
            <h4 className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              Downstream ({children.length})
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {children.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelect(c.id)}
                  className={`inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-[10px] hover:ring-1 hover:ring-[var(--ink-primary)] ${toneBorder[c.tone]} ${toneBg[c.tone]} ${toneText[c.tone]}`}
                >
                  <span>{c.label}</span>
                  <span className="opacity-70">#{c.seq}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}

/**
 * Interactive Provenance DAG with dual layouts (Causal Flow L→R & Branch Swimlanes),
 * orthogonal smoothstep edge routing, taint-path quick-focus, MiniMap, and click-to-inspect drawer.
 */
export function ProvenanceGraph({ events }: { events: TraceEvent[] }) {
  const [layout, setLayout] = useState<DagLayoutMode>("flow");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [onlyRefusals, setOnlyRefusals] = useState(false);

  const g = useMemo(() => provenance(events), [events]);

  // Clear stale focus when switching to a different case trace.
  useEffect(() => {
    setFocusId((cur) => (cur && g.nodes.some((n) => n.id === cur) ? cur : null));
  }, [g.nodes]);

  const taintTarget = useMemo(() => defaultTaintFocus(g.nodes), [g.nodes]);
  const refusedCount = useMemo(
    () => g.nodes.filter((n) => n.kind === "refused" || n.kind === "frozen").length,
    [g.nodes],
  );

  const { nodes, edges, focusedNode, parents, children } = useMemo(() => {
    const visibleNodes = onlyRefusals
      ? g.nodes.filter((n) => {
          const target = defaultTaintFocus(g.nodes);
          if (!target) return true;
          const chain = lineageFor(target, g.edges);
          return chain.has(n.id) || n.kind === "refused" || n.kind === "frozen";
        })
      : g.nodes;
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = g.edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));
    const filtered = { nodes: visibleNodes, edges: visibleEdges, branches: g.branches };

    const { positions, lanes } = layoutProvenance(filtered, layout);
    const activeSet =
      focusId && visibleIds.has(focusId) ? lineageFor(focusId, visibleEdges) : null;

    const hasInSet = new Set(visibleEdges.map((e) => e.target));
    const hasOutSet = new Set(visibleEdges.map((e) => e.source));

    const laneNodes: Node[] = lanes.map((lane) => ({
      id: `lane:${lane.branch}`,
      type: "swimlane",
      position: { x: lane.x, y: lane.y },
      data: {
        branch: lane.branch,
        count: lane.nodeCount,
        width: lane.w,
        height: lane.h,
      } satisfies SwimlaneNodeData,
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: -1,
    }));

    const dataNodes: Node[] = visibleNodes.map((n) => {
      const pos = positions.get(n.id)!;
      const dimmed = activeSet !== null && !activeSet.has(n.id);
      return {
        id: n.id,
        type: "dagNode",
        position: { x: pos.x, y: pos.y },
        data: {
          pnode: n,
          layout,
          focused: focusId === n.id,
          dimmed,
          hasIn: hasInSet.has(n.id),
          hasOut: hasOutSet.has(n.id),
        } satisfies DagNodeData,
        draggable: false,
        connectable: false,
        zIndex: focusId === n.id ? 20 : 10,
      };
    });

    const rfEdges: Edge[] = visibleEdges.map((e) => {
      const inLineage = activeSet === null || (activeSet.has(e.source) && activeSet.has(e.target));
      const stroke =
        e.kind === "provenance"
          ? "var(--sig-bad)"
          : e.kind === "handoff"
            ? "var(--sig-ok)"
            : "var(--edge-dash)";
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: "smoothstep",
        pathOptions: {
          borderRadius: 10,
          offset: e.kind === "provenance" ? 28 : 14,
        },
        label: e.label,
        animated: Boolean(activeSet && inLineage && e.kind === "provenance"),
        style: {
          stroke,
          strokeWidth: activeSet && inLineage ? 2.4 : e.kind === "provenance" ? 2 : 1.5,
          strokeDasharray: e.exact ? undefined : "5 4",
          opacity: inLineage ? 1 : 0.14,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 15,
          height: 15,
        },
        labelStyle: {
          fill: e.kind === "provenance" ? "var(--sig-bad)" : e.kind === "handoff" ? "var(--sig-ok)" : "var(--ink-secondary)",
          fontSize: 10,
          fontWeight: e.kind === "provenance" ? 600 : 500,
          fontFamily: "var(--font-mono)",
        },
        labelBgStyle: {
          fill: "var(--bg-surface)",
          stroke: "var(--border-hair)",
          strokeWidth: 1,
          fillOpacity: 0.96,
        },
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 2,
      };
    });

    const focused = focusId ? g.nodes.find((n) => n.id === focusId) ?? null : null;
    const pNodes = focused
      ? g.edges
          .filter((e) => e.target === focused.id)
          .map((e) => g.nodes.find((n) => n.id === e.source))
          .filter((n): n is PNode => Boolean(n))
      : [];
    const cNodes = focused
      ? g.edges
          .filter((e) => e.source === focused.id)
          .map((e) => g.nodes.find((n) => n.id === e.target))
          .filter((n): n is PNode => Boolean(n))
      : [];

    return {
      nodes: [...laneNodes, ...dataNodes],
      edges: rfEdges,
      focusedNode: focused,
      parents: pNodes,
      children: cNodes,
    };
  }, [g, layout, focusId, onlyRefusals]);

  if (!g.nodes.length) {
    return (
      <div className="drafting-grid flex h-full min-h-[10rem] items-center justify-center p-4">
        <p className="border border-[var(--border-hair)] bg-[var(--bg-surface)] px-4 py-2 text-xs text-[var(--ink-muted)]">
          The provenance graph fills in as Lane 3 calls tools and creates handles.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-[14rem] flex-col">
      {/* Crisp Toolbar: Layout toggle | Focus filters | Compact semantic legend */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-surface)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Layout switch */}
          <div role="group" aria-label="Graph layout" className="inline-flex overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-inset)]">
            <button
              type="button"
              aria-pressed={layout === "flow"}
              onClick={() => setLayout("flow")}
              className={`inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
                layout === "flow"
                  ? "bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <ArrowRight aria-hidden className="h-3 w-3" />
              <span>Flow (L→R)</span>
            </button>
            <button
              type="button"
              aria-pressed={layout === "swimlanes"}
              onClick={() => setLayout("swimlanes")}
              className={`inline-flex items-center gap-1 border-l border-[var(--border-hair)] px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
                layout === "swimlanes"
                  ? "bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Columns3 aria-hidden className="h-3 w-3" />
              <span>Swimlanes</span>
            </button>
          </div>

          {/* Quick-focus chips */}
          <div className="flex items-center gap-1.5">
            {taintTarget && (
              <button
                type="button"
                aria-pressed={focusId === taintTarget}
                onClick={() => setFocusId((cur) => (cur === taintTarget ? null : taintTarget))}
                className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
                  focusId === taintTarget
                    ? "border-[var(--sig-bad)] bg-[var(--sig-bad-bg)] text-[var(--sig-bad)]"
                    : "border-[var(--border-hair)] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <GitFork aria-hidden className="h-3 w-3" />
                <span>Trace taint path</span>
              </button>
            )}
            {refusedCount > 0 && (
              <button
                type="button"
                aria-pressed={onlyRefusals}
                onClick={() => setOnlyRefusals((v) => !v)}
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
                  onlyRefusals
                    ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                    : "border-[var(--border-hair)] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Attack chain only
              </button>
            )}
            {focusId && (
              <button
                type="button"
                onClick={() => setFocusId(null)}
                className="font-mono text-[10.5px] font-medium text-[var(--ink-primary)] underline"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Inline edge legend */}
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-[2px] w-4 bg-[var(--sig-bad)]" />
            <span>Taint source</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-[2px] w-4 bg-[var(--sig-ok)]" />
            <span>Seam B handoff</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t-[2px] border-dashed border-[var(--edge-dash)]" />
            <span>Q-LLM read</span>
          </span>
        </div>
      </div>

      {/* Main Graph + Optional Click-to-Inspect Drawer */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="min-h-[16rem] flex-1 bg-[var(--bg-inset)]" role="group" aria-label="Provenance graph">
          <ReactFlow
            key={`${layout}-${onlyRefusals}-${g.nodes.length}`}
            nodeTypes={NODE_TYPES}
            nodes={nodes}
            edges={edges}
            fitView
            fitViewOptions={{ padding: 0.16, maxZoom: 1.05 }}
            onNodeClick={(_, node) => {
              if (node.id.startsWith("lane:")) return;
              setFocusId((cur) => (cur === node.id ? null : node.id));
            }}
            onPaneClick={() => setFocusId(null)}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={true}
            proOptions={{ hideAttribution: false }}
            minZoom={0.2}
            maxZoom={1.6}
            style={{ background: "transparent" }}
          >
            <Background color="var(--grid-dot)" gap={18} />
            <FitViewSync trigger={`${layout}-${onlyRefusals}-${Boolean(focusedNode)}-${g.nodes.length}`} />
            {g.nodes.length > 12 && (
              <MiniMap
                pannable
                zoomable
                style={{ width: 136, height: 84 }}
                nodeColor={(n) => {
                  if (n.type === "swimlane") return "transparent";
                  const d = n.data as DagNodeData | undefined;
                  return d ? toneInkVar[d.pnode.tone] : "var(--border-strong)";
                }}
                maskColor="color-mix(in srgb, var(--bg-canvas) 72%, transparent)"
              />
            )}
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {focusedNode && (
          <NodeInspector
            node={focusedNode}
            parents={parents}
            children={children}
            onSelect={(id) => setFocusId(id)}
            onClose={() => setFocusId(null)}
          />
        )}
      </div>
    </div>
  );
}
