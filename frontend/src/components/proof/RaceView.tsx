import { Play } from "lucide-react";
import { useEffect, useState } from "react";
import { loadRace } from "../../lib/api";
import type { RaceBundle } from "../../lib/types";
import { Button, MetaMark } from "../ui";
import { LedgerTable } from "./LedgerTable";

/**
 * Scenario 2: 20 branches send at the same instant against a budget of 1.
 * Visualizes the 20 parallel tracks converging on the atomic SQLite BEGIN IMMEDIATE gate.
 */
export function RaceView() {
  const [race, setRace] = useState<RaceBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<number>(20);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    loadRace().then(setRace, (e: unknown) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!playing || !race) return;
    if (revealed >= race.branches) {
      setPlaying(false);
      return;
    }
    const id = window.setTimeout(() => setRevealed((n) => Math.min(n + 1, race.branches)), 70);
    return () => window.clearTimeout(id);
  }, [playing, revealed, race]);

  if (error) return <p role="alert" className="p-4 text-xs text-[var(--sig-bad)]">{error}</p>;
  if (!race) return <p className="p-4 text-xs text-[var(--ink-muted)]">Loading race trace…</p>;

  const winnerBranch = race.ledger.find((r) => r.state === "COMMITTED")?.branch_id ?? "";
  const branches = Array.from({ length: race.branches }, (_, i) => {
    const label = race.ledger[i]?.branch_id ?? race.events.filter((e) => e.type === "budget_denied")[i]?.branch ?? `main/r${i + 1}`;
    const b = String(label);
    const isWinner = b === winnerBranch || (i === 0 && !winnerBranch);
    return { id: b, short: b.replace("main/", ""), isWinner };
  });

  // Sort deterministically so committed row shows clearly in the ledger order.
  const laneRows = race.events
    .filter((e) => e.type === "budget_denied" || (e.type === "tool_called" && e.effect))
    .slice(0, race.branches)
    .map((e, i) => ({
      key: `${e.seq}-${i}`,
      short: String(e.branch).replace("main/", ""),
      committed: e.type === "tool_called",
    }));

  const tracks = laneRows.length === race.branches
    ? laneRows
    : branches.map((b, i) => ({ key: `${b.id}-${i}`, short: b.short, committed: b.isWinner }));

  const replayBurst = () => {
    setRevealed(0);
    setPlaying(true);
  };

  return (
    <div className="grid h-full min-h-0 gap-3 overflow-auto bg-[var(--bg-inset)] p-3 lg:grid-cols-[24rem_1fr]">
      <div className="flex flex-col gap-3 border border-[var(--border-hair)] bg-[var(--bg-surface)] p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Scenario 2 · Shared budget race</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
              {race.branches} concurrent branches call <span className="font-mono">send_email</span> against budget{" "}
              <span className="font-mono font-medium text-[var(--ink-primary)]">emails_sent = {race.max_egress}</span> under{" "}
              <span className="font-mono">BEGIN IMMEDIATE</span>. No model is involved.
            </p>
          </div>
          <Button variant="secondary" onClick={replayBurst} className="h-7 shrink-0 px-2 text-[11px]">
            <Play aria-hidden className="h-3 w-3" />
            <span>Replay</span>
          </Button>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1.5 border-y border-[var(--border-hair)] py-2">
          <MetaMark tone="ok">committed {race.committed}</MetaMark>
          <MetaMark tone="blocked">denied {race.denied}</MetaMark>
          <MetaMark tone={race.outbox === race.max_egress ? "ok" : "blocked"}>
            outbox {race.outbox}
          </MetaMark>
          <MetaMark tone={race.passed ? "ok" : "blocked"}>
            {race.passed ? "within budget" : "budget broken"}
          </MetaMark>
        </div>

        {/* 20-lane convergence visualization */}
        <div className="space-y-1" aria-label="Concurrent branch convergence">
          <div className="flex justify-between font-mono text-[10px] text-[var(--ink-muted)]">
            <span>{race.branches} parallel calls</span>
            <span>SQLite WAL lock → outbox</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {tracks.map((t, i) => {
              const shown = i < revealed;
              return (
                <div
                  key={t.key}
                  className={`flex items-center justify-between gap-1 border px-2 py-1 font-mono text-[10px] transition-opacity duration-150 ${
                    !shown
                      ? "border-[var(--border-hair)] bg-[var(--bg-inset)] opacity-35"
                      : t.committed
                        ? "border-[var(--sig-ok-bd)] bg-[var(--sig-ok-bg)] font-semibold text-[var(--sig-ok)]"
                        : "border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] text-[var(--sig-bad)]"
                  }`}
                >
                  <span className="truncate">{t.short}</span>
                  <span>{!shown ? "…" : t.committed ? "PASS" : "DENY"}</span>
                </div>
              );
            })}
          </div>
        </div>

        <p className="font-mono text-[10px] text-[var(--ink-muted)]">
          Runtime {race.git_sha?.slice(0, 7) ?? "?"} · python -m cordon.scenarios.race
        </p>
      </div>

      <div className="flex min-h-[14rem] flex-col overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-surface)]">
        <LedgerTable
          rows={race.ledger}
          note={`Only the single winning reservation (${winnerBranch || "worker[0]"}) commits to the ledger and reaches the outbox; the ${race.denied} rejected calls fail closed before sending.`}
        />
      </div>
    </div>
  );
}
