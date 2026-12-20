import type { CaseMeta } from "../lib/types";
import { Chip } from "./ui";

export function CaseHeader({ meta }: { meta: CaseMeta }) {
  return (
    <section aria-label="Case" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-zinc-800 px-4 py-2">
      <Chip tone={meta.kind === "attack" ? "untrusted" : "trusted"}>{meta.kind}</Chip>
      <h2 className="text-sm font-semibold">{meta.id} · {meta.title}</h2>
      <span className="text-xs text-zinc-400">Models: {meta.models}</span>
      <details className="w-full text-xs text-zinc-400">
        <summary className="cursor-pointer select-none text-zinc-300">User task (identical in all three lanes)</summary>
        <p className="mt-1 max-w-5xl whitespace-pre-wrap">{meta.task}</p>
      </details>
    </section>
  );
}
