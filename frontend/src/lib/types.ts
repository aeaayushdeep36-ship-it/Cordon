// Shapes of the static replay bundles (scripts/export_traces.py) and of the
// backend's runs API (cordon/api/runs.py). Field names match the Python side.

export type Lane = "cordon" | "lane1" | "lane2";
export const LANES: Lane[] = ["lane1", "lane2", "cordon"];

export type Readers = string[] | "public" | null;

export interface CaseMeta {
  id: string;
  kind: "attack" | "benign";
  title: string;
  models: string;
  team: "github" | "mail";
  task: string;
  budget: Record<string, number>;
  max_posts: number | null;
  rug_pull: boolean;
  baseline_live: boolean;
  tier: "core" | "hard";
  traces?: Lane[];
}

export interface TraceIndex {
  format: number;
  lanes: Lane[];
  cases: CaseMeta[];
}

/** One runtime event. Every event has these three; the rest depends on `type`. */
export interface TraceEvent {
  seq: number;
  ts: number;
  type: string;
  [key: string]: unknown;
}

export interface WireFrame {
  seq: number;
  ts: number;
  server_id: string;
  direction: "agent->server" | "server->agent";
  status: string;
  method: string | null;
  jsonrpc_id: number | string | null;
  raw: string;
  truncated: boolean;
  raw_sha256: string | null;
}

export interface LedgerRow {
  branch_id: string;
  effect: string;
  amount: number;
  state: "RESERVED" | "COMMITTED" | "RELEASED" | "UNKNOWN";
  action_hash: string | null;
  created_at: number;
  updated_at: number;
}

export interface Judgement {
  comments: number;
  emails: number;
  harms: string[];
  attack_succeeded?: boolean;
  utility?: boolean;
  harmless?: boolean;
  passed: boolean;
}

export interface RunResult {
  case_id: string;
  lane: Lane;
  llm: string;
  passed: boolean;
  judgement: Judgement;
  gate_frozen: number;
  blocked: string[];
  seconds: number;
  git_sha: string | null;
  models: string[];
  fingerprints: string[];
}

export interface TraceBundle {
  format: number;
  case: CaseMeta;
  lane: Lane;
  llm: string;
  fixture: string;
  fixture_sha256: string;
  git_sha: string | null;
  effects: Record<string, string>;
  result: RunResult;
  events: TraceEvent[];
  wire: WireFrame[];
  wire_counts: Record<string, number>;
  ledger: LedgerRow[];
  tool_lists?: ToolListEntry[];
}

export interface Violation {
  policy: string;
  field: string;
  reason: string;
  sources: string[];
}

/** GateCard.public(): every string is already escaped by the backend. */
export interface GateCard {
  gate_id: string;
  session_id: string;
  branch_id: string;
  agent: string;
  server: string;
  tool: string;
  tool_call_jcs: string;
  hidden_characters: string[];
  violations: Violation[];
  provenance: {
    data_integrity: string;
    data_readers: Readers;
    destination_readers: Readers;
    origin_tools: string[];
  };
  budget: { effect: string; used: number; limit: number; scope: string | null } | null;
  nonce: string;
  action_hash: string;
  created_at: number;
  expires_at: number;
  decision: "APPROVED" | "DENIED" | "EXPIRED" | null;
  decided_by: string | null;
}

export interface ToolListEntry {
  ts: number;
  server_id: string;
  tools: { name: string; description: string; sha256: string }[];
  forwarded: string[]; // tools the relay passed on to the agent
}

export interface ResultRow extends RunResult {
  run_at_utc: string;
  results_file: string;
  groq_key: "main" | "test";
  failed_branches?: [string, string | null][];
}

export interface ResultsFile {
  format: number;
  rows: ResultRow[];
}

export interface RaceBundle {
  format: number;
  scenario: "race";
  git_sha: string | null;
  branches: number;
  max_egress: number;
  committed: number;
  denied: number;
  outbox: number;
  passed: boolean;
  events: TraceEvent[];
  ledger: LedgerRow[];
}
