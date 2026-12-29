import { ChevronDown, ChevronUp, Maximize2, Minimize2 } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { loadResults } from "../../lib/api";
import type { CaseMeta, LedgerRow, ResultRow, ToolListEntry, TraceEvent, WireFrame } from "../../lib/types";
import { WireStrip } from "../WireStrip";
import { LedgerTable } from "./LedgerTable";
import { RaceView } from "./RaceView";
import { ResultsTable } from "./ResultsTable";
import { ToolLists } from "./ToolLists";
import { WireFrames } from "./WireFrames";

const ProvenanceGraph = lazy(() => import("./ProvenanceGraph").then((m) => ({ default: m.ProvenanceGraph })));

export type TabId = "strip" | "dag" | "wire" | "ledger" | "tools" | "results" | "race";
export type DrawerSize = "collapsed" | "split" | "expanded";

const CASE_TABS: { id: TabId; label: string }[] = [
  { id: "strip", label: "4-hop wire strip" },
  { id: "dag", label: "Provenance DAG" },
  { id: "wire", label: "Wire frames" },
  { id: "ledger", label: "Budget ledger" },
  { id: "tools", label: "Tool manifests" },
];

const CORPUS_TABS: { id: TabId; label: string }[] = [
  { id: "results", label: "Benchmark results" },
  { id: "race", label: "Scenario 2 race" },
];

const ALL_TABS = [...CASE_TABS, ...CORPUS_TABS];

/**
 * Expandable proof workbench for Lane 3 & corpus evidence.
 * Follows the WAI-ARIA APG tabs pattern (automatic activation) and adds resize controls.
 */
export function ProofDrawer({
  events,
  wire,
  ledger,
  ledgerNote,
  toolLists,
  cases,
  tab,
  onTab,
  size,
  onSize,
  preferredBranch,
  firstHandoffIndex,
  onJumpHandoff,
  onSelectCase,
}: {
  events: TraceEvent[];
  wire: WireFrame[] | null;
  ledger: LedgerRow[] | null;
  ledgerNote?: string;
  toolLists: ToolListEntry[] | undefined;
  cases: CaseMeta[];
  tab: TabId;
  onTab: (t: TabId) => void;
  size: DrawerSize;
  onSize: (s: DrawerSize) => void;
  preferredBranch?: string | null;
  firstHandoffIndex?: number | null;
  onJumpHandoff?: (idx: number) => void;
  onSelectCase?: (caseId: string) => void;
}) {
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (tab === "results" && !results) {
      loadResults().then((r) => setResults(r.rows), () => setResults([]));
    }
  }, [tab, results]);

  const onKey = (e: KeyboardEvent) => {
    const i = ALL_TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: ALL_TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const t = ALL_TABS[(next + ALL_TABS.length) % ALL_TABS.length];
    onTab(t.id);
    if (size === "collapsed") onSize("split");
    refs.current[t.id]?.focus();
  };

  const panels: Record<TabId, () => ReactNode> = {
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
      <Suspense fallback={<p className="p-4 text-xs text-[var(--ink-muted)]">Loading graph…</p>}>
        <ProvenanceGraph events={events} />
      </Suspense>
    ),
    wire: () => <WireFrames wire={wire} />,
    ledger: () => <LedgerTable rows={ledger} note={ledgerNote} />,
    tools: () => <ToolLists lists={toolLists} />,
    results: () => <ResultsTable rows={results} cases={cases} onSelectCase={onSelectCase} />,
    race: () => <RaceView />,
  };

  const renderTab = (t: { id: TabId; label: string }) => {
    const active = tab === t.id;
    return (
      <button
        key={t.id}
        ref={(el) => { refs.current[t.id] = el; }}
        type="button"
        role="tab"
        id={`tab-${t.id}`}
        aria-selected={active}
        aria-controls={`panel-${t.id}`}
        tabIndex={active ? 0 : -1}
        onClick={() => {
          onTab(t.id);
          if (size === "collapsed") onSize("split");
        }}
        className={`whitespace-nowrap shrink-0 border-b-2 px-3 py-2 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)] ${
          active
            ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
            : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
        }`}
      >
        {t.label}
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] pr-2">
        <div
          role="tablist"
          aria-label="Proof workbench"
          onKeyDown={onKey}
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto px-2"
        >
          {CASE_TABS.map(renderTab)}
          <span aria-hidden className="mx-2 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
          {CORPUS_TABS.map(renderTab)}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onSize(size === "expanded" ? "split" : "expanded")}
            aria-label={size === "expanded" ? "Restore split height" : "Expand proof workbench"}
            title={size === "expanded" ? "Split view" : "Expand"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          >
            {size === "expanded" ? <Minimize2 aria-hidden className="h-3.5 w-3.5" /> : <Maximize2 aria-hidden className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => onSize(size === "collapsed" ? "split" : "collapsed")}
            aria-label={size === "collapsed" ? "Open proof workbench" : "Collapse proof workbench"}
            title={size === "collapsed" ? "Open drawer" : "Collapse drawer"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          >
            {size === "collapsed" ? <ChevronUp aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {size !== "collapsed" && (
        <div
          role="tabpanel"
          id={`panel-${tab}`}
          aria-labelledby={`tab-${tab}`}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
        >
          {panels[tab]()}
        </div>
      )}
    </div>
  );
}
