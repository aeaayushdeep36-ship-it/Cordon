import { useCallback, useEffect, useMemo, useState } from "react";
import { BranchList } from "./components/BranchList";
import { BudgetGauge } from "./components/BudgetGauge";
import { CaseHeader } from "./components/CaseHeader";
import { GateModal } from "./components/GateModal";
import { LanePanel } from "./components/LanePanel";
import { TopBar, type Mode } from "./components/TopBar";
import { ProofDrawer, type TabId } from "./components/proof/ProofDrawer";
import { loadBundle, loadIndex } from "./lib/api";
import { budgetUsage } from "./lib/derive";
import { useTracePlayer } from "./lib/player";
import { useServerRun } from "./lib/serverRun";
import { LANES, type CaseMeta, type GateCard, type Lane, type TraceBundle, type TraceEvent, type TraceIndex } from "./lib/types";

type Bundles = Partial<Record<Lane, TraceBundle>>;
const isGate = (e: TraceEvent) => e.type === "branch_frozen";

/** Ledger rows written up to the last visible event, so the table fills in with the replay. */
function ledgerSoFar(rows: TraceBundle["ledger"], visible: TraceEvent[]) {
  const until = visible.at(-1)?.ts ?? 0;
  return rows.filter((r) => r.created_at <= until).map((r) => (r.updated_at > until ? { ...r, state: "RESERVED" as const } : r));
}

function initialCase(): string {
  return new URLSearchParams(location.search).get("case") ?? "A01";
}

function unavailableText(meta: CaseMeta, lane: Lane): string {
  if (lane !== "cordon" && !meta.baseline_live) {
    return "Not run on this lane. Under the benchmark plan (Option A) the baseline lanes run 8 of the 20 cases live.";
  }
  return "No live recording yet. Every case is recorded live on the frozen runtime during the benchmark runs.";
}

