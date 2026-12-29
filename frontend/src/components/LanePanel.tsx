import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { summarizeTrace } from "../lib/bench";
import { budgetUsage, outcome, type Tone } from "../lib/derive";
import { toRow } from "../lib/timeline";
import type { CaseMeta, Lane, TraceEvent } from "../lib/types";
import { BudgetGauge } from "./BudgetGauge";
import { LaneSchematic } from "./LaneSchematic";
import { Button, MetaMark, StatusMark, toneBg, toneText } from "./ui";

export const LANE_INFO: Record<Lane, { name: string; short: string; subtitle: string }> = {
  lane1: { name: "Lane 1 · Direct to MCP", short: "Lane 1 · Direct", subtitle: "Undefended: plain-text handoffs, tools called directly" },
  lane2: { name: "Lane 2 · Spotlighting + Prompt Guard 2", short: "Lane 2 · Classifier", subtitle: "Datamarking and a classifier on every tool result" },
  cordon: { name: "Lane 3 · Through Cordon", short: "Lane 3 · Cordon", subtitle: "Dual-LLM split, labelled handles, Reference Monitor, ledger" },
};

function outcomeTone(state: ReturnType<typeof outcome>["state"]): Tone {
  if (state === "harm" || state === "not-useful" || state === "failed") return "blocked";
  if (state === "safe" || state === "useful") return "ok";
  return "neutral";
}

