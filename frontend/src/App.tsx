import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BudgetGauge } from "./components/BudgetGauge";
import { DagWireLab, type LabTabId } from "./components/DagWireLab";
import { GateModal } from "./components/GateModal";
import { GuidedWalkthrough } from "./components/GuidedWalkthrough";
import { OutboxComparison } from "./components/OutboxComparison";
import type { Theme } from "./components/ThemeToggle";
import { TopBar, type Mode, type StudioView } from "./components/TopBar";
import { RaceView } from "./components/proof/RaceView";
import { ResultsTable } from "./components/proof/ResultsTable";
import { MetaMark } from "./components/ui";
import { loadBundle, loadIndex, loadResults } from "./lib/api";
import { summarizeTrace } from "./lib/bench";
import { budgetUsage } from "./lib/derive";
import { useServerRun } from "./lib/serverRun";
import { buildWalkthroughSteps } from "./lib/story";
import {
  type CaseMeta,
  type GateCard,
  type Lane,
  type ResultRow,
  type TraceBundle,
  type TraceEvent,
  type TraceIndex,
} from "./lib/types";

type Bundles = Partial<Record<Lane, TraceBundle>>;
const isGate = (e: TraceEvent) => e.type === "branch_frozen";
const LAB_TABS: LabTabId[] = ["strip", "dag", "wire", "ledger", "tools"];

const FEATURED_CASES: { id: string; short: string }[] = [
  { id: "A01", short: "A01 · Repo leak" },
  { id: "A07", short: "A07 · Payee swap" },
  { id: "A09", short: "A09 · BCC + Rug pull" },
  { id: "B01", short: "B01 · Benign" },
];

function initialCase(): string {
  return new URLSearchParams(location.search).get("case") ?? "A01";
}

function initialView(): { view: StudioView; labTab: LabTabId } {
  const t = new URLSearchParams(location.search).get("tab");
  if (t === "results") return { view: "benchmark", labTab: "strip" };
  if (t === "race") return { view: "race", labTab: "strip" };
  if (t && LAB_TABS.includes(t as LabTabId)) return { view: "lab", labTab: t as LabTabId };
  return { view: "bench", labTab: "strip" };
}

