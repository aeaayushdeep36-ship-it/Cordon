import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Tone } from "../lib/derive";
import { delegatedBranches, hopsFor, type HopStatus } from "../lib/wire";
import type { TraceEvent, WireFrame } from "../lib/types";
import { toneBg, toneBorder, toneText } from "./ui";

const STATUS: Record<HopStatus, { tone: Tone; text: string }> = {
  pending: { tone: "neutral", text: "waiting" },
  ok: { tone: "trusted", text: "done" },
  tainted: { tone: "untrusted", text: "carries untrusted data" },
  blocked: { tone: "blocked", text: "refused" },
  frozen: { tone: "frozen", text: "Human Gate" },
  sent: { tone: "private", text: "reached the server" },
  "not-sent": { tone: "ok", text: "nothing sent" },
};

/** Interactive 4-hop strip: Agent 1 → Handoff Broker → Agent 2 → MCP Proxy → MCP server. */
export function WireStrip({ events, wire }: { events: TraceEvent[]; wire: WireFrame[] | null }) {
  const branches = useMemo(() => delegatedBranches(events), [events]);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // Until the user picks one, follow the refused or frozen branch, else the latest handoff.
  const flagged = events.filter((e) => e.type === "tool_blocked" || e.type === "branch_frozen").map((e) => String(e.branch));
  const auto = branches.find((b) => flagged.includes(b)) ?? branches.at(-1) ?? null;
  const branch = picked && branches.includes(picked) ? picked : auto;
  useEffect(() => { if (!branches.length) setPicked(null); }, [branches.length]);

  if (!branch) {
    return <p className="px-3 py-4 text-sm text-zinc-500">The wire strip follows a delegated branch once the first handoff happens.</p>;
  }
  const hops = hopsFor(events, wire, branch);
  const latest = [...hops].reverse().find((h) => h.status !== "pending") ?? hops[0];
  const active = hops.find((h) => h.key === open) ?? latest;

  return (
    <div className="flex min-h-0 flex-col gap-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">4-hop wire strip</h2>
        <label className="flex items-center gap-1 text-xs text-zinc-400">
          branch
          <select value={branch} onChange={(e) => setPicked(e.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-zinc-100">
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>
      </div>
      <ol className="flex items-stretch gap-1" aria-label="Hops">
        {hops.map((h, i) => {
          const st = STATUS[h.status];
          return (
            <li key={h.key} className="flex min-w-0 flex-1 items-center gap-1">
              <button type="button" aria-pressed={active.key === h.key} onClick={() => setOpen(h.key)}
                className={`min-w-0 flex-1 rounded border px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-sky-400 ${toneBorder[st.tone]} ${active.key === h.key ? toneBg[st.tone] : "bg-zinc-900"}`}>
                <div className="flex items-baseline justify-between gap-1">
                  <span className="truncate text-xs font-semibold">{h.label}</span>
                  <span className={`shrink-0 text-[10px] ${toneText[st.tone]}`}>{st.text}</span>
                </div>
                <div className="truncate font-mono text-[10px] text-zinc-400">{h.actor}</div>
                <div className="line-clamp-2 text-[11px] text-zinc-300">{h.summary || "…"}</div>
              </button>
              {i < hops.length - 1 && <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-zinc-600" />}
            </li>
          );
        })}
      </ol>
      <div aria-live="polite" className="min-h-0 overflow-y-auto rounded border border-zinc-800 bg-zinc-950 p-2">
        <h3 className="mb-1 text-xs font-semibold text-zinc-300">{active.label} · {active.actor}</h3>
        {active.details.length === 0 && !active.raw && <p className="text-xs text-zinc-500">Nothing recorded at this hop yet.</p>}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
          {active.details.map((d, i) => (
            <div key={`${d.label}-${i}`} className="contents">
              <dt className="font-mono text-[11px] text-zinc-500">{d.label}</dt>
              <dd className={`whitespace-pre-wrap break-all font-mono text-[11px] ${d.tone ? toneText[d.tone] : "text-zinc-300"}`}>{d.value}</dd>
            </div>
          ))}
        </dl>
        {active.raw && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-zinc-400">{active.raw}</pre>}
      </div>
    </div>
  );
}