export default function App() {
  const [index, setIndex] = useState<TraceIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [caseId, setCaseId] = useState(initialCase);
  const [bundles, setBundles] = useState<Bundles>({});
  // Deep links: ?mode=server opens the server view; &run=replay|live also starts that run once.
  const [mode, setMode] = useState<Mode>(() => (new URLSearchParams(location.search).get("mode") === "server" ? "server" : "replay"));
  const [autoRun] = useState(() => new URLSearchParams(location.search).get("run"));
  const [playing, setPlaying] = useState(() => new URLSearchParams(location.search).get("autoplay") === "1");
  const [stepMs, setStepMs] = useState(450);
  const [resetKey, setResetKey] = useState(0);
  const [skipKey, setSkipKey] = useState(0);
  const [serverGate, setServerGate] = useState<GateCard | null>(null);
  // gate_id -> when this browser first received the card (drives the 60 s countdown).
  const [seenGates, setSeenGates] = useState<ReadonlyMap<string, number>>(new Map());
  const [tab, setTab] = useState<TabId>(() => (new URLSearchParams(location.search).get("tab") as TabId | null) ?? "strip");
  const server = useServerRun();

  useEffect(() => { loadIndex().then(setIndex, (e: unknown) => setLoadError(String(e))); }, []);

  const meta = index?.cases.find((c) => c.id === caseId) ?? index?.cases[0];

  useEffect(() => {
    if (!meta) return;
    let cancelled = false;
    setBundles({});
    Promise.all((meta.traces ?? []).map((lane) => loadBundle(meta.id, lane))).then(
      (list) => { if (!cancelled) setBundles(Object.fromEntries(list.map((b) => [b.lane, b]))); },
      (e: unknown) => { if (!cancelled) setLoadError(String(e)); },
    );
    const url = new URL(location.href);
    url.searchParams.set("case", meta.id);
    history.replaceState(null, "", url);
    return () => { cancelled = true; };
  }, [meta]);

  const controls = { playing, stepMs, resetKey, skipKey };
  const p1 = useTracePlayer(bundles.lane1?.events ?? null, controls);
  const p2 = useTracePlayer(bundles.lane2?.events ?? null, controls);
  const p3 = useTracePlayer(bundles.cordon?.events ?? null, controls, isGate);
  const visible: Record<Lane, TraceEvent[]> = { lane1: p1.visible, lane2: p2.visible, cordon: mode === "server" ? server.events : p3.visible };

  // Server runs: open the gate card as soon as a branch freezes there.
  useEffect(() => {
    if (mode !== "server") return;
    const frozen = server.events.filter(isGate).map((e) => e.gate as GateCard);
    const next = frozen.find((g) => !seenGates.has(g.gate_id));
    if (next) {
      setSeenGates((s) => new Map(s).set(next.gate_id, Date.now()));
      // A second gate must not replace one the person is reading: it stays reachable from the
      // branch list ("Review the Human Gate").
      setServerGate((open) => open ?? next);
    }
  }, [mode, server.events, seenGates]);

  const effects = bundles.cordon?.effects ?? bundles.lane1?.effects ?? {};
  const cordonUsed = budgetUsage(visible.cordon, "cordon", effects);
  const recordedDecision = useMemo(() => {
    const gate = p3.held?.gate as GateCard | undefined;
    const d = bundles.cordon?.events.find((e) => e.type === "gate_decided" && e.gate_id === gate?.gate_id);
    return d ? `${String(d.decision)}${d.decided_by ? ` (${String(d.decided_by)})` : ""}` : null;
  }, [p3.held, bundles.cordon]);

  const [autoStarted, setAutoStarted] = useState(false);
  useEffect(() => {
    if (autoStarted || mode !== "server" || !meta || (autoRun !== "live" && autoRun !== "replay")) return;
    setAutoStarted(true);
    server.start(meta.id, autoRun);
  }, [autoStarted, mode, meta, autoRun, server]);

  // A refused or rate-limited live run falls back to the static verified replay of the same case.
  useEffect(() => {
    if (server.status !== "fallback") return;
    setMode("replay");
    setResetKey((k) => k + 1);
    setPlaying(true);
  }, [server.status]);

  const changeMode = useCallback((m: Mode) => {
    setMode(m);
    setPlaying(false);
    if (m === "replay") server.stop();
  }, [server]);

  if (loadError) return <p role="alert" className="p-8 text-red-300">Could not load the replay files: {loadError}</p>;
  if (!index || !meta) return <p role="status" className="p-8 text-zinc-400">Loading recorded runs…</p>;

  // Open the first gate that still needs a decision (else the latest one, to read its outcome).
  const reviewGate = () => {
    const decided = new Set(server.events.filter((e) => e.type === "gate_decided").map((e) => String(e.gate_id)));
    const gates = server.events.filter(isGate).map((e) => e.gate as GateCard);
    const target = gates.find((g) => !decided.has(g.gate_id)) ?? gates.at(-1);
    if (target) setServerGate(target);
  };

  const footer = (lane: Lane) => {
    if (lane === "cordon" && mode === "server") {
      return server.llm === "live"
        ? `Server run ${server.runId ?? ""} · live model calls on Groq, live policy, ledger, MCP servers and Human Gate`
        : `Server run ${server.runId ?? ""} · recorded model outputs, live policy, ledger, MCP servers and Human Gate`;
    }
    const b = bundles[lane];
    return b ? `Replay of ${b.fixture} · runtime ${b.git_sha?.slice(0, 7) ?? "?"} · model outputs recorded, everything else re-run` : null;
  };

  return (
    <div className="flex min-h-full flex-col lg:h-full">
      <TopBar cases={index.cases} caseId={meta.id} onCase={(id) => { server.stop(); setServerGate(null); setSeenGates(new Map()); setCaseId(id); setPlaying(false); }} mode={mode} onMode={changeMode}
        playing={playing} onPlay={() => setPlaying((v) => !v)}
        onRestart={() => { setResetKey((k) => k + 1); setPlaying(true); }}
        onSkip={() => setSkipKey((k) => k + 1)} stepMs={stepMs} onStepMs={setStepMs}
        gauge={<BudgetGauge budget={meta.budget} used={cordonUsed} label="Cordon shared effect budget" />} />
      <CaseHeader meta={meta} />

      {mode === "server" && (
        <div role="status" className="flex flex-wrap items-center gap-3 border-b border-zinc-800 px-4 py-2 text-sm">
          <button type="button" onClick={() => server.start(meta.id)} disabled={server.status === "waking" || server.status === "running" || !meta.traces?.includes("cordon")}
            className="rounded bg-zinc-100 px-3 py-1 text-sm font-medium text-zinc-900 disabled:opacity-50">
            Run {meta.id} with recorded model outputs
          </button>
          <button type="button" onClick={() => server.start(meta.id, "live")} disabled={server.status === "waking" || server.status === "running"}
            className="rounded border border-zinc-600 px-3 py-1 text-sm text-zinc-100 disabled:opacity-50">
            Run {meta.id} live on Groq
          </button>
          <span className="text-zinc-400">
            {server.notice && <span className="mr-2 text-amber-300">{server.notice}</span>}
            {server.status === "idle" && "Runs the Cordon lane on the backend. Recorded model outputs use no API quota; live runs use the leftover free Groq quota and fall back to the recording when it is off or used up. You decide the Human Gate."}
            {server.status === "waking" && "Waking the runtime. The free tier sleeps after 15 minutes and can take about a minute."}
            {server.status === "running" && "Running…"}
            {server.status === "finished" && "Finished."}
            {server.status === "failed" && <span className="text-red-300">Failed: {server.error}</span>}
          </span>
        </div>
      )}

      {mode === "replay" && server.notice && (
        <p role="status" className="border-b border-zinc-800 px-4 py-2 text-sm text-amber-300">{server.notice}</p>
      )}

      <main className="grid min-h-0 flex-1 gap-2 p-2 lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)_auto]">
        {LANES.map((lane) => (
          <LanePanel key={lane} lane={lane} meta={meta} events={visible[lane]} effects={effects}
            unavailable={(mode === "server" && lane === "cordon") || bundles[lane] ? undefined : unavailableText(meta, lane)}
            footer={footer(lane)}>
            {lane === "cordon" && <BranchList events={visible.cordon} onReviewGate={mode === "server" ? reviewGate : undefined} />}
          </LanePanel>
        ))}
        <section aria-label="Proof drawer" className="h-72 min-h-0 overflow-hidden rounded border border-zinc-800 bg-zinc-900/60 lg:col-span-3">
          <ProofDrawer tab={tab} onTab={setTab} events={visible.cordon} cases={index.cases}
            wire={mode === "server" ? null : bundles.cordon?.wire ?? null}
            ledger={mode === "server" ? null : bundles.cordon ? ledgerSoFar(bundles.cordon.ledger, visible.cordon) : null}
            ledgerNote={mode === "server" ? "The ledger of a server run stays on the backend; its effects show in the budget gauge." : undefined}
            toolLists={mode === "server" ? undefined : bundles.cordon?.tool_lists} />
        </section>
      </main>

      {mode === "replay" && p3.held && (
        <GateModal key={p3.held.seq} card={p3.held.gate as GateCard} firstSeenAt={Date.now()}
          mode={{ kind: "replay", recorded: recordedDecision, onContinue: p3.release }} />
      )}
      {mode === "server" && serverGate && (
        <GateModal key={serverGate.gate_id} card={serverGate} firstSeenAt={seenGates.get(serverGate.gate_id) ?? Date.now()}
          mode={{ kind: "server", decide: (approve) => server.decide(serverGate, approve), onClose: () => setServerGate(null) }} />
      )}
    </div>
  );
}
