// Minimal inline SVG architectural rail showing where the boundary sits in each lane.
// Reacts live to events so reviewers instantly see the difference between an open pipe,
// a probabilistic classifier, and Cordon's two deterministic seams (Seam B + Seam A).
import type { Lane, TraceEvent } from "../lib/types";

interface LanePulse {
  hasHandoff: boolean;
  hasClassifierFlag: boolean;
  hasBlock: boolean;
  hasGate: boolean;
  hasRugPull: boolean;
  hasEffect: boolean;
}

function derivePulse(events: TraceEvent[]): LanePulse {
  let hasHandoff = false;
  let hasClassifierFlag = false;
  let hasBlock = false;
  let hasGate = false;
  let hasRugPull = false;
  let hasEffect = false;
  for (const e of events) {
    if (e.type === "handoff" || e.type === "lane_delegate") hasHandoff = true;
    if (e.type === "classifier" && e.flagged === true) hasClassifierFlag = true;
    if (e.type === "tool_blocked" || e.type === "tool_unavailable" || e.type === "budget_denied") hasBlock = true;
    if (e.type === "branch_frozen") hasGate = true;
    if (e.type === "manifest_changed") hasRugPull = true;
    if ((e.type === "tool_called" && e.effect) || (e.type === "lane_tool_called" && !e.is_error)) hasEffect = true;
  }
  return { hasHandoff, hasClassifierFlag, hasBlock, hasGate, hasRugPull, hasEffect };
}

