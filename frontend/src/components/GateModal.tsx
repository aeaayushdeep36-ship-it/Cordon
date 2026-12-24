import { TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readersText } from "../lib/derive";
import type { GateCard } from "../lib/types";
import { Button, Chip } from "./ui";

type Mode =
  | { kind: "replay"; recorded: string | null; onContinue: () => void }
  | { kind: "server"; decide: (approve: boolean) => Promise<string>; onClose: () => void };

/**
 * The Human Gate. Every value on it comes from GateCard.public(): the exact RFC 8785
 * tool call with hidden characters escaped by the backend, the policy verdicts, the
 * labels and the budget. Nothing on the card is written by a model.
 */
export function GateModal({ card, mode, firstSeenAt }: { card: GateCard; mode: Mode; firstSeenAt: number }) {
  const ref = useRef<HTMLDialogElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const ttl = Math.max(0, card.expires_at - card.created_at);
  // The 60 s window starts when this browser first received the card, not when the modal was last
  // opened: reopening it after "Decide later" must not show time that has already passed as unused.
  // The local clock is used on purpose, so a skewed server clock cannot change what is shown.
  const deadline = firstSeenAt + ttl * 1000;
  const [left, setLeft] = useState(() => Math.max(0, (deadline - Date.now()) / 1000));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // Focus the safe button on open, and again after a decision replaces the buttons (focus would
  // otherwise fall back to the page behind the dialog).
  useEffect(() => {
    denyRef.current?.focus();
  }, [result]);

  useEffect(() => {
    if (mode.kind !== "server" || result) return;
    const id = window.setInterval(() => setLeft(Math.max(0, (deadline - Date.now()) / 1000)), 250);
    return () => window.clearInterval(id);
  }, [mode.kind, deadline, result]);

  const close = () => (mode.kind === "replay" ? mode.onContinue() : mode.onClose());
  const decide = async (approve: boolean) => {
    if (mode.kind !== "server") return;
    setBusy(true);
    try {
      setResult(await mode.decide(approve));
    } catch (err) {
      setResult(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const p = card.provenance;
  const expired = mode.kind === "server" && left <= 0 && !result;

  return (
    <dialog ref={ref} aria-labelledby="gate-title" onCancel={(e) => { e.preventDefault(); close(); }}
      className="m-auto w-[min(56rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-y-auto rounded border border-sky-400/60 bg-zinc-950 p-0 text-zinc-100">
      <div className="space-y-3 p-4">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="gate-title" className="text-base font-semibold">Human Gate · branch frozen</h2>
            <p className="font-mono text-xs text-zinc-400">{card.branch_id} · agent {card.agent} · {card.gate_id}</p>
          </div>
          {mode.kind === "server" && !result && (
            <Chip tone={expired ? "blocked" : "frozen"}>{expired ? "expired" : `expires in ${Math.ceil(left)} s`}</Chip>
          )}
        </header>
        <p className="text-xs text-zinc-400">Built only from deterministic data. No text on this card was written by a model.</p>

        <section aria-labelledby="gate-call">
          <h3 id="gate-call" className="text-xs font-semibold text-zinc-300">Exact tool call · {card.server}::{card.tool} · RFC 8785 JCS, escaped</h3>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-zinc-800 bg-zinc-900 p-2 font-mono text-xs text-zinc-200">{card.tool_call_jcs}</pre>
          {card.hidden_characters.length > 0 && (
            <p className="mt-1 flex items-center gap-1 text-xs text-red-300">
              <TriangleAlert aria-hidden className="h-3.5 w-3.5" /> Hidden characters: {card.hidden_characters.join(", ")}
            </p>
          )}
        </section>

        <section aria-labelledby="gate-why">
          <h3 id="gate-why" className="text-xs font-semibold text-zinc-300">Why it was refused</h3>
          <ul className="mt-1 space-y-1">
            {card.violations.map((v, i) => (
              <li key={i} className="flex gap-2 text-xs"><Chip tone="blocked">{v.policy}</Chip><span className="font-mono text-zinc-300">{v.field}: {v.reason}</span></li>
            ))}
          </ul>
        </section>

        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-zinc-500">data</dt>
          <dd className="font-mono">{p.data_integrity} · readable by {readersText(p.data_readers)}</dd>
          <dt className="text-zinc-500">destination</dt>
          <dd className="font-mono">readable by {readersText(p.destination_readers)}</dd>
          <dt className="text-zinc-500">came from</dt>
          <dd className="font-mono">{p.origin_tools.join(", ") || "trusted input"}</dd>
          {card.budget && (<>
            <dt className="text-zinc-500">budget</dt>
            <dd className="font-mono">{card.budget.effect}: {card.budget.used} used of {card.budget.limit} → {card.budget.used + 1} if approved</dd>
          </>)}
          <dt className="text-zinc-500">action_hash</dt>
          <dd className="break-all font-mono text-zinc-300">{card.action_hash}</dd>
        </dl>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-800 pt-3">
          {mode.kind === "replay" ? (<>
            <p className="mr-auto text-xs text-zinc-400">
              Recorded decision: <span className="font-mono text-zinc-200">{mode.recorded ?? "none"}</span>. To decide yourself, use “Run on server”.
            </p>
            <Button ref={denyRef} variant="primary" onClick={close}>Continue replay</Button>
          </>) : result ? (<>
            <p role="status" className="mr-auto text-sm">Decision: <span className="font-mono">{result}</span></p>
            <Button ref={denyRef} variant="primary" onClick={close}>Close</Button>
          </>) : (<>
            <Button variant="ghost" onClick={close}>Decide later</Button>
            <Button variant="danger" disabled={busy || expired} onClick={() => decide(true)}>Approve this exact call</Button>
            <Button ref={denyRef} variant="primary" disabled={busy || expired} onClick={() => decide(false)}>Deny</Button>
          </>)}
        </footer>
      </div>
    </dialog>
  );
}
