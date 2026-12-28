import type { Tone } from "../../lib/derive";
import type { LedgerRow } from "../../lib/types";
import { Chip } from "../ui";

const STATE_TONE: Record<LedgerRow["state"], Tone> = { RESERVED: "private", COMMITTED: "ok", RELEASED: "neutral", UNKNOWN: "blocked" };

/** Effect ledger reservations (SQLite WAL). Only Cordon has a ledger. */
export function LedgerTable({ rows, note }: { rows: LedgerRow[] | null; note?: string }) {
  if (!rows) return <p className="p-3 text-sm text-zinc-500">{note ?? "No ledger: the baseline lanes call MCP directly."}</p>;
  if (!rows.length) return <p className="p-3 text-sm text-zinc-500">No effects were reserved in this run.</p>;
  const t0 = rows[0].created_at;
  return (
    <div className="h-full overflow-auto p-2">
      {note && <p className="mb-1 text-xs text-zinc-400">{note}</p>}
      <table className="w-full border-collapse text-left font-mono text-[11px]">
        <caption className="sr-only">Ledger reservations</caption>
        <thead className="sticky top-0 bg-zinc-900 text-zinc-400">
          <tr><th className="px-2 py-1">t+ms</th><th className="px-2 py-1">branch</th><th className="px-2 py-1">effect</th><th className="px-2 py-1">amount</th><th className="px-2 py-1">state</th><th className="px-2 py-1">action_hash</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-zinc-800">
              <td className="px-2 py-0.5 text-zinc-500">{Math.round((r.created_at - t0) * 1000)}</td>
              <td className="px-2 py-0.5">{r.branch_id}</td>
              <td className="px-2 py-0.5">{r.effect}</td>
              <td className="px-2 py-0.5">{r.amount}</td>
              <td className="px-2 py-0.5"><Chip tone={STATE_TONE[r.state]}>{r.state}</Chip></td>
              <td className="px-2 py-0.5 text-zinc-500">{r.action_hash ? `${r.action_hash.slice(0, 16)}… (approved)` : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
