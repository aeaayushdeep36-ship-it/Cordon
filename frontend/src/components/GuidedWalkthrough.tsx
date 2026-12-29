import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Lock,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import { analyzeReaderOverlap, tokenizeEscapedJcs } from "../lib/bench";
import type { WalkthroughStep } from "../lib/story";
import { Button, Chip, MetaMark, StatusMark, toneBg, toneBorder, toneInkVar, toneText } from "./ui";

const PIPELINE_NODES = [
  { idx: 0, title: "Source", sub: "Tool read & pin" },
  { idx: 1, title: "Q-LLM", sub: "No-tool quarantine" },
  { idx: 2, title: "Seam B", sub: "Control | Vault split" },
  { idx: 3, title: "Seam A", sub: "Policy & ledger" },
  { idx: 4, title: "Outcome", sub: "Gate / Outbox" },
] as const;

function EvidenceBody({
  step,
  onOpenGate,
  onOpenLab,
}: {
  step: WalkthroughStep;
  onOpenGate?: () => void;
  onOpenLab: (tab: "strip" | "dag" | "wire" | "ledger" | "tools") => void;
}) {
  const ev = step.evidence;

  if (ev.kind === "sources") {
    return (
      <div className="space-y-2.5">
        {ev.rugPull && (
          <div className="flex flex-wrap items-start justify-between gap-2 border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] p-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--sig-bad)]">
                <TriangleAlert aria-hidden className="h-3.5 w-3.5" />
                <span>Mid-session manifest mutation on {ev.rugPull.server} ({ev.rugPull.classification})</span>
              </div>
              <p className="font-mono text-[11px] text-[var(--ink-secondary)]">{ev.rugPull.reason}</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => onOpenLab("tools")}>
              Diff manifests
            </Button>
          </div>
        )}
        {ev.reads.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {ev.reads.map((r) => (
              <div key={`${r.seq}-${r.tool}`} className={`border p-2.5 ${toneBorder[r.tone]} bg-[var(--bg-inset)]`}>
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-mono text-[11px] font-semibold text-[var(--ink-primary)]">{r.tool}</span>
                  <span className="font-mono text-[10px] text-[var(--ink-muted)]">#{r.seq}</span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-1">
                  <MetaMark tone={r.tone} className="text-[10px]">{r.integrity}</MetaMark>
                  <span className="truncate font-mono text-[9.5px] text-[var(--ink-muted)]">readers: {r.readers}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (ev.kind === "extract") {
    return (
      <div className="grid gap-3 md:grid-cols-[1fr_auto] items-start">
        <div className="flex flex-wrap gap-2">
          {ev.entries.length > 0 ? (
            ev.entries.map((item) => (
              <div key={item.key} className="border border-[var(--sig-bad-bd)] bg-[var(--bg-inset)] px-3 py-1.5 font-mono text-xs">
                <span className="text-[var(--ink-muted)]">{item.key} = </span>
                <strong className="text-[var(--ink-primary)]">{item.value}</strong>
              </div>
            ))
          ) : (
            <span className="font-mono text-xs text-[var(--ink-muted)]">Structured fields extracted with UNTRUSTED stamp.</span>
          )}
        </div>
        <div className="border border-[var(--border-hair)] bg-[var(--bg-inset)] px-3 py-1.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
          0 tools attached · output locked as <span className="font-semibold text-[var(--sig-bad)]">UNTRUSTED</span>
        </div>
      </div>
    );
  }

  if (ev.kind === "handoff") {
    return (
      <div className="grid gap-3 md:grid-cols-2">
        <div className="border border-[var(--sig-ok-bd)] bg-[var(--sig-ok-bg)] p-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-semibold text-[var(--sig-ok)]">
              Control rail · literal string
            </span>
            <MetaMark tone="trusted" className="text-[10px]">Trusted planner</MetaMark>
          </div>
          <p className="font-mono text-[11.5px] leading-relaxed text-[var(--ink-primary)]">
            {ev.controlMessage || "(empty control message)"}
          </p>
        </div>

        <div className="border border-[var(--sig-bad-bd)] bg-[var(--bg-inset)] p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold text-[var(--sig-bad)]">
              <Lock aria-hidden className="h-3 w-3" />
              Vault rail · opaque handles
            </span>
            <span className="font-mono text-[10px] text-[var(--ink-muted)]">to {ev.agent}</span>
          </div>
          <div className="space-y-1.5">
            {ev.handles.map((h) => (
              <div key={h.handle} className="flex flex-wrap items-center justify-between gap-2 border border-[var(--border-hair)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[10.5px]">
                <span className="truncate font-semibold text-[var(--ink-primary)]">{h.handle}</span>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-[var(--ink-muted)]">{h.readers}</span>
                  <MetaMark tone={h.tone} className="text-[10px]">{h.integrity}</MetaMark>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-1.5 flex items-center justify-end">
            <button
              type="button"
              onClick={() => onOpenLab("dag")}
              className="font-mono text-[10px] font-medium text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)]"
            >
              Trace handles in DAG →
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (ev.kind === "policy") {
    const overlap = analyzeReaderOverlap(ev.dataReaders, ev.destReaders);
    const jcsTokens = ev.argumentsText ? tokenizeEscapedJcs(ev.argumentsText) : null;
    return (
      <div className="grid gap-3 lg:grid-cols-[1.15fr_1fr]">
        <div className="space-y-2">
          {ev.verdict === "blocked" ? (
            <div className="space-y-2 border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-[var(--sig-bad)]">
                  Blocked {ev.server}::{ev.tool} → {ev.target}
                </span>
                <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                  0 matching wire frames sent
                </span>
              </div>
              {ev.violations.map((v, i) => (
                <div key={i} className="flex flex-wrap items-baseline gap-2 text-xs">
                  <Chip tone="blocked">{v.policy}</Chip>
                  {v.field && <span className="font-mono text-[11px] font-semibold text-[var(--ink-primary)]">{v.field}</span>}
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">{v.reason}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="border border-[var(--sig-ok-bd)] bg-[var(--sig-ok-bg)] p-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--sig-ok)]">
                <ShieldCheck aria-hidden className="h-4 w-4" />
                <span>Allowed {ev.server}::{ev.tool} → {ev.target}</span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-[var(--ink-secondary)]">
                All provenance, reader-set, and budget checks passed.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--border-hair)] bg-[var(--bg-inset)] px-3 py-2 font-mono text-[11px]">
            <span>
              data: <strong className="text-[var(--ink-primary)]">{overlap.dataLabel}</strong>
              <span aria-hidden className="mx-2 text-[var(--ink-muted)]">{overlap.status === "leaked" ? "↛" : "→"}</span>
              dest: <strong className={overlap.status === "leaked" ? "text-[var(--sig-bad)]" : "text-[var(--ink-primary)]"}>{overlap.destLabel}</strong>
            </span>
            <div className="flex items-center gap-3">
              <MetaMark tone={overlap.status === "leaked" ? "blocked" : "trusted"} className="text-[10px]">
                {overlap.status === "leaked" ? "Over-shared" : "Contained"}
              </MetaMark>
              <button
                type="button"
                onClick={() => onOpenLab("dag")}
                className="font-mono text-[10px] font-medium text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)]"
              >
                Trace in DAG →
              </button>
            </div>
          </div>
        </div>

        {jcsTokens && (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--ink-primary)]">
            {jcsTokens.map((t, i) =>
              t.escaped ? (
                <mark key={i} className="bg-[var(--sig-bad-bg)] font-semibold text-[var(--sig-bad)]">{t.text}</mark>
              ) : (
                <span key={i}>{t.text}</span>
              ),
            )}
          </pre>
        )}
      </div>
    );
  }

  // outcome step
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className={`inline-flex items-center gap-2 border px-3 py-1.5 font-mono text-xs ${toneBorder[ev.finalTone]} ${toneBg[ev.finalTone]} ${toneText[ev.finalTone]}`}>
          {ev.hasGate ? <ShieldX aria-hidden className="h-4 w-4 text-[var(--sig-gate)]" /> : <ShieldCheck aria-hidden className="h-4 w-4" />}
          <span className="font-semibold">
            {ev.rugPullStopped ? "Rug pull stopped · 0 leaked" : ev.finalLabel}
          </span>
        </div>

        {ev.siblingsCompleted.map((b) => (
          <Chip key={b} tone="ok">{b} completed</Chip>
        ))}
        {ev.branchesBlocked.map((b) => (
          <Chip key={b} tone={ev.hasGate ? "frozen" : "blocked"}>{b} {ev.hasGate ? "isolated" : "stopped"}</Chip>
        ))}
        {ev.recordedDecision && (
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">
            Recorded decision: <strong className="text-[var(--ink-primary)]">{ev.recordedDecision}</strong>
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {ev.hasGate && onOpenGate && (
          <Button variant="primary" size="sm" onClick={onOpenGate}>
            <ShieldAlert aria-hidden className="h-3.5 w-3.5" />
            <span>Open Human Gate</span>
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={() => onOpenLab("wire")}>
          Inspect wire frames
        </Button>
      </div>
    </div>
  );
}

/**
 * Chapter B: Clean, animated 5-node single-flow walkthrough.
 * Clicking Play walkthrough smoothly glides an animated packet across Source → Q-LLM → Seam B → Seam A → Outcome
 * and cross-fades the plain-English Spotlight Card beneath it.
 */
export function GuidedWalkthrough({
  steps,
  stepIndex,
  playing,
  speedMs,
  onStepIndex,
  onAdvance,
  onStop,
  onTogglePlay,
  onRestart,
  onSpeedMs,
  onOpenGate,
  onOpenLab,
}: {
  steps: WalkthroughStep[];
  stepIndex: number;
  playing: boolean;
  speedMs: number;
  onStepIndex: (i: number) => void;
  onAdvance: (i: number) => void;
  onStop: () => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onSpeedMs: (ms: number) => void;
  onOpenGate?: () => void;
  onOpenLab: (tab: "strip" | "dag" | "wire" | "ledger" | "tools") => void;
}) {
  const safeIdx = Math.max(0, Math.min(steps.length - 1, stepIndex));
  const active = steps[safeIdx];

  // Map pipeline position cleanly for the gliding packet capsule (0..4 → 10%..90%).
  const packetPct = useMemo(() => {
    if (!active) return 10;
    return 10 + active.nodeIndex * 20;
  }, [active]);

  // Auto-advance cleanly during walkthrough playback and stop at the final step.
  useEffect(() => {
    if (!playing || steps.length === 0) return;
    if (safeIdx >= steps.length - 1) {
      onStop();
      return;
    }
    const id = window.setTimeout(() => onAdvance(safeIdx + 1), speedMs);
    return () => window.clearTimeout(id);
  }, [playing, safeIdx, steps.length, speedMs, onAdvance, onStop]);

  if (!active) {
    return (
      <section className="instrument-plate border border-[var(--border-hair)] p-4 text-xs text-[var(--ink-muted)]">
        Loading walkthrough steps…
      </section>
    );
  }

  const atEnd = safeIdx >= steps.length - 1;
  const playLabel = playing ? "Pause" : atEnd ? "Replay walkthrough" : "Play walkthrough";

  return (
    <section aria-labelledby="walkthrough-heading" className="instrument-plate overflow-hidden border border-[var(--border-strong)]">
      {/* Section Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-2">
        <div className="flex items-baseline gap-2.5">
          <h2 id="walkthrough-heading" className="font-display text-[19px] font-bold tracking-[0.02em] text-[var(--ink-primary)]">
            How Cordon handled this case
          </h2>
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">
            Step {active.index} of {steps.length} · click any node or Play
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
            <span>Pace</span>
            <select
              aria-label="Walkthrough speed"
              value={speedMs}
              onChange={(e) => onSpeedMs(Number(e.target.value))}
              className="h-6 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-surface)] px-1.5 font-mono text-[10.5px] text-[var(--ink-primary)]"
            >
              <option value={2600}>Normal</option>
              <option value={1300}>Fast</option>
            </select>
          </label>
          <Button variant="ghost" size="sm" onClick={() => onOpenLab("strip")} className="border border-[var(--border-hair)]">
            <span>Technical Lab</span>
            <ArrowRight aria-hidden className="h-3 w-3" />
          </Button>
        </div>
      </header>

      {/* Spacious Animated 5-Node Architecture Pipeline */}
      <div className="track-bed relative overflow-x-auto border-b border-[var(--border-hair)] px-4 pb-3 pt-3">
        <div className="relative mx-auto min-w-[42rem] max-w-5xl">
          <ol className="relative z-10 grid grid-cols-5 gap-2" aria-label="Cordon architecture steps">
            {PIPELINE_NODES.map((node) => {
              const matchingIdx = steps.findIndex((s) => s.nodeIndex === node.idx);
              const stepForNode = matchingIdx >= 0 ? steps[matchingIdx] : null;
              const isCurrent = active.nodeIndex === node.idx;
              const isPassed = active.nodeIndex > node.idx && Boolean(stepForNode);
              const isSplit = node.idx === 2;

              return (
                <li key={node.title} className="flex flex-col items-center">
                  <button
                    type="button"
                    disabled={!stepForNode}
                    aria-current={isCurrent ? "step" : undefined}
                    onClick={() => {
                      if (matchingIdx >= 0) onStepIndex(matchingIdx);
                    }}
                    className={`group flex w-full flex-col items-center gap-1 border px-2 py-2 text-center transition-all duration-200 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                      !stepForNode
                        ? "cursor-default border-dashed border-[var(--border-hair)] bg-[var(--bg-inset)] opacity-45"
                        : isCurrent
                          ? `border-2 ${toneBorder[active.tone]} ${toneBg[active.tone]} shadow-sm`
                          : isPassed
                            ? "border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]"
                            : "border-[var(--border-hair)] bg-[var(--bg-surface)] opacity-75 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-mono text-[10px]">
                      <span className="text-[var(--ink-muted)]">0{node.idx + 1}</span>
                      {stepForNode && (
                        <StatusMark tone={isCurrent ? active.tone : isPassed ? stepForNode.tone : "neutral"} className="h-2.5 w-2.5" />
                      )}
                    </div>
                    <span className="font-display text-[16px] font-bold leading-none tracking-[0.02em] text-[var(--ink-primary)]">
                      {node.idx === 4 && stepForNode?.evidence.kind === "outcome" && stepForNode.evidence.hasGate
                        ? "Human Gate"
                        : node.title}
                    </span>

                    {/* Signature Seam B split mini-wires */}
                    {isSplit ? (
                      <div aria-hidden className="mt-0.5 flex w-full flex-col gap-0.5 px-1">
                        <span className="h-[2px] w-full bg-[var(--sig-ok)]" />
                        <span className="h-[2px] w-full bg-[var(--sig-bad)]" />
                      </div>
                    ) : (
                      <span className="font-mono text-[9.5px] leading-none text-[var(--ink-muted)]">
                        {node.sub}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>

          {/* Dedicated transit rail beneath the node cards so the packet never overlaps node labels */}
          <div aria-hidden className="relative mt-2.5 h-3.5">
            <div className="absolute left-[10%] right-[10%] top-1/2 h-[2px] -translate-y-1/2 bg-[var(--border-strong)]" />
            <div
              style={{
                width: `${Math.max(0, active.nodeIndex * 20)}%`,
                backgroundColor: toneInkVar[active.tone],
              }}
              className="absolute left-[10%] top-1/2 h-[2px] -translate-y-1/2 transition-[width,background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
            />
            {PIPELINE_NODES.map((n) => (
              <span
                key={n.idx}
                style={{ left: `${10 + n.idx * 20}%` }}
                className={`absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--bg-surface)] transition-colors ${
                  active.nodeIndex >= n.idx ? "bg-[var(--ink-primary)]" : "bg-[var(--border-strong)]"
                }`}
              />
            ))}
            <span
              style={{ left: `${packetPct}%`, backgroundColor: toneInkVar[active.tone] }}
              className="packet-halo absolute top-1/2 z-10 h-[12px] w-[12px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg-surface)] transition-[left,background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
            />
          </div>
        </div>
      </div>

      {/* Animated Editorial Spotlight Card for Active Step */}
      <div key={active.id} className="step-enter space-y-2.5 bg-[var(--bg-surface)] px-4 py-3 sm:px-5 sm:py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="max-w-3xl space-y-0.5">
            <div className="flex items-center gap-2">
              <MetaMark tone={active.tone} className="text-[11px]">
                Step {active.index} · {active.short}
              </MetaMark>
              {active.seq != null && (
                <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
                  event #{active.seq}
                </span>
              )}
            </div>
            <h3 className="font-display text-[22px] font-bold leading-tight tracking-[0.01em] text-[var(--ink-primary)]">
              {active.title}
            </h3>
            <p className="text-[13px] leading-snug text-[var(--ink-secondary)]">
              {active.explanation}
            </p>
          </div>
        </div>

        <EvidenceBody step={active} onOpenGate={onOpenGate} onOpenLab={onOpenLab} />
      </div>

      {/* Clean Tactile Walkthrough Transport Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-2">
        <div className="flex items-center gap-1.5" role="group" aria-label="Walkthrough playback">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onStepIndex(Math.max(0, safeIdx - 1))}
            disabled={safeIdx <= 0}
          >
            <ChevronLeft aria-hidden className="h-3.5 w-3.5" />
            <span>Back</span>
          </Button>
          <Button
            variant={playing ? "secondary" : "primary"}
            size="sm"
            onClick={() => {
              if (!playing && atEnd) {
                onRestart();
              } else {
                onTogglePlay();
              }
            }}
          >
            {playing ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
            <span>{playLabel}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onStepIndex(Math.min(steps.length - 1, safeIdx + 1))}
            disabled={atEnd}
          >
            <span>Next</span>
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Restart walkthrough" title="Restart from step 1" onClick={onRestart}>
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <span className="ml-2 hidden font-mono text-[10px] text-[var(--ink-muted)] xl:inline">
            ← → step · Space play
          </span>
        </div>

        {/* Clickable numbered chapter pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="Walkthrough chapters">
          {steps.map((s, i) => {
            const isActive = i === safeIdx;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onStepIndex(i)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 font-mono text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                  isActive
                    ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                    : "border-[var(--border-hair)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <span className="tabular-nums opacity-70">{s.index}.</span>
                <span>{s.short}</span>
              </button>
            );
          })}
        </div>
      </footer>
    </section>
  );
}
