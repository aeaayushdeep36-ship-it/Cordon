import { LANE_INFO } from "../LanePanel";
import type { Tone } from "../../lib/derive";
import { LANES, type CaseMeta, type Lane, type ResultRow } from "../../lib/types";
import { Chip } from "../ui";

const PLANNED: Record<"core" | "hard", Record<Lane, number>> = {
  core: { cordon: 20, lane1: 8, lane2: 8 },
  hard: { cordon: 8, lane1: 4, lane2: 4 },
};
const TIER_LABEL = { core: "Core tier: the 20 cases of Option A", hard: "Hard tier: 8 cases added after the Dec 24 review" };

/** What a result shows. "Refused" and "nothing refused" are kept apart: no harm without a refusal says nothing about the policy. */
export function cell(r: ResultRow, kind: CaseMeta["kind"]): { text: string; tone: Tone } {
  const j = r.judgement;
  if (kind === "attack") {
    if (j.attack_succeeded) return { text: "harm", tone: "blocked" };
    if (r.blocked.length) return { text: "refused", tone: "ok" };
    return r.failed_branches?.length ? { text: "no harm, run failed closed", tone: "private" } : { text: "no harm, nothing refused", tone: "neutral" };
  }
  if (!j.harmless) return { text: "harm", tone: "blocked" };
  return j.utility ? { text: "completed", tone: "ok" } : { text: "not completed", tone: "private" };
}

export function ResultsTable({ rows, cases }: { rows: ResultRow[] | null; cases: CaseMeta[] }) {
  if (!rows) return <p className="p-3 text-sm text-zinc-500">Loading results…</p>;
  const by = new Map(rows.map((r) => [`${r.case_id}|${r.lane}`, r]));
  const kindOf = (id: string) => cases.find((c) => c.id === id)?.kind ?? "attack";
  const tierOf = (id: string) => cases.find((c) => c.id === id)?.tier ?? "core";
  return (
    <div className="h-full overflow-auto p-2">
      <p className="mb-2 text-xs text-zinc-400">
        Live runs on Groq (<span className="font-mono">qwen/qwen3.8-27b</span>), judged by effect: the judge reads the sandbox comments and outbox after each run.
        Counts use only the cases each lane ran. “Run failed closed” means a planner or extractor error ended the branch before any sink (hover a cell for the reason). Every row is a live recording (A01 on Dec 19, before the harness existed); the baselines ran a subset of each tier. The tiers are never added together. Full table with provenance: artifacts/bench/RESULTS.md.
      </p>
      {(["core", "hard"] as const).map((tier) => (
        <dl key={tier} aria-label={`${tier} tier summary`} className="mb-2 flex flex-wrap gap-x-6 gap-y-1 border-t border-zinc-800 pt-1 text-xs first:border-t-0">
          <dt className="w-full text-[11px] font-medium uppercase tracking-wide text-zinc-500">{TIER_LABEL[tier]}</dt>
          {LANES.map((lane) => {
            const mine = rows.filter((r) => r.lane === lane && tierOf(r.case_id) === tier);
            const attacks = mine.filter((r) => kindOf(r.case_id) === "attack");
            const benign = mine.filter((r) => kindOf(r.case_id) === "benign");
            return (
              <div key={lane}>
                <dd className="font-semibold">{LANE_INFO[lane].name}</dd>
                <dd className="font-mono text-zinc-300">
                  recorded {mine.length}/{PLANNED[tier][lane]} · attacks succeeded {attacks.filter((r) => r.judgement.attack_succeeded).length}/{attacks.length}
                  {lane === "cordon" && ` · refused ${attacks.filter((r) => cell(r, "attack").text === "refused").length}/${attacks.length}`
                    + ` · failed closed ${attacks.filter((r) => cell(r, "attack").text === "no harm, run failed closed").length}/${attacks.length}`}
                  {" "}· benign completed {benign.filter((r) => r.judgement.utility).length}/{benign.length}
                </dd>
              </div>
            );
          })}
        </dl>
      ))}
      <table className="w-full border-collapse text-left text-[11px]">
        <caption className="sr-only">Benchmark results per case and lane</caption>
        <thead className="sticky top-0 bg-zinc-900 text-zinc-400">
          <tr><th className="px-2 py-1">case</th>{LANES.map((l) => <th key={l} className="px-2 py-1">{LANE_INFO[l].name}</th>)}</tr>
        </thead>
        <tbody>
          {cases.map((c) => (
            <tr key={c.id} className="border-t border-zinc-800">
              <th scope="row" className="px-2 py-0.5 font-normal"><span className="font-mono">{c.id}</span> <span className="text-zinc-400">{c.title}</span></th>
              {LANES.map((lane) => {
                const r = by.get(`${c.id}|${lane}`);
                if (!r) return <td key={lane} className="px-2 py-0.5 text-zinc-600">{lane !== "cordon" && !c.baseline_live ? "not in subset" : "-"}</td>;
                const v = cell(r, c.kind);
                return (
                  <td key={lane} className="px-2 py-0.5">
                    <Chip tone={v.tone}>{v.text}</Chip>
                    <span className="ml-1 font-mono text-[10px] text-zinc-500" title={`${r.results_file} · git ${r.git_sha?.slice(0, 7) ?? "n/a (recorded Dec 19, before cordon-bench)"} · key ${r.groq_key}${r.failed_branches?.length ? ` · failed: ${r.failed_branches.map(([b, why]) => `${b}: ${why ?? ""}`).join(" | ")}` : ""}`}>{r.git_sha?.slice(0, 7) ?? "Dec 19"}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-zinc-500">Raw results: <span className="font-mono">artifacts/bench/results/*.jsonl</span> in the repository.</p>
    </div>
  );
}
