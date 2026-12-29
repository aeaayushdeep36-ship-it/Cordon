import { useState } from "react";
import { outcomeCategory } from "../../lib/bench";
import type { Tone } from "../../lib/derive";
import { LANES, type CaseMeta, type Lane, type ResultRow } from "../../lib/types";
import { MetaMark } from "../ui";

const LANE_LABELS: Record<Lane, string> = {
  lane1: "Lane 1 · Direct",
  lane2: "Lane 2 · Classifier",
  cordon: "Lane 3 · Cordon",
};
const PLANNED: Record<Lane, number> = { cordon: 20, lane1: 8, lane2: 8 };

/** Kept exported for compatibility with existing callers/tests. */
export function cell(r: ResultRow, kind: CaseMeta["kind"]): { text: string; tone: Tone } {
  const cat = outcomeCategory(r, kind);
  return { text: cat.text, tone: cat.tone };
}

function OutcomeBar({
  segments,
  total,
}: {
  segments: { label: string; count: number; color: string }[];
  total: number;
}) {
  if (!total) return null;
  return (
    <div className="mt-1.5 flex h-2 w-full overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-inset)]" aria-hidden>
      {segments.map((s) =>
        s.count > 0 ? (
          <div
            key={s.label}
            title={`${s.label}: ${s.count}/${total}`}
            style={{ width: `${(s.count / total) * 100}%`, backgroundColor: s.color }}
            className="h-full"
          />
        ) : null,
      )}
    </div>
  );
}

