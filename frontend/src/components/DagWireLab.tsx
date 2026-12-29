import { lazy, Suspense, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { LedgerRow, ToolListEntry, TraceEvent, WireFrame } from "../lib/types";
import { WireStrip } from "./WireStrip";
import { LedgerTable } from "./proof/LedgerTable";
import { ToolLists } from "./proof/ToolLists";
import { WireFrames } from "./proof/WireFrames";

const ProvenanceGraph = lazy(() =>
  import("./proof/ProvenanceGraph").then((m) => ({ default: m.ProvenanceGraph })),
);

export type LabTabId = "strip" | "dag" | "wire" | "ledger" | "tools";

const LAB_TABS: { id: LabTabId; label: string; desc: string }[] = [
  { id: "strip", label: "4-hop wire strip", desc: "Agent 1 → Seam B → Agent 2 → Seam A → MCP" },
  { id: "dag", label: "Provenance DAG", desc: "Interactive causal lineage across branches" },
  { id: "wire", label: "Wire frames", desc: "Verbatim JSON-RPC frames & SHA-256" },
  { id: "ledger", label: "Budget ledger", desc: "Atomic SQLite WAL reservations" },
  { id: "tools", label: "Tool manifests", desc: "Pinned vs. served SHA-256 rug-pull diffs" },
];

/**
 * Full-screen studio lab giving every deep inspection view 100% of the viewport height.
 */
export function DagWireLab({
  tab,
  onTab,
  events,
  wire,
  ledger,
  ledgerNote,
  toolLists,
  preferredBranch,
  firstHandoffIndex,
  onJumpHandoff,
}: {
  tab: LabTabId;
  onTab: (t: LabTabId) => void;
  events: TraceEvent[];
  wire: WireFrame[] | null;
  ledger: LedgerRow[] | null;
  ledgerNote?: string;
  toolLists: ToolListEntry[] | undefined;
  preferredBranch?: string | null;
  firstHandoffIndex?: number | null;
  onJumpHandoff?: (idx: number) => void;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onKey = (e: KeyboardEvent) => {
    const i = LAB_TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: LAB_TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const t = LAB_TABS[(next + LAB_TABS.length) % LAB_TABS.length];
    onTab(t.id);
    refs.current[t.id]?.focus();
  };

  const panels: Record<LabTabId, () => ReactNode> = {
    strip: () => (
      <WireStrip
        events={events}
        wire={wire}
        preferredBranch={preferredBranch}
        firstHandoffIndex={firstHandoffIndex}
        onJumpHandoff={onJumpHandoff}
      />
    ),
    dag: () => (
      <Suspense fallback={<p className="p-6 text-xs text-[var(--ink-muted)]">Loading graph…</p>}>
        <ProvenanceGraph events={events} />
      </Suspense>
    ),
    wire: () => <WireFrames wire={wire} />,
    ledger: () => <LedgerTable rows={ledger} note={ledgerNote} />,
    tools: () => <ToolLists lists={toolLists} />,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
      <div
        role="tablist"
        aria-label="DAG and Wire Lab tools"
        onKeyDown={onKey}
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 pt-2"
      >
        {LAB_TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => { refs.current[t.id] = el; }}
              type="button"
              role="tab"
              id={`lab-tab-${t.id}`}
              aria-selected={active}
              aria-controls={`lab-panel-${t.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => onTab(t.id)}
              className={`flex shrink-0 flex-col items-start border-b-2 px-3 pb-2 pt-1 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                active
                  ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                  : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span className="whitespace-nowrap text-xs font-semibold">{t.label}</span>
              <span className="hidden whitespace-nowrap font-mono text-[9.5px] opacity-75 xl:inline">{t.desc}</span>
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`lab-panel-${tab}`}
        aria-labelledby={`lab-tab-${tab}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
      >
        {panels[tab]()}
      </div>
    </div>
  );
}
