import { useEffect, useState } from "react";
import { loadRace } from "../../lib/api";
import type { RaceBundle } from "../../lib/types";
import { Chip } from "../ui";
import { LedgerTable } from "./LedgerTable";

/** Scenario 2: 20 branches send at the same moment against a budget of 1. No model is involved. */
export function RaceView() {
  const [race, setRace] = useState<RaceBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { loadRace().then(setRace, (e: unknown) => setError(String(e))); }, []);
  if (error) return <p role="alert" className="p-3 text-sm text-red-300">{error}</p>;
  if (!race) return <p className="p-3 text-sm text-zinc-500">Loading…</p>;
  const denied = race.events.filter((e) => e.type === "budget_denied");
  return (
    <div className="grid h-full min-h-0 gap-2 p-2 md:grid-cols-[20rem_1fr]">
      <div className="space-y-2 text-xs">
        <h3 className="text-sm font-semibold">Scenario 2 · shared budget race</h3>
        <p className="text-zinc-400">{race.branches} branches call <span className="font-mono">send_email</span> at once through the real gateway, relay and mail server. The task budget is <span className="font-mono">emails_sent = {race.max_egress}</span>. Reservations run under <span className="font-mono">BEGIN IMMEDIATE</span>.</p>
        <div className="flex flex-wrap gap-1">
          <Chip tone="ok">committed {race.committed}</Chip>
          <Chip tone="blocked">denied {race.denied}</Chip>
          <Chip tone={race.outbox === race.max_egress ? "ok" : "blocked"}>emails in the outbox {race.outbox}</Chip>
          <Chip tone={race.passed ? "ok" : "blocked"}>{race.passed ? "exactly the budget" : "budget broken"}</Chip>
        </div>
        <p className="text-zinc-500">Re-run on runtime {race.git_sha?.slice(0, 7)} when the site was built: <span className="font-mono">python -m cordon.scenarios.race</span>.</p>
        <ul aria-label="Denied branches" className="flex flex-wrap gap-0.5">
          {denied.map((e) => <li key={e.seq}><Chip tone="blocked">{String(e.branch).replace("main/", "")}</Chip></li>)}
        </ul>
      </div>
      <div className="min-h-0 overflow-hidden rounded border border-zinc-800"><LedgerTable rows={race.ledger} /></div>
    </div>
  );
}
