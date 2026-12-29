import { Check, Copy } from "lucide-react";
import { useState } from "react";
import type { WireFrame } from "../../lib/types";
import { MetaMark } from "../ui";

function pretty(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Wireshark-style split inspector: chronological tools/call frames + dissected JSON + SHA-256 readout. */
export function WireFrames({ wire }: { wire: WireFrame[] | null }) {
  const [sel, setSel] = useState(0);
  const [copied, setCopied] = useState(false);
  const [dirFilter, setDirFilter] = useState<"all" | "out" | "in">("all");
  const [query, setQuery] = useState("");

  if (!wire) {
    return (
      <p className="p-4 text-xs text-[var(--ink-muted)]">
        Wire frames are part of the recorded replay; server runs stream events only.
      </p>
    );
  }
  if (!wire.length) {
    return <p className="p-4 text-xs text-[var(--ink-muted)]">No tools/call frames recorded.</p>;
  }

  const q = query.trim().toLowerCase();
  const filtered = wire.filter((w) => {
    if (dirFilter === "out" && w.direction !== "agent->server") return false;
    if (dirFilter === "in" && w.direction === "agent->server") return false;
    if (!q) return true;
    return (
      w.server_id.toLowerCase().includes(q) ||
      w.raw.toLowerCase().includes(q) ||
      String(w.jsonrpc_id).includes(q)
    );
  });

  const safeIdx = filtered.length ? Math.min(sel, filtered.length - 1) : 0;
  const f = filtered.length ? filtered[safeIdx] : null;

  const copyHash = () => {
    if (!f?.raw_sha256) return;
    navigator.clipboard?.writeText(f.raw_sha256).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }, () => {});
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 md:grid-cols-[21rem_1fr]">
      <div className="flex min-h-0 flex-col border-b border-[var(--border-hair)] bg-[var(--bg-surface)] md:border-b-0 md:border-r">
        <div className="shrink-0 space-y-1.5 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] p-2">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex overflow-hidden rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-surface)] font-mono text-[10px]" role="group" aria-label="Filter frame direction">
              {(
                [
                  ["all", "All"],
                  ["out", "→ Out"],
                  ["in", "← In"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={dirFilter === id}
                  onClick={() => { setDirFilter(id); setSel(0); }}
                  className={`px-2 py-0.5 transition-colors ${
                    dirFilter === id
                      ? "bg-[var(--ink-primary)] font-semibold text-[var(--bg-surface)]"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="font-mono text-[10px] tabular-nums text-[var(--ink-muted)]">
              {filtered.length}/{wire.length}
            </span>
          </div>
          <input
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSel(0); }}
            placeholder="Filter tool, server, payload…"
            aria-label="Filter wire frames"
            className="h-6 w-full rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-surface)] px-2 font-mono text-[10.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
        <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
          <caption className="sr-only">tools/call frames</caption>
          <thead className="sticky top-0 bg-[var(--bg-inset)] text-[10px] text-[var(--ink-muted)]">
            <tr className="border-b border-[var(--border-hair)]">
              <th className="px-2 py-1.5 font-medium">dir</th>
              <th className="px-2 py-1.5 font-medium">server</th>
              <th className="px-2 py-1.5 font-medium">id</th>
              <th className="px-2 py-1.5 font-medium">tool</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hair)]">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-center font-mono text-[10.5px] text-[var(--ink-muted)]">
                  No frames match “{query}”.
                </td>
              </tr>
            ) : (
              filtered.map((w, i) => {
                let name = "response";
                try {
                  name = (JSON.parse(w.raw) as { params?: { name?: string } }).params?.name ?? "response";
                } catch { /* plain */ }
                const active = i === safeIdx;
                return (
                  <tr
                    key={`${w.server_id}-${w.seq}`}
                    className={active ? "bg-[var(--bg-subtle)]" : "hover:bg-[var(--bg-inset)]"}
                  >
                    <td colSpan={4} className="p-0">
                      <button
                        type="button"
                        aria-pressed={active}
                        onClick={() => { setSel(i); setCopied(false); }}
                        className="grid w-full grid-cols-[2.2rem_5.8rem_2.4rem_1fr] items-center gap-1 px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-focus)]"
                      >
                        <span className={w.direction === "agent->server" ? "text-[var(--sig-gate)]" : "text-[var(--sig-ok)]"}>
                          {w.direction === "agent->server" ? "→" : "←"}
                        </span>
                        <span className="truncate text-[var(--ink-secondary)]">{w.server_id}</span>
                        <span className="text-[var(--ink-muted)]">#{String(w.jsonrpc_id)}</span>
                        <span className={`truncate ${active ? "font-semibold text-[var(--ink-primary)]" : "text-[var(--ink-primary)]"}`}>
                          {name}
                        </span>
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        </div>
      </div>

      <div className="flex min-h-0 flex-col bg-[var(--bg-inset)]">
        {!f ? (
          <div className="flex flex-1 items-center justify-center p-6 font-mono text-[11px] text-[var(--ink-muted)]">
            No frames match “{query}”.
          </div>
        ) : (
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hair)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[11px]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--ink-secondary)]">
                <span>{f.direction}</span>
                <span aria-hidden className="text-[var(--border-strong)]">·</span>
                <span>{f.status}</span>
                <span aria-hidden className="text-[var(--border-strong)]">·</span>
                <span>id {String(f.jsonrpc_id)}</span>
                {f.truncated && <MetaMark tone="private">truncated for display</MetaMark>}
              </div>
              {f.raw_sha256 && (
                <button
                  type="button"
                  onClick={copyHash}
                  className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-inset)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
                  title={f.raw_sha256}
                >
                  {copied ? <Check aria-hidden className="h-3 w-3 text-[var(--sig-ok)]" /> : <Copy aria-hidden className="h-3 w-3" />}
                  <span>sha256 {f.raw_sha256.slice(0, 12)}…</span>
                </button>
              )}
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-primary)]">
              {pretty(f.raw)}
            </pre>
          </>
        )}
      </div>
    </div>
  );
}
