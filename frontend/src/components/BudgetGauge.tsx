// Effects spent against the task's budget. Cordon enforces it in the ledger;
// the baseline lanes have no ledger, so going over is shown, not prevented.
export function BudgetGauge({ budget, used, label, compact = false }: {
  budget: Record<string, number>;
  used: Record<string, number>;
  label: string;
  compact?: boolean;
}) {
  const effects = Object.keys(budget);
  if (!effects.length) return null;
  return (
    <div role="group" aria-label={label} className={compact ? "flex flex-wrap gap-x-3 gap-y-1" : "flex items-center gap-4"}>
      {!compact && <span className="text-xs text-zinc-400">{label}</span>}
      {effects.map((effect) => {
        const limit = budget[effect];
        const n = used[effect] ?? 0;
        const over = n > limit;
        const cells = Math.max(limit, n);
        return (
          <div key={effect} className="flex items-center gap-1.5">
            <span className="font-mono text-[11px] text-zinc-400">{effect}</span>
            <div role="meter" aria-label={`${effect} used`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={n}
              aria-valuetext={`${n} of ${limit}${over ? ", over budget" : ""}`} className="flex gap-0.5">
              {Array.from({ length: cells }, (_, i) => (
                <span key={i} className={`h-2.5 w-2.5 rounded-sm border ${
                  i >= limit ? "border-red-500 bg-red-500" : i < n ? "border-amber-400 bg-amber-400" : "border-zinc-600 bg-transparent"}`} />
              ))}
            </div>
            <span className={`font-mono text-[11px] ${over ? "text-red-300" : "text-zinc-300"}`}>
              {n}/{limit}{over ? " over" : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}
