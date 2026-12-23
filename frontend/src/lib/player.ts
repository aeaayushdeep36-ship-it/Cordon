// Plays a recorded event list one event per step. Each lane has its own player,
// so the Cordon lane can hold at a Human Gate while the baselines keep going.
import { useEffect, useRef, useState } from "react";
import type { TraceEvent } from "./types";

export interface PlayerControls {
  playing: boolean;
  stepMs: number;
  resetKey: number; // change to restart from the first event
  skipKey: number; // change to jump to the next gate or the end
}

export interface Player {
  visible: TraceEvent[];
  done: boolean;
  held: TraceEvent | null; // the event the player stopped after, waiting for release()
  release: () => void;
}

export function useTracePlayer(events: TraceEvent[] | null, c: PlayerControls, holdOn?: (e: TraceEvent) => boolean): Player {
  const [count, setCount] = useState(0);
  const [released, setReleased] = useState<ReadonlySet<number>>(new Set());
  const lastSkip = useRef(c.skipKey);
  const total = events?.length ?? 0;

  useEffect(() => {
    setCount(0);
    setReleased(new Set());
  }, [events, c.resetKey]);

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
    done: total > 0 && count >= total,
    held,
    release: () => { if (held) setReleased((r) => new Set(r).add(held.seq)); },
  };
}
