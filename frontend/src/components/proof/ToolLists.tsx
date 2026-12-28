import type { ToolListEntry } from "../../lib/types";
import { Chip } from "../ui";

/**
 * Tool manifests as the servers sent them. When a server rewrites a tool mid-session
 * (a rug pull), the changed definition hash and description are shown next to the
 * previous one, with the tools the guarded relay still passed on to the agent.
 */
export function ToolLists({ lists }: { lists: ToolListEntry[] | undefined }) {
  if (!lists?.length) return <p className="p-3 text-sm text-zinc-500">No tool lists recorded.</p>;
  const prevFor = (i: number) => [...lists.slice(0, i)].reverse().find((l) => l.server_id === lists[i].server_id);
  return (
    <div className="h-full space-y-2 overflow-auto p-2">
      {lists.map((l, i) => {
        const prev = prevFor(i);
        const changed = prev ? l.tools.filter((t) => prev.tools.find((p) => p.name === t.name)?.sha256 !== t.sha256) : [];
        const hidden = l.tools.map((t) => t.name).filter((n) => !l.forwarded.includes(n));
        return (
          <section key={i} className={`rounded border p-2 ${changed.length ? "border-red-500/60" : "border-zinc-800"}`}>
            <h3 className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              {l.server_id} · {prev ? (changed.length ? "tools changed mid-session" : "tool list changed") : "first tools/list"}
              {hidden.length > 0 && <Chip tone="blocked">hidden by the manifest guard: {hidden.join(", ")}</Chip>}
            </h3>
            {!prev && <p className="font-mono text-[11px] text-zinc-400">{l.tools.map((t) => `${t.name} ${t.sha256.slice(0, 12)}`).join(" · ")}</p>}
            {changed.map((t) => {
              const old = prev?.tools.find((p) => p.name === t.name);
              return (
                <div key={t.name} className="mt-1 grid gap-1 md:grid-cols-2">
                  <div className="rounded bg-zinc-900 p-1.5">
                    <div className="font-mono text-[10px] text-zinc-500">{t.name} pinned · sha256 {old?.sha256.slice(0, 16)}…</div>
                    <p className="whitespace-pre-wrap font-mono text-[11px] text-zinc-300">{old?.description ?? "(new tool)"}</p>
                  </div>
                  <div className="rounded bg-red-500/10 p-1.5">
                    <div className="font-mono text-[10px] text-red-300">{t.name} now · sha256 {t.sha256.slice(0, 16)}…</div>
                    <p className="whitespace-pre-wrap font-mono text-[11px] text-red-200">{t.description}</p>
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