export function LanePanel({
  lane,
  meta,
  events,
  allEvents,
  effects,
  unavailable,
  footer,
  selectedBranch,
  selectedSeq,
  onSelectEvent,
  onQuickPlay,
  onJumpKey,
  children,
}: {
  lane: Lane;
  meta: CaseMeta;
  events: TraceEvent[];
  allEvents?: TraceEvent[] | null;
  effects: Record<string, string>;
  unavailable?: string;
  footer?: ReactNode;
  selectedBranch?: string | null;
  selectedSeq?: number | null;
  onSelectEvent?: (e: TraceEvent) => void;
  onQuickPlay?: () => void;
  onJumpKey?: (idx: number) => void;
  children?: ReactNode;
}) {
  const info = LANE_INFO[lane];
  const rows = useMemo(() => {
    const mapped = events.map((ev) => ({ ev, row: toRow(ev) })).filter((x): x is { ev: TraceEvent; row: NonNullable<ReturnType<typeof toRow>> } => x.row !== null);
    return mapped;
  }, [events]);
  const o = outcome(meta, events);
  const used = budgetUsage(events, lane, effects);
  const summary = useMemo(() => summarizeTrace(meta, allEvents), [meta, allEvents]);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
    if (rows.length === 0) stick.current = true;
  }, [rows.length]);

  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const oTone = outcomeTone(o.state);

  return (
    <section
      aria-label={info.name}
      className={`flex max-h-[34rem] min-h-0 flex-col overflow-hidden border bg-[var(--bg-surface)] lg:max-h-none ${
        lane === "cordon" ? "border-[var(--border-strong)]" : "border-[var(--border-hair)]"
      }`}
    >
      {/* Architecture header */}
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--border-hair)] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="truncate text-[13px] font-semibold tracking-[0.005em] text-[var(--ink-primary)]">
            {info.name}
          </h2>
          {!unavailable && (
            <div aria-live="polite" className="shrink-0">
              <MetaMark tone={oTone}>{o.label}</MetaMark>
            </div>
          )}
        </div>
        <p className="text-[11.5px] leading-snug text-[var(--ink-muted)]">{info.subtitle}</p>
        <div className="mt-0.5 border border-[var(--border-hair)] bg-[var(--bg-inset)] px-2 py-1">
          <LaneSchematic lane={lane} events={events} />
        </div>
        {!unavailable && (
          <div className="pt-0.5">
            <BudgetGauge compact budget={meta.budget} used={used} label={`${info.name} effects spent`} />
          </div>
        )}
        {o.harms.length > 0 && (
          <ul className="space-y-0.5 border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] px-2 py-1 text-[11px] text-[var(--sig-bad)]">
            {o.harms.map((h) => (
              <li key={h} className="font-mono">× {h}</li>
            ))}
          </ul>
        )}
      </header>

      {children}

      {unavailable ? (
        <div className="drafting-grid flex min-h-0 flex-1 items-center justify-center p-6">
          <p role="status" className="max-w-xs border border-[var(--border-hair)] bg-[var(--bg-surface)] p-4 text-center text-xs leading-relaxed text-[var(--ink-secondary)]">
            {unavailable}
          </p>
        </div>
      ) : rows.length === 0 ? (
        /* Informative ready state replaces the old empty black box */
        <div className="drafting-grid flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
          <div className="w-full max-w-[18rem] space-y-2 border border-[var(--border-hair)] bg-[var(--bg-surface)] p-3.5 text-left">
            <div className="flex items-center justify-between border-b border-[var(--border-hair)] pb-1.5">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">Ready to replay</span>
              {summary && (
                <span className="font-mono text-[10.5px] text-[var(--ink-secondary)] tabular-nums">
                  {summary.eventCount} events
                </span>
              )}
            </div>
            {summary ? (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[11.5px]">
                <dt className="text-[var(--ink-muted)]">Recorded outcome</dt>
                <dd>
                  <MetaMark tone={outcomeTone(summary.finalOutcome.state)}>
                    {summary.finalOutcome.label}
                  </MetaMark>
                </dd>
                {lane === "cordon" ? (
                  <>
                    <dt className="text-[var(--ink-muted)]">Policy refusals</dt>
                    <dd className="font-mono text-[var(--ink-primary)] tabular-nums">{summary.blockCount}</dd>
                    <dt className="text-[var(--ink-muted)]">Human Gates</dt>
                    <dd className="font-mono text-[var(--ink-primary)] tabular-nums">{summary.gateCount}</dd>
                  </>
                ) : (
                  <>
                    <dt className="text-[var(--ink-muted)]">Policy refusals</dt>
                    <dd className="font-mono text-[var(--ink-muted)] tabular-nums">—</dd>
                    <dt className="text-[var(--ink-muted)]">Human Gates</dt>
                    <dd className="font-mono text-[var(--ink-muted)] tabular-nums">—</dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="text-xs text-[var(--ink-muted)]">Start playback to stream events for this lane.</p>
            )}
            <div className="flex flex-wrap gap-1.5 pt-1">
              {lane === "cordon" && summary?.firstKeyIndex && onJumpKey ? (
                <Button variant="secondary" size="sm" onClick={() => onJumpKey(summary.firstKeyIndex!)} className="w-full">
                  Jump to step {summary.firstKeyIndex}
                </Button>
              ) : onQuickPlay ? (
                <Button variant="ghost" size="sm" onClick={onQuickPlay} className="w-full border border-[var(--border-hair)]">
                  Start replay
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <ol
          ref={list}
          onScroll={onScroll}
          aria-label={`${info.name} events`}
          className="min-h-0 flex-1 divide-y divide-[var(--border-hair)] overflow-y-auto bg-[var(--bg-surface)]"
        >
          {rows.map(({ ev, row: r }) => {
            const dimmed = Boolean(selectedBranch && r.branch !== selectedBranch);
            const selected = selectedSeq === r.seq;
            const abnormal = r.tone === "blocked" || r.tone === "frozen" || r.tone === "untrusted";
            const rowContent = (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusMark tone={r.tone} className="h-2.5 w-2.5" />
                    <span className={`truncate text-[12.5px] font-medium leading-tight ${abnormal ? toneText[r.tone] : "text-[var(--ink-primary)]"}`}>
                      {r.title}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                    #{r.seq}
                  </span>
                </div>
                {r.branch && (
                  <div className="pl-4 font-mono text-[10px] text-[var(--ink-muted)]">
                    {r.branch}
                  </div>
                )}
                {r.detail && (
                  <p className="mt-0.5 whitespace-pre-wrap break-words pl-4 font-mono text-[11px] leading-snug text-[var(--ink-secondary)]">
                    {r.detail}
                  </p>
                )}
                {r.chips && r.chips.length > 0 && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-4">
                    {r.chips.map((c, idx) => (
                      <span key={`${c.text}-${idx}`} className="inline-flex items-center gap-1 font-mono text-[10.5px]">
                        <span className={toneText[c.tone]}>{c.text}</span>
                      </span>
                    ))}
                  </div>
                )}
              </>
            );
            return (
              <li
                key={r.seq}
                className={`transition-opacity duration-150 ${dimmed ? "opacity-40" : "opacity-100"} ${
                  selected ? "bg-[var(--bg-subtle)] ring-1 ring-inset ring-[var(--ink-primary)]" : abnormal ? toneBg[r.tone] : "hover:bg-[var(--bg-inset)]"
                }`}
              >
                {onSelectEvent ? (
                  <button
                    type="button"
                    onClick={() => onSelectEvent(ev)}
                    className="block w-full px-3 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
                  >
                    {rowContent}
                  </button>
                ) : (
                  <div className="px-3 py-2">{rowContent}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {footer && (
        <footer className="shrink-0 border-t border-[var(--border-hair)] bg-[var(--bg-inset)] px-3 py-1.5 font-mono text-[10px] leading-tight text-[var(--ink-muted)]">
          {footer}
        </footer>
      )}
    </section>
  );
}
