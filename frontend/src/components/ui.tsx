import type { ComponentProps, ReactNode } from "react";
import type { Tone } from "../lib/derive";

// Spec colours: emerald = TRUSTED, amber = PRIVATE, crimson = UNTRUSTED / FROZEN.
// Colour is never the only signal: every chip and row also carries text.
export const toneText: Record<Tone, string> = {
  neutral: "text-zinc-300",
  trusted: "text-emerald-300",
  private: "text-amber-300",
  untrusted: "text-red-300",
  blocked: "text-red-300",
  frozen: "text-sky-300",
  ok: "text-emerald-300",
};

export const toneBorder: Record<Tone, string> = {
  neutral: "border-zinc-700",
  trusted: "border-emerald-500/40",
  private: "border-amber-500/40",
  untrusted: "border-red-500/40",
  blocked: "border-red-500/60",
  frozen: "border-sky-400/60",
  ok: "border-emerald-500/60",
};

export const toneBg: Record<Tone, string> = {
  neutral: "bg-zinc-800/60",
  trusted: "bg-emerald-500/10",
  private: "bg-amber-500/10",
  untrusted: "bg-red-500/10",
  blocked: "bg-red-500/15",
  frozen: "bg-sky-500/10",
  ok: "bg-emerald-500/15",
};

export function Chip({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-px font-mono text-[11px] leading-4 ${toneBorder[tone]} ${toneBg[tone]} ${toneText[tone]}`}>
      {children}
    </span>
  );
}

export function Button({ variant = "secondary", className = "", ...props }: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const styles = {
    primary: "bg-zinc-100 text-zinc-900 hover:bg-white",
    secondary: "border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800",
    danger: "border border-red-500/60 bg-red-500/10 text-red-200 hover:bg-red-500/20",
    ghost: "text-zinc-300 hover:bg-zinc-800",
  }[variant];
  return (
    <button
      type="button"
      className={`inline-flex h-8 items-center gap-1.5 rounded px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
      {...props}
    />
  );
}