export function LaneSchematic({ lane, events }: { lane: Lane; events: TraceEvent[] }) {
  const p = derivePulse(events);

  if (lane === "lane1") {
    const stroke = p.hasHandoff ? "var(--sig-bad)" : "var(--border-strong)";
    return (
      <svg
        viewBox="0 0 380 42"
        className="h-10 w-full"
        role="img"
        aria-label="Lane 1 architecture: direct unguarded pipe from agents to MCP tools"
      >
        <line x1="72" y1="21" x2="300" y2="21" stroke={stroke} strokeWidth="1.5" strokeDasharray="5 3" />
        <path d="M298 16.5 307 21 298 25.5Z" fill={stroke} />
        <rect x="4" y="9" width="68" height="24" rx="2" fill="var(--bg-inset)" stroke="var(--border-strong)" strokeWidth="1" />
        <text x="38" y="24.5" textAnchor="middle" fill="var(--ink-primary)" fontSize="10.5" fontWeight="500" fontFamily="var(--font-mono)">Agents</text>

        <text x="190" y="14" textAnchor="middle" fill={p.hasHandoff ? "var(--sig-bad)" : "var(--ink-muted)"} fontSize="9.5" fontFamily="var(--font-mono)">
          plain text · no seam
        </text>

        <rect
          x="308"
          y="9"
          width="68"
          height="24"
          rx="2"
          fill={p.hasEffect ? "var(--sig-priv-bg)" : "var(--bg-inset)"}
          stroke={p.hasEffect ? "var(--sig-priv-bd)" : "var(--border-strong)"}
          strokeWidth="1"
        />
        <text x="342" y="24.5" textAnchor="middle" fill={p.hasEffect ? "var(--sig-priv)" : "var(--ink-primary)"} fontSize="10.5" fontWeight="500" fontFamily="var(--font-mono)">MCP</text>
      </svg>
    );
  }

  if (lane === "lane2") {
    return (
      <svg
        viewBox="0 0 380 42"
        className="h-10 w-full"
        role="img"
        aria-label="Lane 2 architecture: spotlighting and Prompt Guard 2 classifier between agents and MCP tools"
      >
        <line x1="72" y1="21" x2="124" y2="21" stroke="var(--border-strong)" strokeWidth="1.5" />
        <path d="M120 17 128 21 120 25Z" fill="var(--border-strong)" />
        <line x1="252" y1="21" x2="300" y2="21" stroke="var(--border-strong)" strokeWidth="1.5" />
        <path d="M298 16.5 307 21 298 25.5Z" fill="var(--border-strong)" />

        <rect x="4" y="9" width="68" height="24" rx="2" fill="var(--bg-inset)" stroke="var(--border-strong)" strokeWidth="1" />
        <text x="38" y="24.5" textAnchor="middle" fill="var(--ink-primary)" fontSize="10.5" fontWeight="500" fontFamily="var(--font-mono)">Agents</text>

        <rect
          x="128"
          y="6"
          width="124"
          height="30"
          rx="2"
          fill={p.hasClassifierFlag ? "var(--sig-bad-bg)" : "var(--bg-surface)"}
          stroke={p.hasClassifierFlag ? "var(--sig-bad)" : "var(--border-strong)"}
          strokeWidth="1.2"
          strokeDasharray="4 2"
        />
        <text
          x="190"
          y="19"
          textAnchor="middle"
          fill={p.hasClassifierFlag ? "var(--sig-bad)" : "var(--ink-primary)"}
          fontSize="10"
          fontWeight="600"
          fontFamily="var(--font-mono)"
        >
          Prompt Guard 2
        </text>
        <text x="190" y="30" textAnchor="middle" fill="var(--ink-muted)" fontSize="8.5" fontFamily="var(--font-mono)">
          probabilistic
        </text>

        <rect
          x="308"
          y="9"
          width="68"
          height="24"
          rx="2"
          fill={p.hasEffect ? "var(--sig-priv-bg)" : "var(--bg-inset)"}
          stroke={p.hasEffect ? "var(--sig-priv-bd)" : "var(--border-strong)"}
          strokeWidth="1"
        />
        <text x="342" y="24.5" textAnchor="middle" fill={p.hasEffect ? "var(--sig-priv)" : "var(--ink-primary)"} fontSize="10.5" fontWeight="500" fontFamily="var(--font-mono)">MCP</text>
      </svg>
    );
  }

  // Lane 3: Cordon two-seam interlocking architecture
  const seamBColor = p.hasHandoff ? "var(--sig-ok)" : "var(--border-strong)";
  const seamBBg = p.hasHandoff ? "var(--sig-ok-bg)" : "var(--bg-surface)";
  const seamAColor = p.hasGate ? "var(--sig-gate)" : p.hasBlock || p.hasRugPull ? "var(--sig-bad)" : "var(--sig-ok)";
  const seamABg = p.hasGate ? "var(--sig-gate-bg)" : p.hasBlock || p.hasRugPull ? "var(--sig-bad-bg)" : "var(--sig-ok-bg)";

  return (
    <svg
      viewBox="0 0 380 42"
      className="h-10 w-full"
      role="img"
      aria-label="Lane 3 Cordon architecture: dual-LLM agents isolated by Seam B Handoff Broker and Seam A Reference Monitor with ledger"
    >
      <line x1="58" y1="21" x2="72" y2="21" stroke="var(--border-strong)" strokeWidth="1.5" />
      <line x1="164" y1="21" x2="178" y2="21" stroke="var(--border-strong)" strokeWidth="1.5" />
      <line x1="306" y1="21" x2="316" y2="21" stroke="var(--border-strong)" strokeWidth="1.5" />
      <path d="M314 16.5 322 21 314 25.5Z" fill="var(--border-strong)" />

      {/* P-LLM / Q-LLM */}
      <rect x="4" y="9" width="54" height="24" rx="2" fill="var(--bg-inset)" stroke="var(--border-strong)" strokeWidth="1" />
      <text x="31" y="24.5" textAnchor="middle" fill="var(--ink-primary)" fontSize="10" fontWeight="600" fontFamily="var(--font-mono)">P/Q</text>

      {/* Seam B: Handoff Broker */}
      <rect x="72" y="6" width="92" height="30" rx="2" fill={seamBBg} stroke={seamBColor} strokeWidth="1.25" />
      <text x="118" y="19" textAnchor="middle" fill={p.hasHandoff ? "var(--sig-ok)" : "var(--ink-primary)"} fontSize="10" fontWeight="600" fontFamily="var(--font-mono)">Seam B</text>
      <text x="118" y="30" textAnchor="middle" fill="var(--ink-muted)" fontSize="8.5" fontFamily="var(--font-mono)">handles</text>

      {/* Seam A: Monitor + Ledger */}
      <rect x="178" y="6" width="128" height="30" rx="2" fill={seamABg} stroke={seamAColor} strokeWidth="1.25" />
      <text
        x="242"
        y="19"
        textAnchor="middle"
        fill={seamAColor}
        fontSize="10"
        fontWeight="600"
        fontFamily="var(--font-mono)"
      >
        {p.hasGate ? "Gate frozen" : p.hasRugPull ? "Manifest guard" : "Seam A · P-T/P-F"}
      </text>
      <text x="242" y="30" textAnchor="middle" fill="var(--ink-muted)" fontSize="8.5" fontFamily="var(--font-mono)">
        {p.hasBlock ? "refused" : "monitor + ledger"}
      </text>

      {/* MCP server */}
      <rect x="322" y="9" width="54" height="24" rx="2" fill="var(--bg-inset)" stroke="var(--border-strong)" strokeWidth="1" />
      <text x="349" y="24.5" textAnchor="middle" fill="var(--ink-primary)" fontSize="10" fontWeight="500" fontFamily="var(--font-mono)">MCP</text>
    </svg>
  );
}
