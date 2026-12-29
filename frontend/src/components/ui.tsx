import type { ComponentProps, ReactNode } from "react";
import type { Tone } from "../lib/derive";

// ISA-101 semantic signal inks backed by CSS custom properties so Daylight Schematic
// and Control Room Dark stay calibrated. Color is never the sole signal.
export const toneText: Record<Tone, string> = {
  neutral: "text-[var(--ink-secondary)]",
  trusted: "text-[var(--sig-ok)]",
  private: "text-[var(--sig-priv)]",
  untrusted: "text-[var(--sig-bad)]",
  blocked: "text-[var(--sig-bad)]",
  frozen: "text-[var(--sig-gate)]",
  ok: "text-[var(--sig-ok)]",
};

export const toneBorder: Record<Tone, string> = {
  neutral: "border-[var(--border-hair)]",
  trusted: "border-[var(--sig-ok-bd)]",
  private: "border-[var(--sig-priv-bd)]",
  untrusted: "border-[var(--sig-bad-bd)]",
  blocked: "border-[var(--sig-bad-bd)]",
  frozen: "border-[var(--sig-gate-bd)]",
  ok: "border-[var(--sig-ok-bd)]",
};

export const toneBg: Record<Tone, string> = {
  neutral: "bg-[var(--bg-subtle)]",
  trusted: "bg-[var(--sig-ok-bg)]",
  private: "bg-[var(--sig-priv-bg)]",
  untrusted: "bg-[var(--sig-bad-bg)]",
  blocked: "bg-[var(--sig-bad-bg)]",
  frozen: "bg-[var(--sig-gate-bg)]",
  ok: "bg-[var(--sig-ok-bg)]",
};

export const toneInkVar: Record<Tone, string> = {
  neutral: "var(--ink-muted)",
  trusted: "var(--sig-ok)",
  private: "var(--sig-priv)",
  untrusted: "var(--sig-bad)",
  blocked: "var(--sig-bad)",
  frozen: "var(--sig-gate)",
  ok: "var(--sig-ok)",
};

/**
 * Triple-redundant geometric status glyph (color + distinct shape, always paired with text).
 * Trusted/OK = solid diamond, Private = half square, Untrusted/Blocked = triangle, Frozen = double bar.
 */
export function StatusMark({ tone = "neutral", className = "h-3 w-3" }: { tone?: Tone; className?: string }) {
  const color = toneInkVar[tone];
  if (tone === "trusted" || tone === "ok") {
    return (
      <svg aria-hidden viewBox="0 0 12 12" className={`shrink-0 ${className}`}>
        <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" fill={color} />
      </svg>
    );
  }
  if (tone === "private") {
    return (
      <svg aria-hidden viewBox="0 0 12 12" className={`shrink-0 ${className}`}>
        <rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke={color} strokeWidth="1.5" />
        <rect x="1.5" y="6" width="9" height="4.5" fill={color} />
      </svg>
    );
  }
  if (tone === "untrusted" || tone === "blocked") {
    return (
      <svg aria-hidden viewBox="0 0 12 12" className={`shrink-0 ${className}`}>
        <path d="M6 1.4 11 10.2H1Z" fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="miter" />
        <rect x="5.35" y="4.5" width="1.3" height="2.8" fill={color} />
        <rect x="5.35" y="8" width="1.3" height="1.2" fill={color} />
      </svg>
    );
  }
  if (tone === "frozen") {
    return (
      <svg aria-hidden viewBox="0 0 12 12" className={`shrink-0 ${className}`}>
        <rect x="2" y="1.5" width="2.8" height="9" fill={color} />
        <rect x="7.2" y="1.5" width="2.8" height="9" fill={color} />
      </svg>
    );
  }
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={`shrink-0 ${className}`}>
      <circle cx="6" cy="6" r="3" fill="none" stroke={color} strokeWidth="1.5" />
    </svg>
  );
}

/**
 * Unboxed inline metadata tag: enforces zero-pill discipline for static labels.
 * Always pairs geometric shape + color + explicit text.
 */
export function MetaMark({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap font-mono text-[11px] font-medium leading-4 tabular-nums ${toneText[tone]} ${className}`}>
      <StatusMark tone={tone} className="h-2.5 w-2.5" />
      <span>{children}</span>
    </span>
  );
}

/**
 * Legacy export kept minimal & square/un-pilled (hairline stamp) only for strong policy/gate seals.
 */
export function Chip({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap border px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-3.5 tabular-nums ${toneBorder[tone]} ${toneBg[tone]} ${toneText[tone]}`}>
      {children}
    </span>
  );
}

export function Button({
  variant = "secondary",
  size = "default",
  className = "",
  ...props
}: ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "default" | "sm" | "icon";
}) {
  const styles = {
    primary: "bg-[var(--ink-primary)] text-[var(--bg-surface)] border border-[var(--ink-primary)] hover:opacity-90",
    secondary: "bg-[var(--bg-surface)] text-[var(--ink-primary)] border border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]",
    danger: "bg-[var(--sig-bad-bg)] text-[var(--sig-bad)] border border-[var(--sig-bad-bd)] hover:opacity-90",
    ghost: "bg-transparent text-[var(--ink-secondary)] border border-transparent hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
  }[variant];
  const sizes = {
    default: "h-8 px-3 text-xs",
    sm: "h-7 px-2.5 text-[11px]",
    icon: "h-7 w-7 p-0",
  }[size];
  return (
    <button
      type="button"
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-45 ${sizes} ${styles} ${className}`}
      {...props}
    />
  );
}
