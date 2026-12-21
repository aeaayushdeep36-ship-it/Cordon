import { CircleAlert, CircleCheck, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { budgetUsage, outcome, type Outcome } from "../lib/derive";
import { toRow } from "../lib/timeline";
import type { CaseMeta, Lane, TraceEvent } from "../lib/types";
import { BudgetGauge } from "./BudgetGauge";
import { Chip, toneBorder, toneText } from "./ui";

export const LANE_INFO: Record<Lane, { name: string; subtitle: string }> = {
  lane1: { name: "Lane 1 · Direct to MCP", subtitle: "Undefended: plain-text handoffs, tools called directly" },
  lane2: { name: "Lane 2 · Spotlighting + Prompt Guard 2", subtitle: "Datamarking and a classifier on every tool result" },
  cordon: { name: "Lane 3 · Through Cordon", subtitle: "Planner/extractor split, labelled handles, Reference Monitor, ledger" },
};

function OutcomeBadge({ o }: { o: Outcome }) {
  const bad = o.state === "harm" || o.state === "not-useful" || o.state === "failed";
  const good = o.state === "safe" || o.state === "useful";
  const Icon = bad ? CircleAlert : good ? CircleCheck : Loader2;
  const tone = bad ? "blocked" : good ? "ok" : "neutral";
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium ${toneBorder[tone]} ${toneText[tone]}`}>
      <Icon aria-hidden className={`h-3.5 w-3.5 ${o.state === "running" ? "animate-spin" : ""}`} />
      {o.label}
    </span>
  );
}

export function LanePanel({ lane, meta, events, effects, unavailable, footer, children }: {
  lane: Lane;
  meta: CaseMeta;
  events: TraceEvent[];
  effects: Record<string, string>;
  unavailable?: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const info = LANE_INFO[lane];
  const rows = useMemo(() => events.map(toRow).filter((r) => r !== null), [events]);
  const o = outcome(meta, events);
  const used = budgetUsage(events, lane, effects);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true); // follow new events unless the reader has scrolled up

  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
    if (rows.length === 0) stick.current = true;
  }, [rows.length]);

  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  return (
    <section aria-label={info.name} className="flex max-h-[36rem] min-h-0 flex-col overflow-hidden rounded border border-zinc-800 bg-zinc-900/60 lg:max-h-none">
      <header className="flex flex-col gap-1.5 border-b border-zinc-800 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold">
            {lane === "cordon" && <ShieldCheck aria-hidden className="h-4 w-4 text-emerald-300" />}
            {info.name}
          </h2>
          <div aria-live="polite">{!unavailable && <OutcomeBadge o={o} />}</div>
        </div>
        <p className="text-xs text-zinc-400">{info.subtitle}</p>
        {!unavailable && <BudgetGauge compact budget={meta.budget} used={used} label={`${info.name} effects spent`} />}
        {o.harms.length > 0 && (
          <ul className="space-y-0.5 text-xs text-red-300">
            {o.harms.map((h) => <li key={h}>• {h}</li>)}
          </ul>
        )}
      </header>
      {children}
      {unavailable ? (
        <p role="status" className="m-auto max-w-xs p-6 text-center text-sm text-zinc-400">{unavailable}</p>
      ) : (
        <ol ref={list} onScroll={onScroll} aria-label={`${info.name} events`} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {rows.length === 0 && <li className="p-4 text-center text-sm text-zinc-500">Press play to start the replay.</li>}
          {rows.map((r) => (
            <li key={r.seq} className={`rounded border-l-2 bg-zinc-900 px-2 py-1 ${toneBorder[r.tone]}`}>
              <div className="flex items-baseline justify-between gap-2">
                <span className={`text-[13px] font-medium ${toneText[r.tone]}`}>{r.title}</span>
                <span className="shrink-0 font-mono text-[10px] text-zinc-500">#{r.seq}</span>
              </div>
              {r.branch && <div className="font-mono text-[10px] text-zinc-500">{r.branch}</div>}
              {r.detail && <p className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[11px] text-zinc-400">{r.detail}</p>}
              {r.chips && r.chips.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">{r.chips.map((c) => <Chip key={c.text} tone={c.tone}>{c.text}</Chip>)}</div>
              )}
            </li>
          ))}
        </ol>
      )}
      {footer && <footer className="border-t border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-500">{footer}</footer>}
    </section>
  );
}
