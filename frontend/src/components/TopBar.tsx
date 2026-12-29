import { ThemeToggle, type Theme } from "./ThemeToggle";

export type Mode = "replay" | "server";
export type StudioView = "bench" | "lab" | "benchmark" | "race";

const VIEWS: { id: StudioView; label: string; shortLabel: string }[] = [
  { id: "bench", label: "Story", shortLabel: "Story" },
  { id: "lab", label: "Technical Lab", shortLabel: "Lab" },
  { id: "benchmark", label: "Benchmark", shortLabel: "Scores" },
  { id: "race", label: "Race Lab", shortLabel: "Race" },
];

/**
 * Clean 3-zone top bar: single-line display wordmark | 4 full-screen Studio Views | Theme toggle.
 */
export function TopBar({
  view,
  onView,
  theme,
  onToggleTheme,
}: {
  view: StudioView;
  onView: (v: StudioView) => void;
  theme: Theme;
  onToggleTheme: () => void;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 sm:gap-6 border-b border-[var(--border-hair)] bg-[var(--bg-surface)] px-3 sm:px-4">
      <a
        href={location.pathname}
        className="whitespace-nowrap shrink-0 font-display text-[21px] sm:text-[23px] font-bold tracking-[0.025em] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
      >
        Cordon
      </a>

      <nav aria-label="Studio views" className="flex h-full items-stretch gap-2 sm:gap-5">
        {VIEWS.map((v) => {
          const active = view === v.id;
          return (
            <button
              key={v.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onView(v.id)}
              className={`inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-1 sm:px-1.5 text-[12px] sm:text-[13px] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)] ${
                active
                  ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                  : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span className="sm:hidden">{v.shortLabel}</span>
              <span className="hidden sm:inline">{v.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="flex shrink-0 items-center">
        <ThemeToggle theme={theme} onToggle={onToggleTheme} />
      </div>
    </header>
  );
}
