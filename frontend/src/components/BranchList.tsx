import { branchStates, branchTone } from "../lib/derive";
import type { TraceEvent } from "../lib/types";
import { Button, StatusMark, toneBg, toneBorder, toneText } from "./ui";

/**
 * Single-row Cordon branch switchboard: renders every DAG branch as a compact
 * selectable chip so a FROZEN interlock next to a COMPLETED sibling is unmistakable.
 */
export function BranchList({
  events,
  selectedBranch,
  onSelectBranch,
  onReviewGate,
}: {
  events: TraceEvent[];
  selectedBranch: string | null;
  onSelectBranch: (branch: string | null) => void;
  onReviewGate?: () => void;
}) {
  const branches = branchStates(events);
  if (!branches.length) return null;
  const frozen = branches.some((b) => b.status === "FROZEN");

  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-1.5">
      <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
        <span className="shrink-0 font-mono text-[10.5px] font-medium text-[var(--ink-muted)]">
          Branches ({branches.length})
        </span>
        <ul className="flex items-center gap-1.5" aria-label="Branch switchboard">
          {branches.map((b) => {
            const tone = branchTone(b.status);
            const active = selectedBranch === b.id;
            return (
              <li key={b.id} className="shrink-0">
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectBranch(active ? null : b.id)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${
                    active
                      ? `${toneBorder[tone]} ${toneBg[tone]} ${toneText[tone]} ring-1 ring-[var(--ink-primary)]`
                      : `${toneBorder[tone]} bg-[var(--bg-surface)] ${toneText[tone]} hover:${toneBg[tone]}`
                  }`}
                >
                  <StatusMark tone={tone} className="h-2.5 w-2.5" />
                  <span>{b.id}</span>
                  <span aria-hidden className="text-[var(--ink-muted)]">·</span>
                  <span>{b.status}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {selectedBranch && (
          <button
            type="button"
            onClick={() => onSelectBranch(null)}
            className="whitespace-nowrap font-mono text-[10.5px] text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          >
            Show all
          </button>
        )}
        {frozen && onReviewGate && (
          <Button variant="secondary" size="sm" onClick={onReviewGate} className="h-6 px-2 text-[10.5px]">
            Review gate
          </Button>
        )}
      </div>
    </div>
  );
}