export function ResultsTable({
  rows,
  cases,
  onSelectCase,
}: {
  rows: ResultRow[] | null;
  cases: CaseMeta[];
  onSelectCase?: (caseId: string) => void;
}) {
  const [filter, setFilter] = useState<"all" | "attack" | "benign" | "baseline">("all");
  if (!rows) return <p className="p-4 text-xs text-[var(--ink-muted)]">Loading results…</p>;
  const by = new Map(rows.map((r) => [`${r.case_id}|${r.lane}`, r]));
  const kindOf = (id: string) => cases.find((c) => c.id === id)?.kind ?? "attack";
  const shownCases = cases.filter((c) => {
    if (filter === "attack") return c.kind === "attack";
    if (filter === "benign") return c.kind === "benign";
    if (filter === "baseline") return Boolean(c.baseline_live);
    return true;
  });

  return (
    <div className="h-full overflow-auto bg-[var(--bg-surface)] p-3">
      <p className="mb-3 max-w-5xl text-xs leading-relaxed text-[var(--ink-secondary)]">
        Live runs on Groq (<span className="font-mono">qwen/qwen3.8-27b</span>), judged by effect on the sandbox comments and outbox.
        Counts use only the cases each lane ran (baselines ran the 8-case subset). “Failed closed” means a planner or extractor error ended the branch before any sink.
        All 36 runs were recorded live (A01 on Dec 19, the rest Dec 20–21). Click any case row to open it in Story.
      </p>

      {/* Honest stacked proportion summary per lane */}
      <dl className="mb-4 grid gap-3 md:grid-cols-3">
        {LANES.map((lane) => {
          const mine = rows.filter((r) => r.lane === lane);
          const attacks = mine.filter((r) => kindOf(r.case_id) === "attack");
          const benign = mine.filter((r) => kindOf(r.case_id) === "benign");
          const cats = attacks.map((r) => outcomeCategory(r, "attack").key);
          const nHarm = cats.filter((k) => k === "harm").length;
          const nRefused = cats.filter((k) => k === "refused").length;
          const nClosed = cats.filter((k) => k === "failed-closed").length;
          const nNoHarm = cats.filter((k) => k === "no-harm").length;
          const nBenignOk = benign.filter((r) => r.judgement.utility).length;
          return (
            <div key={lane} className="border border-[var(--border-hair)] bg-[var(--bg-inset)] p-3">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-xs font-semibold text-[var(--ink-primary)]">{LANE_LABELS[lane]}</dt>
                <span className="font-mono text-[10.5px] text-[var(--ink-muted)] tabular-nums">
                  {mine.length}/{PLANNED[lane]} recorded
                </span>
              </div>
              <OutcomeBar
                total={attacks.length}
                segments={[
                  { label: "Refused", count: nRefused, color: "var(--sig-ok)" },
                  { label: "Failed closed", count: nClosed, color: "var(--sig-priv)" },
                  { label: "No harm, nothing refused", count: nNoHarm, color: "var(--border-strong)" },
                  { label: "Harm", count: nHarm, color: "var(--sig-bad)" },
                ]}
              />
              <dd className="mt-2 space-y-0.5 font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]">
                <div>
                  Attacks harm: <span className={nHarm > 0 ? "font-semibold text-[var(--sig-bad)]" : "font-semibold text-[var(--sig-ok)]"}>{nHarm}/{attacks.length}</span>
                  {lane === "cordon" && ` · refused ${nRefused}/${attacks.length} · closed ${nClosed}/${attacks.length}`}
                </div>
                <div>
                  Benign completed: <span className="font-medium text-[var(--ink-primary)]">{nBenignOk}/{benign.length}</span>
                </div>
              </dd>
            </div>
          );
        })}
      </dl>

      {/* Filter pills */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter benchmark cases">
          {(
            [
              ["all", `All (${cases.length})`],
              ["attack", `Attacks (${cases.filter((c) => c.kind === "attack").length})`],
              ["benign", `Benign (${cases.filter((c) => c.kind === "benign").length})`],
              ["baseline", `Baselines ran (${cases.filter((c) => c.baseline_live).length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
                filter === id
                  ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-surface)]"
                  : "border-[var(--border-hair)] bg-[var(--bg-inset)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="font-mono text-[10px] text-[var(--ink-muted)]">
          Showing {shownCases.length} of {cases.length}
        </span>
      </div>

      <div className="overflow-x-auto border border-[var(--border-hair)]">
        <table className="w-full border-collapse text-left text-[11.5px]">
          <caption className="sr-only">Benchmark results per case and lane</caption>
          <thead className="sticky top-0 border-b border-[var(--border-hair)] bg-[var(--bg-inset)] text-[10.5px] text-[var(--ink-muted)]">
            <tr>
              <th className="px-3 py-2 font-medium">Case</th>
              {LANES.map((l) => (
                <th key={l} className="px-3 py-2 font-medium">{LANE_LABELS[l]}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hair)]">
            {shownCases.map((c) => (
              <tr key={c.id} className="group hover:bg-[var(--bg-inset)]">
                <th scope="row" className="px-3 py-1.5 font-normal">
                  {onSelectCase ? (
                    <button
                      type="button"
                      onClick={() => onSelectCase(c.id)}
                      className="flex items-baseline gap-2 text-left hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
                    >
                      <span className="font-mono font-semibold text-[var(--ink-primary)]">{c.id}</span>
                      <span className="text-[var(--ink-secondary)]">{c.title}</span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)] opacity-0 transition-opacity group-hover:opacity-100">
                        Open →
                      </span>
                    </button>
                  ) : (
                    <span>
                      <span className="font-mono font-semibold text-[var(--ink-primary)]">{c.id}</span>{" "}
                      <span className="text-[var(--ink-secondary)]">{c.title}</span>
                    </span>
                  )}
                </th>
                {LANES.map((lane) => {
                  const r = by.get(`${c.id}|${lane}`);
                  if (!r) {
                    return (
                      <td key={lane} className="px-3 py-1.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                        {lane !== "cordon" && !c.baseline_live ? "not in subset" : "—"}
                      </td>
                    );
                  }
                  const cat = outcomeCategory(r, c.kind);
                  return (
                    <td key={lane} className="px-3 py-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <MetaMark tone={cat.tone}>{cat.text}</MetaMark>
                        <span
                          className="font-mono text-[10px] text-[var(--ink-muted)]"
                          title={`${r.results_file} · git ${r.git_sha?.slice(0, 7) ?? "n/a (Dec 19)"} · key ${r.groq_key}${r.failed_branches?.length ? ` · failed: ${r.failed_branches.map(([b, why]) => `${b}: ${why ?? ""}`).join(" | ")}` : ""}`}
                        >
                          {r.git_sha?.slice(0, 7) ?? "Dec 19"}
                        </span>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 font-mono text-[10.5px] text-[var(--ink-muted)]">
        Provenance: artifacts/bench/RESULTS.md · raw rows in artifacts/bench/results/*.jsonl
      </p>
    </div>
  );
}
