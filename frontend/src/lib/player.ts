// Plays a recorded event list one event per step. Each lane has its own player,
// so the Cordon lane can hold at a Human Gate while the baselines keep going.
// Also supports synchronous scrubbing across all three lanes.
import { useEffect, useRef, useState } from "react";
import type { TraceEvent } from "./types";

export interface PlayerControls {
  playing: boolean;
  stepMs: number;
  resetKey: number; // change to restart from the first event
  skipKey: number; // change to jump to the next gate or the end
  seek?: { seq: number; targetCount: number; ratio: number }; // optional external scrub request
}

export interface Player {
  visible: TraceEvent[];
  count: number;
  total: number;
  done: boolean;
  held: TraceEvent | null; // the event the player stopped after, waiting for release()
  release: () => void;
}

export function useTracePlayer(
  events: TraceEvent[] | null,
  c: PlayerControls,
  holdOn?: (e: TraceEvent) => boolean,
  isMaster = false,
): Player {
  const [count, setCount] = useState(0);
  const [released, setReleased] = useState<ReadonlySet<number>>(new Set());
  const lastSkip = useRef(c.skipKey);
  const lastSeekSeq = useRef(c.seek?.seq ?? 0);
  const total = events?.length ?? 0;

  useEffect(() => {
    setCount(0);
    setReleased(new Set());
  }, [events, c.resetKey]);

  // Synchronized scrub: master lane uses exact targetCount, peer lanes follow normalized progress ratio.
  useEffect(() => {
    if (!c.seek || c.seek.seq === lastSeekSeq.current || !events) return;
    lastSeekSeq.current = c.seek.seq;
    const nextCount = isMaster
      ? Math.max(0, Math.min(total, c.seek.targetCount))
      : Math.max(0, Math.min(total, Math.round(c.seek.ratio * total)));
    // Mark any gate strictly before the scrubbed index as released so jumping past a gate works naturally.
    if (holdOn) {
      const passed = new Set<number>();
      for (let i = 0; i < Math.max(0, nextCount - 1); i += 1) {
        if (holdOn(events[i])) passed.add(events[i].seq);
      }
      setReleased(passed);
    }
    setCount(nextCount);
  }, [c.seek, events, total, holdOn, isMaster]);

  const last = events && count > 0 ? events[count - 1] : null;
  const held = last && holdOn?.(last) && !released.has(last.seq) ? last : null;

  useEffect(() => {
    if (c.skipKey === lastSkip.current || !events) return;
    lastSkip.current = c.skipKey;
    if (held) return; // a gate is open: it must be decided first
    // Jump to the next hold point (or the end), never past an unreleased gate.
    let n = count;
    while (n < total) {
      n += 1;
      const e = events[n - 1];
      if (holdOn?.(e) && !released.has(e.seq)) break;
    }
    setCount(n);
  }, [c.skipKey, events, count, total, holdOn, released, held]);

  useEffect(() => {
    if (!c.playing || held || count >= total) return;
    const id = window.setTimeout(() => setCount((n) => Math.min(n + 1, total)), c.stepMs);
    return () => window.clearTimeout(id);
  }, [c.playing, c.stepMs, count, total, held]);

  return {
    visible: events ? events.slice(0, count) : [],
    count,
    total,
    done: total > 0 && count >= total,
    held,
    release: () => { if (held) setReleased((r) => new Set(r).add(held.seq)); },
  };
}
