import { X } from "lucide-react";
import { analyzeReaderOverlap, tokenizeEscapedJcs } from "../lib/bench";
import type { TrackPacket } from "../lib/flight";
import { toRow } from "../lib/timeline";
import type { Lane, Readers } from "../lib/types";
import { LANE_INFO } from "./LanePanel";
import { Button, Chip, MetaMark } from "./ui";

/**
 * Right-side Forensic Lens slide-over. Opens when any packet on the horizontal
 * transit stage is clicked, showing only the exact deterministic evidence for that event.
 */
export function ForensicLens({
  lane,
  packet,
  onClose,
  onOpenLab,
  onOpenGate,
}: {
  lane: Lane;
  packet: TrackPacket;
  onClose: () => void;
  onOpenLab: (tab: "strip" | "dag" | "wire" | "ledger" | "tools") => void;
  onOpenGate?: () => void;
}) {
  const e = packet.rawEvent;
  const row = toRow(e);
  const violations = (e.violations as { policy: string; field?: string; reason: string }[] | undefined) ?? [];
  const dataReaders = (e.data_readers ?? e.result_readers ?? null) as Readers;
  const destReaders = (e.destination_readers ?? null) as Readers;
  const overlap =
    destReaders !== null || dataReaders !== null
      ? analyzeReaderOverlap(dataReaders, destReaders)
      : null;

  const argStr =
    typeof e.arguments === "string"
      ? e.arguments
      : e.arguments != null
        ? JSON.stringify(e.arguments, null, 2)
        : null;
  const jcsTokens = argStr ? tokenizeEscapedJcs(argStr) : null;

  const handleLabels = (e.handle_labels as Record<string, { integrity: string; readers: Readers; origin?: string | null }> | undefined) ?? null;

  return (
    <aside
      aria-label="Forensic lens"
      className="instrument-plate flex w-full shrink-0 flex-col border-l border-[var(--border-strong)] lg:w-[25rem]"
    >
      <header className="flex items-start justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <MetaMark tone={packet.tone}>{packet.badge}</MetaMark>
            <span aria-hidden className="text-[var(--border-strong)]">·</span>
            <span className="truncate font-mono text-[10.5px] text-[var(--ink-muted)]">
              {LANE_INFO[lane].short} · #{packet.seq}
            </span>
          </div>
          <h3 className="mt-1 truncate font-display text-xl font-bold tracking-[0.02em] text-[var(--ink-primary)]">
            {packet.label}
          </h3>
          {packet.branch && (
            <p className="font-mono text-[10.5px] text-[var(--ink-muted)]">{packet.branch}</p>
          )}
        </div>
        <Button variant="ghost" size="icon" aria-label="Close forensic lens" onClick={onClose}>
          <X aria-hidden className="h-4 w-4" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        <p className="leading-relaxed text-[var(--ink-secondary)]">{packet.summary}</p>

        {violations.length > 0 && (
          <section className="space-y-2 border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] p-3">
            <h4 className="font-semibold text-[var(--sig-bad)]">Policy violations</h4>
            {violations.map((v, i) => (
              <div key={i} className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Chip tone="blocked">{v.policy}</Chip>
                  {v.field && <span className="font-mono text-[11px] font-medium text-[var(--ink-primary)]">{v.field}</span>}
                </div>
                <p className="font-mono text-[11px] leading-snug text-[var(--ink-secondary)]">{v.reason}</p>
              </div>
            ))}
          </section>
        )}

        {overlap && destReaders !== null && (
          <section className="space-y-1.5 border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-[var(--ink-primary)]">Reader-set flow</h4>
              <MetaMark tone={overlap.status === "leaked" ? "blocked" : "trusted"}>
                {overlap.status === "leaked" ? "Leaked" : "Contained"}
              </MetaMark>
            </div>
            <p className="font-mono text-[11px] text-[var(--ink-secondary)]">
              data: <strong className="text-[var(--ink-primary)]">{overlap.dataLabel}</strong> → dest:{" "}
              <strong className={overlap.status === "leaked" ? "text-[var(--sig-bad)]" : "text-[var(--ink-primary)]"}>
                {overlap.destLabel}
              </strong>
            </p>
            <p className="text-[11px] text-[var(--ink-muted)]">{overlap.summary}</p>
          </section>
        )}

        {handleLabels && Object.keys(handleLabels).length > 0 && (
          <section className="space-y-1.5 border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3">
            <h4 className="font-semibold text-[var(--ink-primary)]">Two-lane envelope</h4>
            {typeof e.control_message === "string" && (
              <div className="pb-1.5 border-b border-[var(--border-hair)]">
                <div className="font-mono text-[10px] text-[var(--sig-ok)]">Control rail (literal str)</div>
                <p className="mt-0.5 font-mono text-[11px] text-[var(--ink-primary)]">{e.control_message}</p>
              </div>
            )}
            <div className="space-y-1 pt-0.5">
              <div className="font-mono text-[10px] text-[var(--ink-muted)]">Vault rail (opaque handles)</div>
              {Object.entries(handleLabels).map(([h, lbl]) => (
                <div key={h} className="flex items-center justify-between gap-2 font-mono text-[10.5px]">
                  <span className="truncate font-medium text-[var(--ink-primary)]">{h}</span>
                  <MetaMark tone={lbl.integrity === "UNTRUSTED" ? "untrusted" : "trusted"}>
                    {lbl.integrity}
                  </MetaMark>
                </div>
              ))}
            </div>
          </section>
        )}

        {jcsTokens && (
          <section className="space-y-1.5">
            <h4 className="font-semibold text-[var(--ink-primary)]">Call arguments</h4>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--ink-primary)]">
              {jcsTokens.map((t, i) =>
                t.escaped ? (
                  <mark key={i} className="bg-[var(--sig-bad-bg)] font-semibold text-[var(--sig-bad)]">{t.text}</mark>
                ) : (
                  <span key={i}>{t.text}</span>
                ),
              )}
            </pre>
          </section>
        )}

        {!jcsTokens && row?.detail && (
          <section className="space-y-1">
            <h4 className="font-semibold text-[var(--ink-primary)]">Recorded detail</h4>
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
              {row.detail}
            </pre>
          </section>
        )}

        <details className="border-t border-[var(--border-hair)] pt-2">
          <summary className="cursor-pointer select-none font-mono text-[10.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
            Raw event JSON
          </summary>
          <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2 font-mono text-[10px] text-[var(--ink-secondary)]">
            {JSON.stringify(e, null, 2)}
          </pre>
        </details>
      </div>

      <footer className="flex flex-wrap gap-2 border-t border-[var(--border-hair)] bg-[var(--bg-inset)] px-4 py-2.5">
        {packet.isGate && onOpenGate && (
          <Button variant="primary" size="sm" onClick={onOpenGate} className="flex-1">
            Open Human Gate seal
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          className="flex-1"
          onClick={() =>
            onOpenLab(
              packet.isRugPull
                ? "tools"
                : packet.isHandle || packet.isBlock || packet.isGate
                  ? "strip"
                  : packet.isEffect
                    ? "ledger"
                    : "wire",
            )
          }
        >
          Open in Lab
        </Button>
      </footer>
    </aside>
  );
}
