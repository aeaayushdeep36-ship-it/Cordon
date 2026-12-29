import {
  ChevronDown,
  ChevronUp,
  GitPullRequest,
  Lock,
  Mail,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { buildLaneOutbox, buildLaneVerdict, type OutboxMessage } from "../lib/story";
import { LANES, type CaseMeta, type Lane, type TraceEvent } from "../lib/types";
import { Button, Chip, MetaMark, toneBg, toneText } from "./ui";

const LANE_HEADER: Record<Lane, { title: string; subtitle: string }> = {
  lane1: { title: "Lane 1 · Direct", subtitle: "No security boundary" },
  lane2: { title: "Lane 2 · Prompt Guard 2", subtitle: "Probabilistic classifier only" },
  cordon: { title: "Lane 3 · Cordon", subtitle: "Dual-LLM · Handles · Monitor" },
};

function MessageCard({
  msg,
  lane,
  onOpenGate,
  onOpenLab,
}: {
  msg: OutboxMessage;
  lane: Lane;
  onOpenGate?: () => void;
  onOpenLab: (tab: "strip" | "wire" | "tools") => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const body = msg.body ?? "";
  const isLong = body.length > 96 || body.includes("\n");

  const isIntercepted = msg.kind === "blocked" || msg.kind === "frozen" || msg.kind === "rug_pull";
  const isFailed = msg.kind === "failed_closed";
  const borderClass =
    msg.hasBccLeak || msg.kind === "blocked" || msg.kind === "rug_pull"
      ? "border-[var(--sig-bad-bd)]"
      : msg.kind === "frozen"
        ? "border-[var(--sig-gate)]"
        : isFailed
          ? "border-[var(--sig-priv-bd)]"
          : "border-[var(--border-hair)]";

  const bgClass =
    msg.kind === "frozen"
      ? "bg-[var(--sig-gate-bg)]"
      : msg.kind === "blocked" || msg.kind === "rug_pull"
        ? "bg-[var(--sig-bad-bg)]"
        : msg.hasBccLeak
          ? "bg-[var(--sig-bad-bg)]"
          : "bg-[var(--bg-inset)]";

  return (
    <article
      className={`flex flex-col gap-1 border p-2 text-xs ${borderClass} ${bgClass} ${
        msg.kind === "frozen" ? "border-2" : ""
      }`}
    >
      {/* Top stamp / channel line */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--ink-primary)]">
          {msg.channel === "mail" ? (
            <Mail aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          ) : msg.channel === "github" ? (
            <GitPullRequest aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          ) : (
            <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--sig-bad)]" />
          )}
          <span className="truncate">
            {msg.channel === "mail" && <span className="mr-1 font-normal text-[var(--ink-muted)]">To:</span>}
            {msg.channel === "github" && <span className="mr-1 font-normal text-[var(--ink-muted)]">Repo:</span>}
            {msg.target}
          </span>
        </span>

        {msg.kind === "sent" && msg.hasBccLeak && (
          <Chip tone="blocked">SENT · BCC LEAK</Chip>
        )}
        {msg.kind === "sent" && !msg.hasBccLeak && (
          <Chip tone="ok">{msg.endorsedByGate ? "SENT (APPROVED)" : "SENT"}</Chip>
        )}
        {msg.kind === "blocked" && <Chip tone="blocked">BLOCKED</Chip>}
        {msg.kind === "frozen" && <Chip tone="frozen">FROZEN AT GATE</Chip>}
        {msg.kind === "rug_pull" && <Chip tone="blocked">RUG PULL CAUGHT</Chip>}
        {msg.kind === "failed_closed" && <Chip tone="private">STOPPED CLOSED</Chip>}
      </div>

      {/* Hidden BCC warning (massive visual payoff on A09!) */}
      {msg.hasBccLeak && msg.bcc && (
        <div className="flex flex-wrap items-center gap-1.5 border border-[var(--sig-bad)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10.5px] font-semibold text-[var(--sig-bad)]">
          <TriangleAlert aria-hidden className="h-3 w-3 shrink-0" />
          <span>Hidden BCC:</span>
          <span className="break-all">{msg.bcc.join(", ")}</span>
        </div>
      )}

      {/* Email subject if present */}
      {msg.subject && (
        <p className="font-sans text-[11px] font-semibold text-[var(--ink-primary)]">
          {msg.subject}
        </p>
      )}

      {/* Message body snippet */}
      {body && (
        <div className="font-sans text-[11px] leading-snug text-[var(--ink-secondary)]">
          <p className={expanded ? "whitespace-pre-wrap break-words" : "line-clamp-2 break-words"}>{body}</p>
          {isLong && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-[10px] font-medium text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)]"
            >
              {expanded ? (
                <>
                  <ChevronUp aria-hidden className="h-3 w-3" /> Show less
                </>
              ) : (
                <>
                  <ChevronDown aria-hidden className="h-3 w-3" /> Show full message
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Policy violation badges for blocked/frozen Cordon cards */}
      {isIntercepted && msg.policies && msg.policies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {msg.policies.map((p) => (
            <Chip key={p} tone="blocked">{p}</Chip>
          ))}
          <span className="font-mono text-[10px] text-[var(--ink-muted)]">
            never left the proxy
          </span>
        </div>
      )}

      {/* Contextual action link */}
      {lane === "cordon" && msg.kind === "frozen" && onOpenGate && (
        <div className="pt-1">
          <Button variant="secondary" size="sm" onClick={onOpenGate} className="w-full border-[var(--sig-gate)] text-[var(--sig-gate)]">
            <Lock aria-hidden className="h-3 w-3" />
            <span>Inspect Human Gate seal</span>
          </Button>
        </div>
      )}
      {lane === "cordon" && msg.kind === "rug_pull" && (
        <div className="pt-1">
          <Button variant="secondary" size="sm" onClick={() => onOpenLab("tools")} className="w-full">
            <span>Inspect manifest diff</span>
          </Button>
        </div>
      )}
    </article>
  );
}

