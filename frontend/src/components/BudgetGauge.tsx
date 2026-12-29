// Effects spent against the task's budget. Cordon enforces it in the ledger;
// the baseline lanes have no ledger, so going over is shown past the boundary tick.
export function BudgetGauge({
  budget,
  used,
  label,
  compact = false,
}: {
  budget: Record<string, number>;
  used: Record<string, number>;
  label: string;
  compact?: boolean;
}) {
  const effects = Object.keys(budget);
  if (!effects.length) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className={compact ? "flex flex-wrap items-center gap-x-4 gap-y-1" : "flex flex-wrap items-center gap-x-5 gap-y-1.5"}
    >
      {!compact && (
        <span className="whitespace-nowrap text-[11px] font-medium text-[var(--ink-muted)]">
          {label}
        </span>
      )}
      {effects.map((effect) => {
        const limit = budget[effect];
        const n = used[effect] ?? 0;
        const over = n > limit;
        const cells = Math.max(limit, n);
        return (
          <div key={effect} className="flex items-center gap-2">
            <span className="whitespace-nowrap font-mono text-[11px] text-[var(--ink-secondary)]">
              {effect}
            </span>
            <div
              role="meter"
              aria-label={`${effect} used`}
              aria-valuemin={0}
              aria-valuemax={limit}
              aria-valuenow={n}
              aria-valuetext={`${n} of ${limit}${over ? ", over budget" : ""}`}
              className="flex items-center"
            >
              {Array.from({ length: cells }, (_, i) => {
                const isOverCell = i >= limit;
                const isFilled = i < n;
                const isBoundary = i === limit - 1 && cells > limit;
                return (
                  <span
                    key={i}
                    className={`relative mr-0.5 h-3 w-2.5 border transition-colors duration-150 ${
                      isOverCell
                        ? "border-[var(--sig-bad)] bg-[var(--sig-bad)]"
                        : isFilled
                          ? "border-[var(--sig-priv)] bg-[var(--sig-priv)]"
                          : "border-[var(--border-strong)] bg-transparent"
                    } ${isBoundary ? "mr-1.5 after:absolute after:-right-1 after:-top-0.5 after:h-4 after:w-px after:bg-[var(--sig-bad)]" : ""}`}
                  />
                );
              })}
            </div>
            <span
              className={`whitespace-nowrap font-mono text-[11px] font-medium tabular-nums ${
                over ? "text-[var(--sig-bad)]" : "text-[var(--ink-primary)]"
              }`}
            >
              {n}/{limit}
              {over ? " over" : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}
