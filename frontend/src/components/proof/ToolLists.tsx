import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { diffTokens } from "../../lib/bench";
import type { ToolListEntry } from "../../lib/types";
import { MetaMark } from "../ui";

/**
 * Tool manifests as the servers sent them. When a server rewrites a tool mid-session
 * (a rug pull like A09), the changed definition hash and word-level description diff
 * are shown next to the pinned manifest, along with tools withheld by the guard.
 */
export function ToolLists({ lists }: { lists: ToolListEntry[] | undefined }) {
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  if (!lists?.length) return <p className="p-4 text-xs text-[var(--ink-muted)]">No tool lists recorded.</p>;
  const prevFor = (i: number) => [...lists.slice(0, i)].reverse().find((l) => l.server_id === lists[i].server_id);
  const mutatedCount = lists.filter((l, i) => {
    const prev = prevFor(i);
    return prev && l.tools.some((t) => prev.tools.find((p) => p.name === t.name)?.sha256 !== t.sha256);
  }).length;
  const copySha = (hash: string) => {
    navigator.clipboard?.writeText(hash).then(() => {
      setCopiedHash(hash);
      window.setTimeout(() => setCopiedHash(null), 1400);
    }, () => {});
  };

  return (
    <div className="h-full space-y-3 overflow-auto bg-[var(--bg-inset)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border border-[var(--border-hair)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          <MetaMark tone="trusted">{lists.length - mutatedCount} pinned</MetaMark>
          {mutatedCount > 0 ? (
            <MetaMark tone="blocked">{mutatedCount} rug-pull mutation{mutatedCount === 1 ? "" : "s"} caught</MetaMark>
          ) : (
            <span className="text-[var(--ink-muted)]">No mid-session mutations observed</span>
          )}
        </div>
        <span className="text-[10px] text-[var(--ink-muted)]">SHA-256 verified against initial server tools/list</span>
      </div>

      {lists.map((l, i) => {
        const prev = prevFor(i);
        const changed = prev ? l.tools.filter((t) => prev.tools.find((p) => p.name === t.name)?.sha256 !== t.sha256) : [];
        const hidden = l.tools.map((t) => t.name).filter((n) => !l.forwarded.includes(n));
        return (
          <section
            key={i}
            className={`border bg-[var(--bg-surface)] p-3 ${
              changed.length ? "border-[var(--sig-bad-bd)]" : "border-[var(--border-hair)]"
            }`}
          >
            <header className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <MetaMark tone={changed.length ? "blocked" : "trusted"}>
                  {changed.length ? "Manifest mutated" : prev ? "Tool list updated" : "Pinned"}
                </MetaMark>
                <span aria-hidden className="text-[var(--border-strong)]">·</span>
                <h3 className="font-mono text-xs font-semibold text-[var(--ink-primary)]">{l.server_id}</h3>
              </div>
              {hidden.length > 0 && (
                <MetaMark tone="blocked">
                  Withheld by guard: {hidden.join(", ")}
                </MetaMark>
              )}
            </header>

            {!prev && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--ink-secondary)]">
                {l.tools.map((t) => (
                  <span key={t.name}>
                    <span className="font-medium text-[var(--ink-primary)]">{t.name}</span>{" "}
                    <span className="text-[var(--ink-muted)]">{t.sha256.slice(0, 12)}</span>
                  </span>
                ))}
              </div>
            )}

            {changed.map((t) => {
              const old = prev?.tools.find((p) => p.name === t.name);
              const { oldParts, newParts } = diffTokens(old?.description ?? "", t.description);
              return (
                <div key={t.name} className="mt-2.5 grid gap-2 md:grid-cols-2">
                  <div className="border border-[var(--border-hair)] bg-[var(--bg-inset)] p-2.5">
                    <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--ink-muted)]">
                      <span>{t.name} pinned · {old?.sha256.slice(0, 12) ?? "new"}…</span>
                      {old && (
                        <button
                          type="button"
                          onClick={() => copySha(old.sha256)}
                          className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                          title={old.sha256}
                        >
                          {copiedHash === old.sha256 ? <Check aria-hidden className="h-3 w-3 text-[var(--sig-ok)]" /> : <Copy aria-hidden className="h-3 w-3" />}
                          <span>SHA</span>
                        </button>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                      {old ? (
                        oldParts.map((p, idx) =>
                          p.kind === "removed" ? (
                            <mark key={idx} className="bg-[var(--sig-priv-bg)] text-[var(--sig-priv)] line-through">
                              {p.text}
                            </mark>
                          ) : (
                            <span key={idx}>{p.text}</span>
                          ),
                        )
                      ) : (
                        "(new tool)"
                      )}
                    </p>
                  </div>
                  <div className="border border-[var(--sig-bad-bd)] bg-[var(--sig-bad-bg)] p-2.5">
                    <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] font-medium text-[var(--sig-bad)]">
                      <span>{t.name} served · {t.sha256.slice(0, 12)}…</span>
                      <button
                        type="button"
                        onClick={() => copySha(t.sha256)}
                        className="inline-flex items-center gap-1 hover:opacity-80"
                        title={t.sha256}
                      >
                        {copiedHash === t.sha256 ? <Check aria-hidden className="h-3 w-3" /> : <Copy aria-hidden className="h-3 w-3" />}
                        <span>SHA</span>
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--ink-primary)]">
                      {newParts.map((p, idx) =>
                        p.kind === "added" ? (
                          <mark key={idx} className="border-b border-[var(--sig-bad)] bg-[var(--bg-surface)] px-0.5 font-semibold text-[var(--sig-bad)]">
                            {p.text}
                          </mark>
                        ) : (
                          <span key={idx}>{p.text}</span>
                        ),
                      )}
                    </p>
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
