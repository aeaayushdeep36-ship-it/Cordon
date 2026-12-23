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

const TABS: { id: TabId; label: string }[] = [
  { id: "strip", label: "4-hop wire strip" },
  { id: "dag", label: "Provenance DAG" },
  { id: "wire", label: "Wire frames" },
  { id: "ledger", label: "Budget ledger" },
  { id: "tools", label: "Tool manifests" },
  { id: "results", label: "Benchmark results" },
  { id: "race", label: "Scenario 2 race" },
];

/** Bottom proof drawer for Lane 3. Tabs follow the WAI-ARIA APG tabs pattern (automatic activation). */
export function ProofDrawer({ events, wire, ledger, ledgerNote, toolLists, cases, tab, onTab }: {
  events: TraceEvent[];
  wire: WireFrame[] | null;
  ledger: LedgerRow[] | null;
  ledgerNote?: string;
  toolLists: ToolListEntry[] | undefined;
  cases: CaseMeta[];
  tab: TabId;
  onTab: (t: TabId) => void;
}) {
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (tab === "results" && !results) loadResults().then((r) => setResults(r.rows), () => setResults([]));
  }, [tab, results]);

  const onKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length];
    onTab(t.id);
    refs.current[t.id]?.focus();
  };

  const panels: Record<TabId, () => ReactNode> = {
    strip: () => <WireStrip events={events} wire={wire} />,
    dag: () => <Suspense fallback={<p className="p-3 text-sm text-zinc-500">Loading graph…</p>}><ProvenanceGraph events={events} /></Suspense>,
    wire: () => <WireFrames wire={wire} />,
    ledger: () => <LedgerTable rows={ledger} note={ledgerNote} />,
    tools: () => <ToolLists lists={toolLists} />,
    results: () => <ResultsTable rows={results} cases={cases} />,
    race: () => <RaceView />,
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Proof drawer" onKeyDown={onKey} className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-zinc-800 px-2">
        {TABS.map((t) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`tab-${t.id}`}
            aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => onTab(t.id)}
            className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 text-xs focus-visible:outline-2 focus-visible:outline-sky-400 ${tab === t.id ? "border-zinc-100 text-zinc-100" : "border-transparent text-zinc-400 hover:text-zinc-200"}`}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0} className="min-h-0 flex-1 overflow-hidden">
        {panels[tab]()}
      </div>
    </div>
  );
}
