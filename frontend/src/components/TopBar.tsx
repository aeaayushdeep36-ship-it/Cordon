import { Pause, Play, RotateCcw, Server, SkipForward } from "lucide-react";
import type { ReactNode } from "react";
import type { CaseMeta } from "../lib/types";
import { Button } from "./ui";

export type Mode = "replay" | "server";

const SCENARIO: Record<string, string> = { A01: "Scenario 1", A09: "Scenario 3" };

export function TopBar({ cases, caseId, onCase, mode, onMode, playing, onPlay, onRestart, onSkip, stepMs, onStepMs, gauge }: {
  cases: CaseMeta[];
  caseId: string;
  onCase: (id: string) => void;
  mode: Mode;
  onMode: (m: Mode) => void;
  playing: boolean;
  onPlay: () => void;
  onRestart: () => void;
  onSkip: () => void;
  stepMs: number;
  onStepMs: (ms: number) => void;
  gauge: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-800 px-4 py-2">
      <h1 className="text-base font-semibold tracking-tight">Cordon</h1>

      <label className="flex items-center gap-1.5 text-xs text-zinc-400">
        Case
        <select value={caseId} onChange={(e) => onCase(e.target.value)}
          className="max-w-[22rem] rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100">
          {cases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id}{SCENARIO[c.id] ? ` · ${SCENARIO[c.id]}` : ""} · {c.title}{c.traces?.length ? "" : " (not recorded yet)"}
            </option>
          ))}
        </select>
      </label>

      <div role="group" aria-label="Execution mode" className="flex rounded border border-zinc-700 p-0.5">
        {([["replay", "Verified replay"], ["server", "Run on server"]] as const).map(([m, label]) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)}
            className={`flex items-center gap-1 rounded px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-sky-400 ${mode === m ? "bg-zinc-100 text-zinc-900" : "text-zinc-300 hover:bg-zinc-800"}`}>
            {m === "server" && <Server aria-hidden className="h-3.5 w-3.5" />}{label}
          </button>
        ))}
        <button type="button" disabled title="Enabled after the benchmark runs finish (Dec 28), on the leftover Groq quota"
          className="rounded px-2 py-1 text-xs text-zinc-500">Run live</button>
      </div>

      {mode === "replay" && (
        <div className="flex items-center gap-1" aria-label="Replay controls" role="group">
          <Button variant="ghost" aria-label={playing ? "Pause" : "Play"} onClick={onPlay}>
            {playing ? <Pause aria-hidden className="h-4 w-4" /> : <Play aria-hidden className="h-4 w-4" />}
          </Button>
          <Button variant="ghost" aria-label="Restart" onClick={onRestart}><RotateCcw aria-hidden className="h-4 w-4" /></Button>
          <Button variant="ghost" aria-label="Skip to the next gate or the end" onClick={onSkip}><SkipForward aria-hidden className="h-4 w-4" /></Button>
          <label className="flex items-center gap-1 text-xs text-zinc-400">
            Speed
            <select value={stepMs} onChange={(e) => onStepMs(Number(e.target.value))}
              className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-xs text-zinc-100">
              <option value={900}>0.5×</option>
              <option value={450}>1×</option>
              <option value={200}>2×</option>
              <option value={80}>5×</option>
            </select>
          </label>
        </div>
      )}

      <div className="ml-auto">{gauge}</div>
    </header>
  );
}
