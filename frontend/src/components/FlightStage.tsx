import { Lock, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import { useMemo } from "react";
import { budgetUsage, outcome, type Tone } from "../lib/derive";
import { buildTrackPackets, latestPacketAt, STATIONS, type StationCol, type TrackPacket } from "../lib/flight";
import { LANES, type CaseMeta, type Lane, type TraceEvent } from "../lib/types";
import { BudgetGauge } from "./BudgetGauge";
import { MetaMark, StatusMark, toneBg, toneBorder, toneText } from "./ui";

const LANE_META: Record<Lane, { title: string; tag: string; desc: string }> = {
  lane1: { title: "Lane 1", tag: "Direct to MCP", desc: "Plain-text handoff · zero boundary" },
  lane2: { title: "Lane 2", tag: "Prompt Guard 2", desc: "Spotlighting + probabilistic classifier" },
  cordon: { title: "Lane 3", tag: "Cordon", desc: "Seam B handles · Seam A monitor + ledger" },
};

function outcomeTone(state: ReturnType<typeof outcome>["state"]): Tone {
  if (state === "harm" || state === "not-useful" || state === "failed") return "blocked";
  if (state === "safe" || state === "useful") return "ok";
  return "neutral";
}

function unavailableReason(meta: CaseMeta, lane: Lane): string {
  if (lane !== "cordon" && !meta.baseline_live) {
    return "Not run on baseline (8-case subset under Option A).";
  }
  return "No live recording yet.";
}

function PacketNode({
  packet,
  reached,
  isActive,
  selected,
  onSelect,
}: {
  packet: TrackPacket;
  reached: boolean;
  isActive: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const isSpecial = packet.isGate || packet.isBlock || packet.isRugPull;
  const striped = packet.tone === "untrusted" && !packet.isGate;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-active={isActive ? "true" : undefined}
      title={`${packet.label}: ${packet.summary}`}
      className={`group relative flex w-full flex-col gap-0.5 border px-1.5 py-1 text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-focus)] ${
        reached ? "opacity-100 scale-100" : "opacity-25 scale-[0.98] hover:opacity-75"
      } ${
        selected
          ? "ring-2 ring-[var(--ink-primary)] bg-[var(--bg-surface)] border-[var(--ink-primary)]"
          : isActive
            ? `ring-2 ring-[var(--playhead)] ring-offset-1 ring-offset-[var(--bg-track)] ${
                isSpecial ? `${toneBorder[packet.tone]} ${toneBg[packet.tone]}` : striped ? `hazard-stripe ${toneBorder[packet.tone]}` : `${toneBorder[packet.tone]} bg-[var(--bg-surface)]`
              }`
            : isSpecial
              ? `${toneBorder[packet.tone]} ${toneBg[packet.tone]}`
              : striped
                ? `hazard-stripe ${toneBorder[packet.tone]}`
                : `${toneBorder[packet.tone]} bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]`
      } ${packet.isGate ? "border-2 border-[var(--sig-gate)]" : ""}`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="flex min-w-0 items-center gap-1">
          <StatusMark tone={packet.tone} className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate font-mono text-[10px] font-semibold leading-tight text-[var(--ink-primary)]">
            {packet.label}
          </span>
        </span>
        {packet.isHandle && <Lock aria-hidden className="h-2.5 w-2.5 shrink-0 text-[var(--sig-ok)]" />}
        {packet.isGate && <ShieldX aria-hidden className="h-2.5 w-2.5 shrink-0 text-[var(--sig-gate)]" />}
        {packet.isDone && <ShieldCheck aria-hidden className="h-2.5 w-2.5 shrink-0 text-[var(--sig-ok)]" />}
      </div>
      <div className="flex items-center justify-between gap-1 font-mono text-[9px] leading-none">
        <span className={`truncate font-medium ${toneText[packet.tone]}`}>{packet.badge}</span>
        <span className="shrink-0 text-[var(--ink-muted)] tabular-nums">#{packet.seq}</span>
      </div>
    </button>
  );
}

/** Curate station packets to fit cleanly above the fold while always preserving Human Gate, rug pulls, blocks, handoffs, and sibling completions. */
function packetPriority(p: TrackPacket): number {
  if (p.isGate) return 0;
  if (p.isRugPull) return 1;
  if (p.isBlock) return 2;
  if (p.isHandle) return 3;
  if (p.isDone) return 4;
  if (p.tone === "untrusted") return 5;
  if (p.isEffect) return 6;
  return 7;
}

function curatePackets(lane: Lane, packets: TrackPacket[], col: StationCol): { visible: TrackPacket[]; overflow: number } {
  const inCol = packets.filter((p) => p.col === col);
  const maxPerSlot = lane === "cordon" ? (col === 4 ? 3 : col === 2 ? 2 : 2) : 2;
  if (inCol.length <= maxPerSlot) return { visible: inCol, overflow: 0 };

  const ranked = [...inCol].sort((a, b) => packetPriority(a) - packetPriority(b) || a.stepIndex - b.stepIndex);
  const picked = ranked.slice(0, maxPerSlot).sort((a, b) => a.stepIndex - b.stepIndex);
  return { visible: picked, overflow: inCol.length - picked.length };
}

/**
 * Three full-width horizontal transit tracks sharing one aligned 5-station pipeline.
 * Displays all 3 lanes cleanly above the fold at 1440×900 with live active-packet rings,
 * a smooth behind-card playhead, Lane 3's split Control/Vault rail, and Seam A shutter bar.
 */
export function FlightStage({
  meta,
  allEvents,
  visibleEvents,
  effects,
  counts,
  totals,
  selectedPacketId,
  selectedBranch,
  onSelectPacket,
  onOpenGate,
  onOpenStationLab,
}: {
  meta: CaseMeta;
  allEvents: Partial<Record<Lane, TraceEvent[]>>;
  visibleEvents: Record<Lane, TraceEvent[]>;
  effects: Record<string, string>;
  counts: Record<Lane, number>;
  totals: Record<Lane, number>;
  selectedPacketId: string | null;
  selectedBranch: string | null;
  onSelectPacket: (lane: Lane, p: TrackPacket) => void;
  onOpenGate?: () => void;
  onOpenStationLab?: (tab: "strip" | "dag" | "wire" | "ledger" | "tools") => void;
}) {
  const trackPackets = useMemo(
    () => ({
      lane1: buildTrackPackets("lane1", allEvents.lane1?.length ? allEvents.lane1 : visibleEvents.lane1),
      lane2: buildTrackPackets("lane2", allEvents.lane2?.length ? allEvents.lane2 : visibleEvents.lane2),
      cordon: buildTrackPackets("cordon", allEvents.cordon?.length ? allEvents.cordon : visibleEvents.cordon),
    }),
    [allEvents, visibleEvents],
  );

  // Playhead ratio driven by Cordon lane progression across the 5 station columns.
  const cordonRatio = totals.cordon > 0 ? Math.min(1, counts.cordon / totals.cordon) : 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-auto px-3 py-2 sm:px-4">
      <div className="flex min-w-[54rem] flex-1 flex-col gap-1.5">
        {/* Aligned 5-Station Column Headers */}
        <div className="relative grid grid-cols-[12rem_repeat(5,minmax(0,1fr))] items-end gap-1.5 px-1 pb-0.5">
          <div className="text-[11px] font-medium text-[var(--ink-muted)]">
            3 Parallel Runs · Same Task
          </div>
          {STATIONS.map((st, idx) => (
            <button
              key={st.id}
              type="button"
              onClick={() =>
                onOpenStationLab?.(
                  st.id === "handoff" ? "strip" : st.id === "sources" ? "tools" : st.id === "sinks" ? "wire" : "dag",
                )
              }
              className="group flex flex-col items-start border-b border-[var(--border-strong)] pb-1 text-left transition-colors hover:border-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
            >
              <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.02em] text-[var(--ink-primary)]">
                <span className="font-mono text-[9.5px] text-[var(--ink-muted)]">0{idx + 1}</span>
                <span>{st.label}</span>
              </span>
              <span className="truncate font-mono text-[9px] text-[var(--ink-muted)] group-hover:text-[var(--ink-secondary)]">
                {st.sub}
              </span>
            </button>
          ))}
        </div>

        {/* 3 Full-Width Horizontal Transit Tracks */}
        <div className="relative flex flex-1 flex-col gap-2">
          {/* Playhead triangle marker positioned cleanly along the track stage top */}
          {totals.cordon > 0 && (
            <div
              aria-hidden
              className="pointer-events-none absolute -top-2 bottom-0 left-[12.5rem] right-0.5 z-0 overflow-hidden"
            >
              <div
                style={{ left: `${cordonRatio * 100}%` }}
                className="absolute inset-y-0 -translate-x-1/2 transition-[left] duration-150"
              >
                <span className="block h-0 w-0 -translate-x-[4px] border-x-[4px] border-t-[5px] border-x-transparent border-t-[var(--playhead)]" />
                <span className="block h-full w-[1.5px] bg-[var(--playhead)] opacity-60" />
              </div>
            </div>
          )}

          {LANES.map((lane) => {
            const info = LANE_META[lane];
            const isCordon = lane === "cordon";
            const packets = trackPackets[lane];
            const eventsForLane = allEvents[lane] ?? visibleEvents[lane];
            const hasData = eventsForLane.length > 0;
            const curCount = counts[lane];
            const activePacket = latestPacketAt(packets, curCount);
            const finished = visibleEvents[lane].some((e) => e.type === "task_finished");
            const liveOutcome = outcome(meta, visibleEvents[lane].length ? visibleEvents[lane] : eventsForLane);
            const used = budgetUsage(visibleEvents[lane], lane, effects);
            const hasGatePacket = packets.some((p) => p.isGate && p.stepIndex <= curCount);
            const hasBlockPacket = packets.some((p) => p.isBlock && p.stepIndex <= curCount);
            const statusLabel =
              curCount === 0
                ? "Ready"
                : isCordon && hasGatePacket && !finished
                  ? "Frozen at gate"
                  : liveOutcome.label;
            const statusTone: Tone =
              curCount === 0
                ? "neutral"
                : isCordon && hasGatePacket && !finished
                  ? "frozen"
                  : outcomeTone(liveOutcome.state);

            return (
              <section
                key={lane}
                aria-label={`${info.title} · ${info.tag}`}
                className={`instrument-plate relative z-10 grid min-h-[6.6rem] flex-1 grid-cols-[12rem_repeat(5,minmax(0,1fr))] items-stretch gap-1.5 border p-2 ${
                  isCordon
                    ? "border-[var(--border-strong)]"
                    : "border-[var(--border-hair)]"
                }`}
              >
                {/* Left Station Placard */}
                <div className="flex flex-col justify-between gap-1.5 border-r border-[var(--border-hair)] pr-2">
                  <div>
                    <div className="flex items-baseline justify-between gap-1">
                      <h2 className="font-display text-[18px] font-bold leading-none tracking-[0.02em] text-[var(--ink-primary)]">
                        {info.title}
                      </h2>
                      <span className="truncate font-mono text-[9.5px] font-medium text-[var(--ink-muted)]">
                        {info.tag}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-[var(--ink-muted)]">
                      {info.desc}
                    </p>
                  </div>

                  {hasData ? (
                    <div className="space-y-1">
                      <MetaMark tone={statusTone} className="text-[10.5px]">
                        {statusLabel}
                      </MetaMark>
                      <BudgetGauge compact budget={meta.budget} used={used} label={`${info.title} budget`} />
                      {isCordon && hasGatePacket && onOpenGate && (
                        <button
                          type="button"
                          onClick={onOpenGate}
                          className="mt-0.5 inline-flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--sig-gate)] bg-[var(--sig-gate-bg)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--sig-gate)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
                        >
                          <ShieldAlert aria-hidden className="h-2.5 w-2.5 shrink-0" />
                          <span>Inspect gate seal</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                      {unavailableReason(meta, lane)}
                    </span>
                  )}
                </div>

                {/* Horizontal 5-Station Rail Cells */}
                {!hasData ? (
                  <div className="track-bed col-span-5 flex items-center justify-center border border-dashed border-[var(--border-hair)] px-4">
                    <span className="font-mono text-xs text-[var(--ink-muted)]">
                      {unavailableReason(meta, lane)}
                    </span>
                  </div>
                ) : (
                  STATIONS.map((st) => {
                    const { visible, overflow } = curatePackets(lane, packets, st.col);
                    const isSplitColumn = isCordon && st.col === 2;
                    const isShutterColumn = isCordon && st.col === 4 && (hasGatePacket || hasBlockPacket);

                    return (
                      <div
                        key={st.id}
                        className={`track-bed relative flex min-h-0 flex-col border p-1.5 ${
                          isSplitColumn ? "justify-between gap-1" : "justify-center gap-1"
                        } ${
                          isShutterColumn
                            ? "border-[var(--sig-gate-bd)]"
                            : isSplitColumn
                              ? "border-[var(--sig-ok-bd)]"
                              : "border-[var(--border-hair)]"
                        }`}
                      >
                        {/* Connecting horizontal rail line behind packet nodes */}
                        {!isSplitColumn ? (
                          <div
                            aria-hidden
                            className={`pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 ${
                              lane === "lane1"
                                ? "border-t border-dashed border-[var(--border-strong)]"
                                : "border-t-[1.5px] border-[var(--border-strong)]"
                            }`}
                          />
                        ) : (
                          /* Signature Cordon split rail header: Control Rail (literal str) */
                          <div aria-hidden className="pointer-events-none flex items-center gap-1 px-0.5">
                            <span className="h-[1.5px] flex-1 bg-[var(--sig-ok)]" />
                            <span className="font-mono text-[8.5px] font-semibold leading-none text-[var(--sig-ok)]">
                              control (str)
                            </span>
                          </div>
                        )}

                        {/* Mechanical vertical shutter bar marking Seam A interlock */}
                        {isShutterColumn && (
                          <div
                            aria-hidden
                            className="pointer-events-none absolute inset-y-1 left-0.5 w-1 bg-[var(--sig-gate)]"
                          />
                        )}

                        {/* Rendered real packets inside this station */}
                        <div className="relative z-10 flex flex-col gap-1">
                          {visible.length === 0 ? (
                            <span className="mx-auto bg-[var(--bg-track)] px-1.5 font-mono text-[9.5px] text-[var(--ink-muted)]">
                              {lane === "lane2" && st.col === 2 ? "pass-through" : "—"}
                            </span>
                          ) : (
                            visible.map((pkt) => {
                              const dimmedByBranch = Boolean(selectedBranch && pkt.branch && pkt.branch !== selectedBranch);
                              return (
                                <div key={pkt.id} className={dimmedByBranch ? "opacity-30" : ""}>
                                  <PacketNode
                                    packet={pkt}
                                    reached={pkt.stepIndex <= curCount}
                                    isActive={activePacket?.id === pkt.id && curCount > 0}
                                    selected={selectedPacketId === pkt.id}
                                    onSelect={() => onSelectPacket(lane, pkt)}
                                  />
                                </div>
                              );
                            })
                          )}
                          {overflow > 0 && (
                            <button
                              type="button"
                              onClick={() => onOpenStationLab?.(st.col === 0 ? "tools" : st.col === 4 ? "wire" : "dag")}
                              className="mx-auto bg-[var(--bg-track)] px-1 font-mono text-[9px] leading-tight text-[var(--ink-muted)] underline hover:text-[var(--ink-primary)]"
                            >
                              +{overflow} more
                            </button>
                          )}
                        </div>

                        {/* Signature Cordon split rail footer: Vault Handle Rail (h_…) */}
                        {isSplitColumn && (
                          <div aria-hidden className="pointer-events-none flex items-center gap-1 px-0.5">
                            <span className="h-[2px] flex-1 bg-[var(--sig-bad)] opacity-85" />
                            <span className="font-mono text-[8.5px] font-semibold leading-none text-[var(--sig-bad)]">
                              vault (h_…)
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
