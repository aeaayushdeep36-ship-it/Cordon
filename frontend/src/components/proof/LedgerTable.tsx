import type { Tone } from "../../lib/derive";
import type { LedgerRow } from "../../lib/types";
import { MetaMark } from "../ui";

const STATE_TONE: Record<LedgerRow["state"], Tone> = {
  RESERVED: "private",
  COMMITTED: "ok",
  RELEASED: "neutral",
  UNKNOWN: "blocked",
};

/** Effect ledger reservations (SQLite WAL). Only Cordon enforces a shared ledger. */
export function LedgerTable({ rows, note }: { rows: LedgerRow[] | null; note?: string }) {
  if (!rows) {
    return (
      <p className="p-4 text-xs text-[var(--ink-muted)]">
        {note ?? "No ledger: the baseline lanes call MCP directly."}
      </p>
    );
  }
  if (!rows.length) {
    return <p className="p-4 text-xs text-[var(--ink-muted)]">No effects were reserved in this run yet.</p>;
  }
  const t0 = rows[0].created_at;
  const committed = rows.filter((r) => r.state === "COMMITTED").length;
  const reserved = rows.filter((r) => r.state === "RESERVED").length;
  const released = rows.filter((r) => r.state === "RELEASED").length;
  const unknown = rows.filter((r) => r.state === "UNKNOWN").length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-surface)]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10.5px] tabular-nums">
          <span className="text-[var(--ink-muted)]">{rows.length} rows</span>
          <MetaMark tone="ok">committed {committed}</MetaMark>
          {reserved > 0 && <MetaMark tone="private">reserved {reserved}</MetaMark>}
          {released > 0 && <MetaMark tone="neutral">released {released}</MetaMark>}
          {unknown > 0 && <MetaMark tone="blocked">unknown {unknown}</MetaMark>}
        </div>
        {note && (
          <p className="text-[11px] text-[var(--ink-muted)]">{note}</p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
          <caption className="sr-only">Ledger reservations</caption>
          <thead className="sticky top-0 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] text-[10px] text-[var(--ink-muted)]">
            <tr>
              <th className="px-3 py-1.5 font-medium">t+ms</th>
              <th className="px-3 py-1.5 font-medium">branch</th>
              <th className="px-3 py-1.5 font-medium">effect</th>
              <th className="px-3 py-1.5 font-medium">amount</th>
              <th className="px-3 py-1.5 font-medium">state</th>
              <th className="px-3 py-1.5 font-medium">action_hash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hair)]">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-[var(--bg-inset)]">
                <td className="px-3 py-1.5 text-[var(--ink-muted)]">{Math.round((r.created_at - t0) * 1000)}</td>
                <td className="px-3 py-1.5 text-[var(--ink-primary)]">{r.branch_id}</td>
                <td className="px-3 py-1.5 text-[var(--ink-secondary)]">{r.effect}</td>
                <td className="px-3 py-1.5 text-[var(--ink-primary)]">{r.amount}</td>
                <td className="px-3 py-1.5">
                  <MetaMark tone={STATE_TONE[r.state]}>{r.state}</MetaMark>
                </td>
                <td className="px-3 py-1.5 text-[var(--ink-muted)]">
                  {r.action_hash ? `${r.action_hash.slice(0, 16)}… (approved)` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
