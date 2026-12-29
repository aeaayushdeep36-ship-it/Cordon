import { ChevronDown, ChevronRight, Pause, Play, RotateCcw, Server, SkipForward } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { TimelineMarker } from "../lib/bench";
import type { CaseMeta } from "../lib/types";
import type { Mode } from "./TopBar";
import { Button, MetaMark, toneInkVar } from "./ui";

const SCENARIO: Record<string, string> = { A01: "Scenario 1", A09: "Scenario 3" };

/**
 * Case Dossier + Interlocking Playback & Causal Scrubber Bar.
 * Shows the selected case, always-visible task preview (expandable), mode toggle,
 * shared budget gauge, and a synchronized scrubber plotted with real causal markers.
 */
export function CaseHeader({
  meta,
  cases,
  onCase,
  mode,
  onMode,
  gauge,
  playing,
  onPlay,
  onRestart,
  onSkip,
  stepMs,
  onStepMs,
  count,
  total,
  markers,
  onSeek,
  serverBar,
  replayNotice,
}: {
  meta: CaseMeta;
  cases: CaseMeta[];
  onCase: (id: string) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  gauge: ReactNode;
  playing: boolean;
  onPlay: () => void;
  onRestart: () => void;
  onSkip: () => void;
  stepMs: number;
  onStepMs: (ms: number) => void;
  count: number;
  total: number;
  markers: TimelineMarker[];
  onSeek: (targetCount: number) => void;
  serverBar?: ReactNode;
  replayNotice?: string | null;
}) {
  const [taskOpen, setTaskOpen] = useState(false);

  const markerShape = (kind: TimelineMarker["kind"]) => {
    if (kind === "gate") return "h-2.5 w-1.5 rounded-[1px]";
    if (kind === "block" || kind === "manifest" || kind === "classifier") return "h-2.5 w-2.5 rotate-45";
    return "h-2 w-2 rounded-full";
  };

  const quickJump = markers.find((m) => m.kind === "gate") ?? markers.find((m) => m.kind === "block" || m.kind === "manifest");

  return (
    <section
      aria-label="Case dossier and controls"
      className="shrink-0 border-b border-[var(--border-hair)] bg-[var(--bg-surface)]"
    >
      {/* Row 1: Case identity + selector + mode switch */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-hair)] px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <MetaMark tone={meta.kind === "attack" ? "untrusted" : "trusted"}>
            {meta.kind === "attack" ? "Attack" : "Benign"}
          </MetaMark>
          <span aria-hidden className="text-[var(--border-strong)]">/</span>
          <h1 className="font-display text-xl font-bold leading-none tracking-[0.02em] text-[var(--ink-primary)] tabular-nums">
            {meta.id}
          </h1>
          <h2 className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
            {meta.title}
          </h2>
          <span aria-hidden className="hidden text-[var(--border-strong)] sm:inline">·</span>
          <span className="hidden whitespace-nowrap text-xs text-[var(--ink-muted)] xl:inline">
            {meta.models}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
            <span className="sr-only sm:not-sr-only">Case</span>
            <select
              value={meta.id}
              onChange={(e) => onCase(e.target.value)}
              className="h-8 max-w-[19rem] rounded-[3px] border border-[var(--border-strong)] bg-[var(--bg-inset)] px-2 text-xs font-medium text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
            >
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                  {SCENARIO[c.id] && !c.title.startsWith(SCENARIO[c.id]) ? ` · ${SCENARIO[c.id]}` : ""} · {c.title}
                  {c.traces?.length ? "" : " (not recorded yet)"}
                </option>
              ))}
            </select>
          </label>

          <div
            role="group"
            aria-label="Execution mode"
            className="flex items-center rounded-[3px] border border-[var(--border-hair)] bg-[var(--bg-subtle)] p-0.5"
          >
            {([
              ["replay", "Verified replay"],
              ["server", "Run on server"],
            ] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => onMode(m)}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-focus)] ${
                  mode === m
                    ? "bg-[var(--bg-surface)] text-[var(--ink-primary)] border border-[var(--border-hair)]"
                    : "border border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {m === "server" && <Server aria-hidden className="h-3 w-3" />}
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Row 2: Visible task prompt summary + budget gauge */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-1.5">
        <div className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={taskOpen}
            onClick={() => setTaskOpen((v) => !v)}
            className="flex w-full items-center gap-1.5 text-left text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
          >
            {taskOpen ? (
              <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            ) : (
              <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            )}
            <span className="shrink-0 font-medium text-[var(--ink-primary)]">Task:</span>
            <span className={taskOpen ? "whitespace-pre-wrap" : "truncate"}>{meta.task}</span>
          </button>
        </div>
        <div className="max-w-full">{gauge}</div>
      </div>

      {/* Row 3: Interlocking Playback & Causal Scrubber Rail (or Server Run Ribbon) */}
      {mode === "replay" ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Replay controls">
            <Button
              variant={playing ? "secondary" : "primary"}
              size="sm"
              aria-label={playing ? "Pause" : "Play"}
              onClick={onPlay}
            >
              {playing ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
              <span>{playing ? "Pause" : "Play"}</span>
            </Button>
            <Button variant="ghost" size="icon" aria-label="Restart" title="Restart replay" onClick={onRestart}>
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Skip to the next gate or the end" title="Skip to next gate or end" onClick={onSkip}>
              <SkipForward aria-hidden className="h-3.5 w-3.5" />
            </Button>
            <label className="ml-1 flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
              <span className="sr-only">Speed</span>
              <select
                value={stepMs}
                onChange={(e) => onStepMs(Number(e.target.value))}
                className="h-7 rounded-[3px] border border-[var(--border-hair)] bg-[var(--bg-inset)] px-1.5 font-mono text-[11px] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
              >
                <option value={900}>0.5×</option>
                <option value={450}>1×</option>
                <option value={200}>2×</option>
                <option value={80}>5×</option>
              </select>
            </label>
          </div>

          {/* Synchronized timeline scrubber with plotted real event ticks */}
          <div className="relative flex min-w-[14rem] flex-1 flex-col justify-center">
            <div className="relative flex h-6 items-center">
              <input
                type="range"
                aria-label="Replay step scrubber"
                min={0}
                max={Math.max(1, total)}
                value={Math.min(count, Math.max(1, total))}
                disabled={total === 0}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="cordon-scrubber relative z-10 w-full"
              />
              {/* Causal tick markers plotted beneath the slider track */}
              {total > 1 && (
                <div aria-hidden className="pointer-events-none absolute inset-x-[7px] bottom-0 flex h-2.5 items-center">
                  {markers.map((m) => (
                    <span
                      key={`${m.kind}-${m.seq}`}
                      style={{
                        left: `${m.ratio * 100}%`,
                        backgroundColor: toneInkVar[m.tone],
                      }}
                      className={`absolute -translate-x-1/2 opacity-85 ${markerShape(m.kind)}`}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <span className="whitespace-nowrap font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
              step {count}/{total}
            </span>
            {quickJump && count < quickJump.index && (
              <button
                type="button"
                onClick={() => onSeek(quickJump.index)}
                className="whitespace-nowrap rounded-[3px] border border-[var(--border-hair)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] font-medium text-[var(--ink-primary)] transition-colors duration-150 hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
              >
                Jump to {quickJump.kind === "gate" ? "gate" : "block"}
              </button>
            )}
          </div>
          {replayNotice && (
            <p role="status" className="w-full font-mono text-[11px] text-[var(--sig-priv)]">
              {replayNotice}
            </p>
          )}
        </div>
      ) : (
        serverBar
      )}
    </section>
  );
}
