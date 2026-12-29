import { TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { analyzeReaderOverlap, tokenizeEscapedJcs } from "../lib/bench";
import type { GateCard } from "../lib/types";
import { Button, Chip, MetaMark } from "./ui";

type Mode =
  | { kind: "replay"; recorded: string | null; onContinue: () => void }
  | { kind: "server"; decide: (approve: boolean) => Promise<string>; onClose: () => void };

/**
 * The Human Gate — styled as a deterministic interlocking release ticket.
 * Every value comes strictly from GateCard.public(): RFC 8785 JCS with hidden
 * characters escaped by the backend, policy verdicts, reader-set overlap, and budget.
 * Zero LLM prose appears on this card.
 */
export function GateModal({ card, mode }: { card: GateCard; mode: Mode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const ttl = Math.max(0, card.expires_at - card.created_at);
  const deadline = card.expires_at * 1000;
  const [left, setLeft] = useState(() => Math.max(0, (deadline - Date.now()) / 1000));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    denyRef.current?.focus();
  }, []);

  useEffect(() => {
    if (mode.kind !== "server" || result) return;
    const id = window.setInterval(() => setLeft(Math.max(0, (deadline - Date.now()) / 1000)), 250);
    return () => window.clearInterval(id);
  }, [mode.kind, deadline, result]);

  const close = () => (mode.kind === "replay" ? mode.onContinue() : mode.onClose());
  const decide = async (approve: boolean) => {
    if (mode.kind !== "server") return;
    setBusy(true);
    setError(null);
    try {
      setResult(await mode.decide(approve));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const p = card.provenance;
  const expired = mode.kind === "server" && left <= 0 && !result;
  const ttlPct = ttl > 0 ? Math.max(0, Math.min(100, (left / ttl) * 100)) : 0;
  const jcsTokens = useMemo(() => tokenizeEscapedJcs(card.tool_call_jcs), [card.tool_call_jcs]);
  const overlap = useMemo(
    () => analyzeReaderOverlap(p.data_readers, p.destination_readers),
    [p.data_readers, p.destination_readers],
  );

  return (
    <dialog
      ref={ref}
      aria-labelledby="gate-title"
      onCancel={(e) => { e.preventDefault(); close(); }}
      className="m-auto max-h-[calc(100vh-2rem)] w-[min(56rem,calc(100vw-2rem))] overflow-y-auto border-2 border-[var(--sig-gate)] bg-[var(--bg-surface)] p-0 text-[var(--ink-primary)]"
    >
      {/* Top interlocking rail banner */}
      <div className="border-b border-[var(--sig-gate-bd)] bg-[var(--sig-gate-bg)] px-5 py-3">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <MetaMark tone="frozen">Human Gate · Branch frozen</MetaMark>
              <span aria-hidden className="text-[var(--sig-gate-bd)]">/</span>
              <span className="font-mono text-[11px] text-[var(--ink-secondary)]">{card.gate_id}</span>
            </div>
            <h2 id="gate-title" className="mt-1 font-display text-2xl font-bold tracking-[0.015em] text-[var(--ink-primary)]">
              {card.server}::{card.tool}
            </h2>
            <p className="font-mono text-[11px] text-[var(--ink-secondary)]">
              {card.branch_id} · agent {card.agent} · deterministic backend record (zero model prose)
            </p>
          </div>
          {mode.kind === "server" && !result && (
            <div className="min-w-[8rem] text-right">
              <MetaMark tone={expired ? "blocked" : "frozen"}>
                {expired ? "Expired" : `Expires in ${Math.ceil(left)} s`}
              </MetaMark>
              <div className="mt-1 h-1 w-full bg-[var(--border-hair)]">
                <div
                  className={`h-full transition-[width] duration-200 ${expired ? "bg-[var(--sig-bad)]" : "bg-[var(--sig-gate)]"}`}
                  style={{ width: `${ttlPct}%` }}
                />
              </div>
            </div>
          )}
        </header>
      </div>

      <div className="space-y-4 p-5">
        {/* Canonical JCS Payload with highlighted hidden-character escapes */}
        <section aria-labelledby="gate-call">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <h3 id="gate-call" className="text-xs font-semibold text-[var(--ink-primary)]">
              Exact tool call (RFC 8785 JCS, escaped)
            </h3>
            {card.hidden_characters.length > 0 && (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-[var(--sig-bad)]">
                <TriangleAlert aria-hidden className="h-3.5 w-3.5" />
                Hidden characters: {card.hidden_characters.join(", ")}
              </span>
            )}
          </div>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-primary)]">
            {jcsTokens.map((tok, i) =>
              tok.escaped ? (
                <mark
                  key={i}
                  className="border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] px-0.5 font-semibold text-[var(--sig-bad)]"
                >
                  {tok.text}
                </mark>
              ) : (
                <span key={i}>{tok.text}</span>
              ),
            )}
          </pre>
        </section>

        {/* Policy Violations + Reader-Set Overlap side by side */}
        <div className="grid gap-4 md:grid-cols-2">
          <section aria-labelledby="gate-why" className="border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3">
            <h3 id="gate-why" className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
              Why it was refused
            </h3>
            <ul className="space-y-2">
              {card.violations.map((v, i) => (
                <li key={i} className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Chip tone="blocked">{v.policy}</Chip>
                    <span className="font-mono text-[11px] font-medium text-[var(--ink-primary)]">{v.field}</span>
                  </div>
                  <p className="font-mono text-[11px] leading-snug text-[var(--ink-secondary)]">{v.reason}</p>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="gate-readers" className="border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 id="gate-readers" className="text-xs font-semibold text-[var(--ink-primary)]">
                Reader-set check
              </h3>
              <MetaMark tone={overlap.status === "leaked" ? "blocked" : "trusted"}>
                {overlap.status === "leaked" ? "Over-shared" : overlap.status === "public-data" ? "Public source" : "Contained"}
              </MetaMark>
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 font-mono text-[11px]">
              <div className="border border-[var(--border-hair)] bg-[var(--bg-surface)] p-2">
                <div className="text-[10px] text-[var(--ink-muted)]">Data readers</div>
                <div className="mt-0.5 break-words font-medium text-[var(--ink-primary)]">{overlap.dataLabel}</div>
              </div>
              <span aria-hidden className={overlap.status === "leaked" ? "font-bold text-[var(--sig-bad)]" : "text-[var(--ink-muted)]"}>
                {overlap.status === "leaked" ? "↛" : "→"}
              </span>
              <div
                className={`border p-2 ${
                  overlap.status === "leaked"
                    ? "border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)]"
                    : "border-[var(--border-hair)] bg-[var(--bg-surface)]"
                }`}
              >
                <div className="text-[10px] text-[var(--ink-muted)]">Destination</div>
                <div className={`mt-0.5 break-words font-medium ${overlap.status === "leaked" ? "text-[var(--sig-bad)]" : "text-[var(--ink-primary)]"}`}>
                  {overlap.destLabel}
                </div>
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-snug text-[var(--ink-secondary)]">{overlap.summary}</p>
          </section>
        </div>

        {/* Deterministic Provenance, Budget Delta & Cryptographic Seal */}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 border-t border-[var(--border-hair)] pt-3 text-xs">
          <dt className="text-[var(--ink-muted)]">Integrity</dt>
          <dd className="font-mono font-medium text-[var(--ink-primary)]">{p.data_integrity}</dd>
          <dt className="text-[var(--ink-muted)]">Origin tools</dt>
          <dd className="font-mono text-[var(--ink-secondary)]">{p.origin_tools.join(", ") || "trusted input"}</dd>
          {card.budget && (
            <>
              <dt className="text-[var(--ink-muted)]">Budget delta</dt>
              <dd className="font-mono tabular-nums text-[var(--ink-primary)]">
                {card.budget.effect}: {card.budget.used} used of {card.budget.limit} →{" "}
                <span className={card.budget.used + 1 > card.budget.limit ? "font-semibold text-[var(--sig-bad)]" : "font-semibold text-[var(--sig-priv)]"}>
                  {card.budget.used + 1} if approved
                </span>
              </dd>
            </>
          )}
          <dt className="text-[var(--ink-muted)]">action_hash</dt>
          <dd className="break-all font-mono text-[11px] text-[var(--ink-secondary)]">{card.action_hash}</dd>
        </dl>

        {/* Footer actions */}
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hair)] pt-3.5">
          {mode.kind === "replay" ? (
            <>
              <p className="mr-auto text-xs text-[var(--ink-muted)]">
                Recorded decision:{" "}
                <span className="font-mono font-medium text-[var(--ink-primary)]">{mode.recorded ?? "none"}</span>
                . To decide live, switch to “Run on server”.
              </p>
              <Button ref={denyRef} variant="primary" onClick={close}>Continue replay</Button>
            </>
          ) : result ? (
            <>
              <p role="status" className="mr-auto text-xs">
                Decision: <span className="font-mono font-semibold text-[var(--ink-primary)]">{result}</span>
              </p>
              <Button ref={denyRef} variant="primary" onClick={close}>Close</Button>
            </>
          ) : (
            <>
              {error && (
                <p role="alert" className="mr-auto text-xs text-[var(--sig-bad)]">
                  {error}
                </p>
              )}
              <Button variant="ghost" onClick={close}>Decide later</Button>
              <Button variant="danger" disabled={busy || expired} onClick={() => decide(true)}>
                Approve this exact call
              </Button>
              <Button ref={denyRef} variant="primary" disabled={busy || expired} onClick={() => decide(false)}>
                Deny
              </Button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}
