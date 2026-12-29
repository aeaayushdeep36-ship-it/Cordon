import { Moon, Sun } from "lucide-react";

export type Theme = "light" | "dark";

export function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const isDark = theme === "dark";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? "Switch to Daylight Schematic light theme" : "Switch to Control Room dark theme"}
      title={isDark ? "Light theme (Daylight Schematic)" : "Dark theme (Control Room)"}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--border-hair)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
    >
      {isDark ? <Sun aria-hidden className="h-3.5 w-3.5" /> : <Moon aria-hidden className="h-3.5 w-3.5" />}
      <span className="hidden sm:inline">{isDark ? "Daylight" : "Dark"}</span>
    </button>
  );
}