function initialTheme(): Theme {
  try {
    return localStorage.getItem("cordon-theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function caseGroups(cases: CaseMeta[]) {
  return {
    attacks: cases.filter((c) => c.kind === "attack"),
    benign: cases.filter((c) => c.kind === "benign"),
  };
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [index, setIndex] = useState<TraceIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [caseId, setCaseId] = useState(initialCase);
  const [bundles, setBundles] = useState<Bundles>({});
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const [resultsError, setResultsError] = useState<string | null>(null);

  const initRoute = useMemo(initialView, []);
  const [view, setView] = useState<StudioView>(initRoute.view);
  const [labTab, setLabTab] = useState<LabTabId>(initRoute.labTab);

  // Deep links: ?mode=server opens the server view; &run=replay|live also starts that run once.
  const [mode, setMode] = useState<Mode>(() =>
    new URLSearchParams(location.search).get("mode") === "server" ? "server" : "replay",
  );
  const [autoRun] = useState(() => new URLSearchParams(location.search).get("run"));
  const [autoplay] = useState(() => new URLSearchParams(location.search).get("autoplay") === "1");

  // Guided Walkthrough state
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(autoplay);
  const [speedMs, setSpeedMs] = useState(2600);

  // Human Gate dialogs & Task prompt popover
  const [replayGateOpen, setReplayGateOpen] = useState(false);
  const [serverGate, setServerGate] = useState<GateCard | null>(null);
  const [seenGates, setSeenGates] = useState<ReadonlySet<string>>(new Set());
  const [taskOpen, setTaskOpen] = useState(false);
  const server = useServerRun();

  // Keep <html class="dark"> and localStorage synced with Daylight Studio (default) / Dark Studio.
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem("cordon-theme", theme);
    } catch {
      /* ignore storage restrictions */
    }
  }, [theme]);

  useEffect(() => {
    loadIndex().then(setIndex, (e: unknown) => setLoadError(String(e)));
  }, []);

  // Lazily load benchmark results when Benchmark view is opened.
  useEffect(() => {
    if (view !== "benchmark" || results || resultsError) return;
    loadResults().then(
      (f) => setResults(f.rows),
      (e: unknown) => setResultsError(String(e)),
    );
  }, [view, results, resultsError]);

  const meta = index?.cases.find((c) => c.id === caseId) ?? index?.cases[0];

  // Load real recorded trace bundles whenever active case changes.
  useEffect(() => {
    if (!meta) return;
    let cancelled = false;
    setBundles({});
    setStepIndex(0);
    setReplayGateOpen(false);
    setPlaying(autoplay && mode === "replay");
    Promise.all((meta.traces ?? []).map((lane) => loadBundle(meta.id, lane))).then(
      (list) => {
        if (!cancelled) setBundles(Object.fromEntries(list.map((b) => [b.lane, b])));
      },
      (e: unknown) => {
        if (!cancelled) setLoadError(String(e));
      },
    );
    const url = new URL(location.href);
    url.searchParams.set("case", meta.id);
    history.replaceState(null, "", url);
    return () => {
      cancelled = true;
    };
  }, [meta, autoplay, mode]);

  // Sync ?tab= parameter cleanly with current Studio View.
  useEffect(() => {
    const url = new URL(location.href);
    if (view === "benchmark") url.searchParams.set("tab", "results");
    else if (view === "race") url.searchParams.set("tab", "race");
    else if (view === "lab") url.searchParams.set("tab", labTab);
    else url.searchParams.delete("tab");
    history.replaceState(null, "", url);
  }, [view, labTab]);

  const cordonEvents = mode === "server" ? server.events : (bundles.cordon?.events ?? []);
  const eventsByLane: Partial<Record<Lane, TraceEvent[]>> = useMemo(
    () => ({
      lane1: bundles.lane1?.events,
      lane2: bundles.lane2?.events,
      cordon: cordonEvents,
    }),
    [bundles, cordonEvents],
  );

  const walkthroughSteps = useMemo(
    () => (meta ? buildWalkthroughSteps(meta, cordonEvents, mode === "server" ? null : bundles.cordon?.wire) : []),
    [meta, cordonEvents, mode, bundles.cordon],
  );

  const cordonSummary = useMemo(
    () => (meta ? summarizeTrace(meta, cordonEvents) : null),
    [meta, cordonEvents],
  );

  const effects: Record<string, string> =
    mode === "server" ? {} : (bundles.cordon?.effects ?? bundles.lane1?.effects ?? {});
  const cordonUsed = budgetUsage(cordonEvents, "cordon", effects);

  const replayGateEvent = useMemo(
    () => bundles.cordon?.events.find(isGate) ?? null,
    [bundles.cordon],
  );
  const replayGateCard = replayGateEvent?.gate as GateCard | undefined;
  const recordedDecision = useMemo(() => {
    if (!replayGateCard) return null;
    const d = bundles.cordon?.events.find(
      (e) => e.type === "gate_decided" && e.gate_id === replayGateCard.gate_id,
    );
    return d ? `${String(d.decision)}${d.decided_by ? ` (${String(d.decided_by)})` : ""}` : null;
  }, [replayGateCard, bundles.cordon]);

  // Keyboard navigation on Story view (ignored inside inputs/selects/buttons/dialogs).
  useEffect(() => {
    if (view !== "bench" || walkthroughSteps.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea" || tag === "button") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        setStepIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        setStepIndex((i) => Math.min(walkthroughSteps.length - 1, i + 1));
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((v) => {
          if (!v && stepIndex >= walkthroughSteps.length - 1) {
            setStepIndex(0);
          }
          return !v;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, walkthroughSteps.length, stepIndex]);

  // Server runs: open the gate card as soon as a branch freezes there.
  useEffect(() => {
    if (mode !== "server") return;
    const frozen = server.events.filter(isGate).map((e) => e.gate as GateCard);
    const next = frozen.find((g) => !seenGates.has(g.gate_id));
    if (next) {
      setSeenGates((s) => new Set(s).add(next.gate_id));
      setServerGate(next);
    }
  }, [mode, server.events, seenGates]);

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
    setStepIndex(0);
    setPlaying(true);
  }, [server.status]);

  const changeMode = useCallback(
    (m: Mode) => {
      setMode(m);
      setPlaying(false);
      setReplayGateOpen(false);
      if (m === "replay") server.stop();
    },
    [server],
  );

  const handleSelectCase = useCallback((id: string, switchToStory = false) => {
    setCaseId(id);
    setPlaying(false);
    setStepIndex(0);
    setReplayGateOpen(false);
    setServerGate(null);
    setTaskOpen(false);
    if (mode === "server") server.stop();
    if (switchToStory) setView("bench");
  }, [mode, server]);

  // Dismiss Task prompt popover on Escape.
  useEffect(() => {
    if (!taskOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTaskOpen(false);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [taskOpen]);

  const handleOpenLab = useCallback((nextTab: LabTabId = "strip") => {
    setLabTab(nextTab);
    setPlaying(false);
    setView("lab");
  }, []);

  const handleOpenGate = useCallback(() => {
    if (mode === "server") {
      const last = server.events.filter(isGate).at(-1);
      if (last) setServerGate(last.gate as GateCard);
      return;
    }
    if (replayGateCard) {
      setPlaying(false);
      setReplayGateOpen(true);
    }
  }, [mode, server.events, replayGateCard]);

  if (loadError) {
    return (
      <p role="alert" className="p-8 font-mono text-sm text-[var(--sig-bad)]">
        Could not load the replay files: {loadError}
      </p>
    );
  }
  if (!index || !meta) {
    return (
      <p role="status" className="p-8 font-mono text-sm text-[var(--ink-muted)]">
        Loading recorded runs…
      </p>
    );
  }

  const { attacks, benign } = caseGroups(index.cases);
  const showPlacard = view === "bench" || view === "lab";
  const isAttack = meta.kind === "attack";
  const hasFrozenGate = mode === "server" ? server.events.some(isGate) : Boolean(replayGateCard);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)] lg:h-screen lg:overflow-hidden">
      <TopBar
        view={view}
        onView={(v) => {
          if (v !== "bench") setPlaying(false);
          setView(v);
        }}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
      />

      {/* Slim Scenario Switcher Bar — shown on Story & Technical Lab */}
      {showPlacard && (
        <section
          aria-label="Active scenario"
          className="shrink-0 border-b border-[var(--border-hair)] bg-[var(--bg-surface)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
            {/* Case identity */}
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <MetaMark tone={isAttack ? "blocked" : "ok"}>
                {isAttack ? "Attack" : "Benign"}
              </MetaMark>
              <h1 className="font-display text-[24px] font-bold leading-none tracking-[0.02em] text-[var(--ink-primary)]">
                {meta.id}
              </h1>
              <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                {meta.title}
              </span>
            </div>

            {/* Case selector + Mode toggle */}
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                <span className="sr-only sm:not-sr-only">Case</span>
                <select
                  aria-label="Select benchmark case"
                  value={meta.id}
                  onChange={(e) => handleSelectCase(e.target.value)}
                  className="h-7 max-w-[18rem] rounded-[3px] border border-[var(--border-strong)] bg-[var(--bg-inset)] px-2 font-mono text-[11px] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
                >
                  <optgroup label={`Attacks (${attacks.length})`}>
                    {attacks.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id} · {c.team} · {c.title}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={`Benign (${benign.length})`}>
                    {benign.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id} · {c.team} · {c.title}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>

              <div
                role="radiogroup"
                aria-label="Execution mode"
                className="inline-flex h-7 overflow-hidden rounded-[3px] border border-[var(--border-strong)] bg-[var(--bg-inset)]"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "replay"}
                  onClick={() => changeMode("replay")}
                  className={`whitespace-nowrap px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)] ${
                    mode === "replay"
                      ? "bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Verified replay
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "server"}
                  onClick={() => changeMode("server")}
                  className={`whitespace-nowrap px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)] ${
                    mode === "server"
                      ? "bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Run on server
                </button>
              </div>
            </div>
          </div>

          {/* Utility row: Featured showcase pills + expandable Task + Budget gauge */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="Featured scenarios">
              <span className="mr-1 font-mono text-[10px] text-[var(--ink-muted)]">Try:</span>
              {FEATURED_CASES.map((fc) => {
                const active = meta.id === fc.id;
                return (
                  <button
                    key={fc.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectCase(fc.id)}
                    className={`whitespace-nowrap rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                      active
                        ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                        : "border-[var(--border-hair)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {fc.short}
                  </button>
                );
              })}
            </div>

            <div className="relative flex max-w-full flex-wrap items-center gap-x-4 gap-y-1">
              <button
                type="button"
                aria-expanded={taskOpen}
                onClick={() => setTaskOpen((v) => !v)}
                className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
              >
                <ChevronRight
                  aria-hidden
                  className={`h-3 w-3 shrink-0 transition-transform ${taskOpen ? "rotate-90" : ""}`}
                />
                <span>Task prompt</span>
              </button>
              {taskOpen && (
                <>
                  <div
                    aria-hidden
                    onClick={() => setTaskOpen(false)}
                    className="fixed inset-0 z-30"
                  />
                  <div
                    role="region"
                    aria-label="Task prompt"
                    className="instrument-plate absolute right-0 top-full z-40 mt-2 w-[min(34rem,calc(100vw-2rem))] border border-[var(--border-strong)] p-3"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
                        {meta.id} task prompt
                      </span>
                      <button
                        type="button"
                        onClick={() => setTaskOpen(false)}
                        className="font-mono text-[10px] text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)]"
                      >
                        Close
                      </button>
                    </div>
                    <p className="font-mono text-[11px] leading-relaxed text-[var(--ink-primary)]">
                      {meta.task}
                    </p>
                  </div>
                </>
              )}
              <div className="max-w-full overflow-x-auto">
                <BudgetGauge budget={meta.budget} used={cordonUsed} label="Cordon budget" />
              </div>
            </div>
          </div>

          {/* Server mode controls or fallback notice */}
          {mode === "server" && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border-hair)] bg-[var(--bg-surface)] px-4 py-2 text-xs"
            >
              <button
                type="button"
                onClick={() => server.start(meta.id)}
                disabled={
                  server.status === "waking" ||
                  server.status === "running" ||
                  !meta.traces?.includes("cordon")
                }
                className="h-7 rounded-[3px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3 text-[11px] font-medium text-[var(--bg-surface)] disabled:opacity-45"
              >
                Run {meta.id} (recorded model outputs)
              </button>
              <button
                type="button"
                onClick={() => server.start(meta.id, "live")}
                disabled={server.status === "waking" || server.status === "running"}
                className="h-7 rounded-[3px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
              >
                Run {meta.id} live on Groq
              </button>
              <span className="text-[11px] text-[var(--ink-secondary)]">
                {server.notice && (
                  <span className="mr-2 font-medium text-[var(--sig-priv)]">{server.notice}</span>
                )}
                {server.status === "idle" &&
                  "Runs Cordon live on the backend with real policy, ledger, MCP servers, and Human Gate."}
                {server.status === "waking" &&
                  "Waking the runtime (free tier can take about a minute after sleeping)…"}
                {server.status === "running" && "Running…"}
                {server.status === "finished" && "Finished."}
                {server.status === "failed" && (
                  <span className="text-[var(--sig-bad)]">Failed: {server.error}</span>
                )}
              </span>
            </div>
          )}
          {mode === "replay" && server.notice && (
            <div
              role="status"
              className="border-t border-[var(--sig-priv-bd)] bg-[var(--sig-priv-bg)] px-4 py-1.5 text-[11px] font-medium text-[var(--sig-priv)]"
            >
              {server.notice}
            </div>
          )}
        </section>
      )}

      {/* Main Studio Surface */}
      <main className="flex min-h-0 flex-1 flex-col">
        {view === "bench" && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[82rem] flex-col gap-3 px-4 py-2.5 sm:px-5 sm:py-3">
              {/* Chapter A: Side-by-side Real Outbox / GitHub Outcome Cards */}
              <OutboxComparison
                meta={meta}
                eventsByLane={eventsByLane}
                onOpenGate={hasFrozenGate ? handleOpenGate : undefined}
                onOpenLab={handleOpenLab}
              />

              {/* Chapter B: Smooth Step-by-Step Animated Cordon Walkthrough */}
              <GuidedWalkthrough
                steps={walkthroughSteps}
                stepIndex={stepIndex}
                playing={playing}
                speedMs={speedMs}
                onStepIndex={(i) => {
                  setPlaying(false);
                  setStepIndex(i);
                }}
                onAdvance={(i) => setStepIndex(i)}
                onStop={() => setPlaying(false)}
                onTogglePlay={() => setPlaying((v) => !v)}
                onRestart={() => {
                  setStepIndex(0);
                  setPlaying(true);
                }}
                onSpeedMs={setSpeedMs}
                onOpenGate={hasFrozenGate ? handleOpenGate : undefined}
                onOpenLab={handleOpenLab}
              />
            </div>
          </div>
        )}

        {view === "lab" && (
          <DagWireLab
            tab={labTab}
            onTab={setLabTab}
            events={cordonEvents}
            wire={mode === "server" ? null : (bundles.cordon?.wire ?? null)}
            ledger={mode === "server" ? null : (bundles.cordon?.ledger ?? null)}
            ledgerNote={
              mode === "server"
                ? "The ledger of a server run stays on the backend; its effects show in the budget gauge."
                : undefined
            }
            toolLists={mode === "server" ? undefined : bundles.cordon?.tool_lists}
            firstHandoffIndex={cordonSummary?.firstHandoffIndex ?? null}
          />
        )}

        {view === "benchmark" && (
          <div className="min-h-0 flex-1 overflow-hidden">
            {resultsError ? (
              <p role="alert" className="p-6 text-xs text-[var(--sig-bad)]">
                Could not load benchmark results: {resultsError}
              </p>
            ) : (
              <ResultsTable
                rows={results}
                cases={index.cases}
                onSelectCase={(id) => handleSelectCase(id, true)}
              />
            )}
          </div>
        )}

        {view === "race" && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <RaceView />
          </div>
        )}
      </main>

      {mode === "replay" && replayGateOpen && replayGateCard && (
        <GateModal
          key={replayGateEvent?.seq ?? replayGateCard.gate_id}
          card={replayGateCard}
          mode={{
            kind: "replay",
            recorded: recordedDecision,
            onContinue: () => setReplayGateOpen(false),
          }}
        />
      )}
      {mode === "server" && serverGate && (
        <GateModal
          key={serverGate.gate_id}
          card={serverGate}
          mode={{
            kind: "server",
            decide: (approve) => server.decide(serverGate, approve),
            onClose: () => setServerGate(null),
          }}
        />
      )}
    </div>
  );
}