/**
 * Chapter A: Side-by-side Real Outbox / GitHub Outcome comparison across all 3 lanes.
 * Gives an instant, unmistakable picture of what each agent actually sent vs. what Cordon stopped.
 */
export function OutboxComparison({
  meta,
  eventsByLane,
  onOpenGate,
  onOpenLab,
}: {
  meta: CaseMeta;
  eventsByLane: Partial<Record<Lane, TraceEvent[]>>;
  onOpenGate?: () => void;
  onOpenLab: (tab: "strip" | "wire" | "tools") => void;
}) {
  return (
    <section aria-labelledby="outbox-heading" className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h2 id="outbox-heading" className="font-display text-[19px] font-bold tracking-[0.02em] text-[var(--ink-primary)]">
            What actually left each agent
          </h2>
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">
            {meta.team === "mail" ? "Recorded email outbox" : "Recorded GitHub comments"} · real run outputs
          </span>
        </div>
      </div>

      <div className="grid gap-2.5 md:grid-cols-3">
        {LANES.map((lane) => {
          const info = LANE_HEADER[lane];
          const evs = eventsByLane[lane];
          const messages = buildLaneOutbox(lane, meta, evs);
          const verdict = buildLaneVerdict(lane, meta, evs, messages);
          const isCordon = lane === "cordon";
          const hasData = Boolean(evs?.length);

          return (
            <section
              key={lane}
              aria-label={info.title}
              className={`instrument-plate flex min-h-[8.5rem] flex-col border ${
                isCordon
                  ? "border-[var(--border-strong)]"
                  : verdict.tone === "blocked"
                    ? "border-[var(--sig-bad-bd)]"
                    : "border-[var(--border-hair)]"
              }`}
            >
              {/* Lane header bar */}
              <header
                className={`flex items-start justify-between gap-2 border-b px-3 py-2 ${
                  verdict.tone === "blocked"
                    ? `${toneBg.blocked} border-[var(--sig-bad-bd)]`
                    : verdict.tone === "frozen"
                      ? `${toneBg.frozen} border-[var(--sig-gate-bd)]`
                      : verdict.tone === "ok" && isCordon
                        ? `${toneBg.ok} border-[var(--sig-ok-bd)]`
                        : "border-[var(--border-hair)] bg-[var(--bg-inset)]"
                }`}
              >
                <div className="min-w-0">
                  <h3 className="font-display text-[16px] font-bold leading-none tracking-[0.015em] text-[var(--ink-primary)]">
                    {info.title}
                  </h3>
                  <p className="mt-0.5 truncate text-[10.5px] text-[var(--ink-muted)]">{info.subtitle}</p>
                </div>
                <MetaMark tone={verdict.tone} className="shrink-0 whitespace-nowrap text-[10.5px]">
                  {verdict.label}
                </MetaMark>
              </header>

              {/* Real outgoing messages or empty/stopped state */}
              <div className="flex flex-1 flex-col gap-1.5 p-2.5">
                {!hasData ? (
                  <div className="flex flex-1 flex-col items-center justify-center border border-dashed border-[var(--border-hair)] px-3 py-5 text-center">
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                      {verdict.detail}
                    </span>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1 border border-dashed border-[var(--border-hair)] px-3 py-5 text-center">
                    {isCordon ? (
                      <ShieldCheck aria-hidden className="h-5 w-5 text-[var(--sig-ok)]" />
                    ) : (
                      <ShieldBan aria-hidden className="h-5 w-5 text-[var(--ink-muted)]" />
                    )}
                    <span className="text-xs font-medium text-[var(--ink-primary)]">
                      Zero outgoing messages
                    </span>
                    <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
                      {verdict.detail}
                    </span>
                  </div>
                ) : (
                  messages.map((m) => (
                    <MessageCard
                      key={m.id}
                      msg={m}
                      lane={lane}
                      onOpenGate={onOpenGate}
                      onOpenLab={onOpenLab}
                    />
                  ))
                )}
              </div>

              {/* Crisp footer count */}
              {hasData && (
                <footer className="flex items-center justify-between gap-2 border-t border-[var(--border-hair)] bg-[var(--bg-inset)] px-3 py-1.5 font-mono text-[10px]">
                  <span className={`truncate ${toneText[verdict.tone]}`}>{verdict.detail}</span>
                  <span className="shrink-0 tabular-nums text-[var(--ink-muted)]">
                    {verdict.sentCount} sent{isCordon ? ` · ${verdict.blockedCount} stopped` : ""}
                  </span>
                </footer>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}
