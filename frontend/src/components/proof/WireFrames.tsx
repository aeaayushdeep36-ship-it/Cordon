import { useState } from "react";
import type { WireFrame } from "../../lib/types";
import { Chip } from "../ui";

function pretty(raw: string): string {
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return raw; }
}

/** Every tools/call request and response the relay recorded for Lane 3, verbatim. */
export function WireFrames({ wire }: { wire: WireFrame[] | null }) {
  const [sel, setSel] = useState(0);
  if (!wire) return <p className="p-3 text-sm text-zinc-500">Wire frames are part of the recorded replay; server runs stream events only.</p>;
  if (!wire.length) return <p className="p-3 text-sm text-zinc-500">No tools/call frames recorded.</p>;
  const f = wire[Math.min(sel, wire.length - 1)];
  return (
    <div className="grid h-full min-h-0 grid-cols-[18rem_1fr] gap-2 p-2">
      <ol aria-label="tools/call frames" className="min-h-0 space-y-0.5 overflow-y-auto">
        {wire.map((w, i) => {
          let name = "";
          try { name = (JSON.parse(w.raw) as { params?: { name?: string } }).params?.name ?? ""; } catch { /* response */ }
          return (
            <li key={`${w.server_id}-${w.seq}`}>
              <button type="button" aria-pressed={i === sel} onClick={() => setSel(i)}
                className={`w-full rounded px-2 py-0.5 text-left font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-sky-400 ${i === sel ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900"}`}>
                {w.direction === "agent->server" ? "→" : "←"} {w.server_id} #{String(w.jsonrpc_id)} {name}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="min-h-0 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-2">
        <div className="mb-1 flex flex-wrap gap-1">
          <Chip>{f.direction}</Chip><Chip>{f.status}</Chip><Chip>id {String(f.jsonrpc_id)}</Chip>
          {f.raw_sha256 && <Chip>sha256 {f.raw_sha256.slice(0, 16)}…</Chip>}
          {f.truncated && <Chip tone="private">truncated for display</Chip>}
        </div>
        <pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-zinc-300">{pretty(f.raw)}</pre>
      </div>
    </div>
  );
}
