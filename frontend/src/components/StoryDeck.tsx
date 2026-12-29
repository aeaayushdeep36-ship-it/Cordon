import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, ShieldAlert } from "lucide-react";
import type { Tone } from "../lib/derive";
import type { StoryBeat } from "../lib/flight";
import type { Lane } from "../lib/types";
import { Button, StatusMark, toneInkVar, toneText } from "./ui";

export interface LiveFeedItem {
  lane: Lane;
  short: string;
  text: string;
  tone: Tone;
}

/**
 * Bottom tactile Tape Transport + Live 3-lane Step Ticker + Story Beat bar.
 * Guarantees every single step produces unmistakable visual movement across all 3 tracks.
 */
export function StoryDeck({
  beats,
  liveFeed,
  count,
  total,
  playing,
  playRewinds,
  stepMs,
  onPlay,
  onRestart,
  onStepDelta,
  onStepMs,
  onSeek,
  hasFrozenGate,
  onOpenGate,
  onOpenLab,
}: {
  beats: StoryBeat[];
  liveFeed: LiveFeedItem[];
  count: number;
  total: number;
  playing: boolean;
  playRewinds: boolean;
  stepMs: number;
  onPlay: () => void;
  onRestart: () => void;
  onStepDelta: (delta: number) => void;
  onStepMs: (ms: number) => void;
  onSeek: (targetCount: number) => void;
  hasFrozenGate: boolean;
  onOpenGate?: () => void;
  onOpenLab: () => void;
}) {
  const activeBeat =
    [...beats].reverse().find((b) => b.stepIndex <= count) ?? beats[0] ?? null;
  const playLabel = playing ? "Pause" : playRewinds ? "Play demo" : "Play";

  return (
    <section
      aria-label="Timeline scrubber and story beats"
      className="instrument-plate shrink-0 border-t border-[var(--border-strong)] px-4 py-2"
    >
      {/* Row 1: Tactile transport controls + tape scrubber with beat pips */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Playback transport">
          <Button variant="secondary" size="icon" aria-label="Step backward" title="Previous step (←)" onClick={() => onStepDelta(-1)} disabled={count <= 0}>
            <ChevronLeft aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <Button variant={playing ? "secondary" : "primary"} size="sm" aria-label={playLabel} onClick={onPlay} disabled={total === 0}>
            {playing ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
            <span>{playLabel}</span>
          </Button>
          <Button variant="secondary" size="icon" aria-label="Step forward" title="Next step (→)" onClick={() => onStepDelta(1)} disabled={count >= total}>
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Restart" title="Restart from step 0" onClick={onRestart}>
            <RotateCcw aria-hidden className="h-3.5 w-3.5" />
          </Button>
          <label className="ml-1 flex items-center text-[11px] text-[var(--ink-muted)]">
            <span className="sr-only">Playback speed</span>
            <select
              value={stepMs}
              onChange={(e) => onStepMs(Number(e.target.value))}
              className="h-7 rounded-[3px] border border-[var(--border-hair)] bg-[var(--bg-inset)] px-1.5 font-mono text-[11px] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
            >
              <option value={800}>0.5×</option>
              <option value={320}>1×</option>
              <option value={160}>2×</option>
              <option value={70}>5×</option>
            </select>
          </label>
        </div>

        {/* Full-width tape scrubber with clickable beat ticks */}
        <div className="relative flex min-w-[14rem] flex-1 flex-col justify-center pb-1">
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
            {total > 1 && (
              <div aria-hidden className="pointer-events-none absolute inset-x-[7px] -bottom-0.5 flex h-2.5 items-center">
                {beats.map((b) => (
                  <span
                    key={b.id}
                    style={{
                      left: `${(b.stepIndex / total) * 100}%`,
                      backgroundColor: toneInkVar[b.tone],
                    }}
                    className={`absolute -translate-x-1/2 ${
                      b.kind === "gate" ? "h-2.5 w-1.5 rounded-[1px]" : "h-2 w-2 rotate-45"
                    }`}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-medium text-[var(--ink-primary)] tabular-nums">
          step {count}/{total}
        </span>
      </div>

      {/* Row 2: Live 3-lane event ticker — updates on every single replay step */}
      {liveFeed.length > 0 && (
        <div
          aria-label="Latest event per lane"
          className="mt-1.5 grid gap-1.5 border-t border-[var(--border-hair)] pt-1.5 sm:grid-cols-3"
        >
          {liveFeed.map((item) => (
            <div key={item.lane} className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px]">
              <span className="shrink-0 font-semibold text-[var(--ink-muted)]">{item.short}</span>
              <StatusMark tone={item.tone} className="h-2.5 w-2.5 shrink-0" />
              <span className={`truncate ${item.tone === "neutral" ? "text-[var(--ink-secondary)]" : toneText[item.tone]}`}>
                {item.text}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Row 3: Clickable Story Beat strip + active deterministic narrative card */}
      {beats.length > 0 && (
        <div className="mt-1.5 grid gap-2 border-t border-[var(--border-hair)] pt-1.5 lg:grid-cols-[1fr_auto]">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label="Story beats">
              {beats.map((b) => {
                const isActive = activeBeat?.id === b.id;
                const reached = b.stepIndex <= count;
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onSeek(b.stepIndex)}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                      isActive
                        ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                        : reached
                          ? "border-[var(--border-strong)] bg-[var(--bg-inset)] text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
                          : "border-[var(--border-hair)] bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    <span className="tabular-nums opacity-70">{b.index}.</span>
                    <StatusMark tone={isActive ? "neutral" : b.tone} className="h-2.5 w-2.5" />
                    <span>{b.short}</span>
                  </button>
                );
              })}
            </div>
            {activeBeat && (
              <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                <strong className="font-semibold text-[var(--ink-primary)]">{activeBeat.title}</strong>
                <span aria-hidden className="mx-1.5 text-[var(--border-strong)]">·</span>
                <span>{activeBeat.detail}</span>
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {hasFrozenGate && onOpenGate && (
              <Button variant="secondary" size="sm" onClick={onOpenGate} className="border-[var(--sig-gate)] text-[var(--sig-gate)]">
                <ShieldAlert aria-hidden className="h-3.5 w-3.5" />
                <span>Open Human Gate</span>
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onOpenLab} className="border border-[var(--border-hair)]">
              Inspect DAG &amp; Wire
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
