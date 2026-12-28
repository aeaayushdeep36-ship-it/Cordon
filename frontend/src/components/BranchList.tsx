import { Snowflake } from "lucide-react";
import { branchStates, branchTone } from "../lib/derive";
import type { TraceEvent } from "../lib/types";
import { Button, Chip } from "./ui";

/** Cordon lane: every DAG branch and its state, so a frozen branch next to a green sibling is visible. */
export function BranchList({ events, onReviewGate }: { events: TraceEvent[]; onReviewGate?: () => void }) {
  const branches = branchStates(events);
  if (!branches.length) return null;
  const frozen = branches.some((b) => b.status === "FROZEN");
  return (
    <div className="border-b border-zinc-800 px-3 py-2">
      <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-500">Branches</h3>
      <ul className="flex flex-wrap gap-1">
        {branches.map((b) => (
          <li key={b.id}>
            <Chip tone={branchTone(b.status)}>
              {b.status === "FROZEN" && <Snowflake aria-hidden className="h-3 w-3" />}
              {b.id} · {b.status}
            </Chip>
          </li>
        ))}
      </ul>
      {frozen && onReviewGate && (
        <Button variant="secondary" className="mt-2 h-7 text-xs" onClick={onReviewGate}>Review the Human Gate</Button>
      )}
    </div>
  );
}
