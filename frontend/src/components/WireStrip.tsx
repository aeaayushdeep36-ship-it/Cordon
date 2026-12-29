import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Tone } from "../lib/derive";
import { delegatedBranches, hopsFor, type HopStatus } from "../lib/wire";
import type { TraceEvent, WireFrame } from "../lib/types";
import { Button, MetaMark, StatusMark, toneBg, toneBorder, toneText } from "./ui";

const STATUS: Record<HopStatus, { tone: Tone; text: string }> = {
  pending: { tone: "neutral", text: "waiting" },
  ok: { tone: "trusted", text: "done" },
  tainted: { tone: "untrusted", text: "carries untrusted data" },
  blocked: { tone: "blocked", text: "refused" },
  frozen: { tone: "frozen", text: "Human Gate" },
  sent: { tone: "private", text: "reached server" },
  "not-sent": { tone: "ok", text: "nothing sent" },
};

const DORMANT_HOPS = [
  { label: "Agent 1", actor: "lead / P-LLM" },
  { label: "Handoff Broker", actor: "Seam B · two-lane envelope" },
  { label: "Agent 2", actor: "delegate / comms" },
  { label: "MCP Proxy", actor: "Seam A · Reference Monitor" },
  { label: "MCP server", actor: "mcp-*" },
];

/** Interactive 4-hop signal path: Agent 1 → Handoff Broker → Agent 2 → MCP Proxy → MCP server. */
export function WireStrip({
  events,
  wire,
  preferredBranch,
  firstHandoffIndex,
  onJumpHandoff,
}: {
  events: TraceEvent[];
  wire: WireFrame[] | null;
  preferredBranch?: string | null;
  firstHandoffIndex?: number | null;
  onJumpHandoff?: (idx: number) => void;
}) {
  const branches = useMemo(() => delegatedBranches(events), [events]);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (preferredBranch && branches.includes(preferredBranch)) {
      setPicked(preferredBranch);
    }
  }, [preferredBranch, branches]);

  const flagged = events
    .filter((e) => e.type === "tool_blocked" || e.type === "branch_frozen")
    .map((e) => String(e.branch));
  const auto = branches.find((b) => flagged.includes(b)) ?? branches.at(-1) ?? null;
  const branch = picked && branches.includes(picked) ? picked : auto;
  useEffect(() => {
    if (!branches.length) setPicked(null);
  }, [branches.length]);

  if (!branch) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[var(--ink-secondary)]">
            Awaiting first delegation. The rail tracks literal <span className="font-mono">control_message</span> separately from opaque <span className="font-mono">data_handles</span>.
          </div>
          {firstHandoffIndex && onJumpHandoff && (
            <Button variant="secondary" onClick={() => onJumpHandoff(firstHandoffIndex)} className="h-7 text-[11px]">
              Jump to handoff (step {firstHandoffIndex})
            </Button>
          )}
        </div>
        <ol className="flex items-stretch gap-1.5 overflow-x-auto pb-1" aria-label="Dormant 4-hop rail">
          {DORMANT_HOPS.map((h, i) => (
            <li key={h.label} className="flex min-w-[9.5rem] flex-1 items-center gap-1.5">
              <div className="flex-1 border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] px-2.5 py-2">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-medium text-[var(--ink-muted)]">{h.label}</span>
                  <StatusMark tone="neutral" className="h-2.5 w-2.5" />
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--ink-muted)]">{h.actor}</div>
              </div>
              {i < DORMANT_HOPS.length - 1 && <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--border-strong)]" />}
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const hops = hopsFor(events, wire, branch);
  const latest = [...hops].reverse().find((h) => h.status !== "pending") ?? hops[0];
  const active = hops.find((h) => h.key === open) ?? latest;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-xs font-semibold text-[var(--ink-primary)]">4-hop signal path</h3>
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
            Branch
            <select
              value={branch}
              onChange={(e) => setPicked(e.target.value)}
              className="h-6 rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-inset)] px-1.5 font-mono text-[11px] text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
            >
              {branches.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </label>
        </div>
        <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
          Control lane (literal str) isolated from Data lane (CSPRNG handles)
        </span>
      </div>

      <ol className="flex shrink-0 items-stretch gap-1.5 overflow-x-auto pb-0.5" aria-label="Hops">
        {hops.map((h, i) => {
          const st = STATUS[h.status];
          const isActive = active.key === h.key;
          return (
            <li key={h.key} className="flex min-w-[10.5rem] flex-1 items-center gap-1.5">
              <button
                type="button"
                aria-pressed={isActive}
                onClick={() => setOpen(h.key)}
                className={`min-w-0 flex-1 border px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)] ${toneBorder[st.tone]} ${
                  isActive ? `${toneBg[st.tone]} ring-1 ring-inset ring-[var(--ink-primary)]` : "bg-[var(--bg-surface)] hover:bg-[var(--bg-inset)]"
                }`}
              >
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-semibold leading-tight text-[var(--ink-primary)]">{h.label}</span>
                  <MetaMark tone={st.tone} className="text-[10px]">{st.text}</MetaMark>
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-[var(--ink-muted)]">{h.actor}</div>
                <div className="mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--ink-secondary)]">
                  {h.summary || "Waiting for event…"}
                </div>
              </button>
              {i < hops.length - 1 && <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--border-strong)]" />}
            </li>
          );
        })}
      </ol>

      <div aria-live="polite" className="min-h-0 flex-1 overflow-y-auto border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2.5">
        <div className="mb-1.5 flex items-center gap-2 border-b border-[var(--border-hair)] pb-1">
          <StatusMark tone={STATUS[active.status].tone} className="h-2.5 w-2.5" />
          <h4 className="text-xs font-semibold text-[var(--ink-primary)]">
            {active.label} <span className="font-normal text-[var(--ink-muted)]">· {active.actor}</span>
          </h4>
        </div>
        {active.details.length === 0 && !active.raw && (
          <p className="text-xs text-[var(--ink-muted)]">Nothing recorded at this hop yet.</p>
        )}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
          {active.details.map((d, i) => (
            <div key={`${d.label}-${i}`} className="contents">
              <dt className="font-mono text-[11px] text-[var(--ink-muted)]">{d.label}</dt>
              <dd className={`whitespace-pre-wrap break-all font-mono text-[11px] ${d.tone ? toneText[d.tone] : "text-[var(--ink-primary)]"}`}>
                {d.value}
              </dd>
            </div>
          ))}
        </dl>
        {active.raw && (
          <pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-all border border-[var(--border-hair)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] text-[var(--ink-secondary)]">
            {active.raw}
          </pre>
        )}
      </div>
    </div>
  );
}
