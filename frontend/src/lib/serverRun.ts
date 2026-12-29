// Runs the Cordon lane on the backend and streams its events over SSE. The model
// outputs come from the recorded fixture (no Groq quota is used), but the policy,
// ledger, MCP servers and the Human Gate are live, so a person's decision is real.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiBase, ApiError, decideGate, startRun } from "./api";
import type { GateCard, TraceEvent } from "./types";

// The backend names every SSE message after its event type, so each one needs a listener.
const EVENT_TYPES = [
  "task_started", "server_connected", "branch_started", "plan", "tool_called", "extracted", "branched",
  "handoff", "tool_blocked", "tool_unavailable", "manifest_changed", "budget_denied", "tool_failed",
  "branch_frozen", "gate_decided", "branch_resumed", "step_skipped", "branch_finished", "task_finished",
];

// "fallback": a live run was refused or ran out of quota; the page switches to the verified replay.
export type ServerStatus = "idle" | "waking" | "running" | "finished" | "failed" | "fallback";

export interface ServerRun {
  status: ServerStatus;
  error: string | null;
  events: TraceEvent[];
  runId: string | null;
  llm: "replay" | "live" | null;
  notice: string | null;
  start: (caseId: string, llm?: "replay" | "live") => void;
  stop: () => void;
  decide: (card: GateCard, approve: boolean) => Promise<string>;
}

const WAKE_TIMEOUT_MS = 120_000; // Render's free tier can take about a minute to wake
const SAFE_EVENTS_PATH = /^\/api\/runs\/[A-Za-z0-9_-]+\/events$/;

export function useServerRun(): ServerRun {
  const [status, setStatus] = useState<ServerStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [llm, setLlm] = useState<"replay" | "live" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const source = useRef<EventSource | null>(null);
  const abort = useRef<AbortController | null>(null);

  const cleanup = useCallback(() => {
    source.current?.close();
    source.current = null;
    abort.current?.abort();
    abort.current = null;
  }, []);

  const stop = useCallback(() => {
    cleanup();
    setStatus("idle");
  }, [cleanup]);

  useEffect(() => cleanup, [cleanup]);

  const start = useCallback((caseId: string, mode: "replay" | "live" = "replay") => {
    cleanup();
    setEvents([]);
    setLlm(mode);
    if (mode === "live") setNotice(null);
    setError(null);
    setRunId(null);
    setStatus("waking");
    const ctrl = new AbortController();
    abort.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), WAKE_TIMEOUT_MS);
    startRun(caseId, ctrl.signal, mode)
      .then((run) => {
        window.clearTimeout(timer);
        if (abort.current !== ctrl) return; // superseded by stop()/start()
        if (!SAFE_EVENTS_PATH.test(run.events)) {
          setStatus("failed");
          setError("backend returned an unexpected event stream path");
          return;
        }
        setRunId(run.run_id);
        setStatus("running");
        const es = new EventSource(`${apiBase()}${run.events}`);
        source.current = es;
        const onEvent = (msg: MessageEvent<string>) => {
          let event: TraceEvent;
          try {
            event = JSON.parse(msg.data) as TraceEvent;
          } catch {
            return;
          }
          setEvents((prev) => (prev.some((e) => e.seq === event.seq) ? prev : [...prev, event]));
          if (event.type === "task_finished" && mode === "live" && event.rate_limited === true) {
            // Groq's free quota ran out mid-run: the run failed closed. Show the recorded run instead.
            es.close();
            setNotice("Groq's free quota ran out during the live run (429). Showing the verified replay instead.");
            setStatus("fallback");
            return;
          }
          if (event.type === "task_finished") {
            es.close();
            setStatus(typeof event.error === "string" ? "failed" : "finished");
            if (typeof event.error === "string") setError(event.error);
          }
        };
        for (const t of EVENT_TYPES) es.addEventListener(t, onEvent as EventListener);
        es.onerror = () => {
          // EventSource reconnects on its own (resuming from Last-Event-ID); give up only when closed.
          if (es.readyState === EventSource.CLOSED) {
            setStatus((s) => (s === "running" ? "failed" : s));
            setError((e) => e ?? "the event stream closed");
          }
        };
      })
      .catch((err: unknown) => {
        window.clearTimeout(timer);
        if (abort.current !== ctrl) return; // superseded by stop()/start()
        // Live is off on this deployment (403) or the free quota is used up (429): fall back to the recorded run.
        if (mode === "live" && err instanceof ApiError && (err.status === 403 || err.status === 429)) {
          setNotice(`Live run unavailable (${err.status}: ${err.message}). Showing the verified replay instead.`);
          setStatus("fallback");
          return;
        }
        setStatus("failed");
        if (err instanceof ApiError) setError(`${err.status}: ${err.message}`);
        else if (ctrl.signal.aborted) setError("the backend did not wake within 2 minutes");
        else setError(`backend not reachable at ${apiBase()}`);
      });
  }, [cleanup]);

  const decide = useCallback(async (card: GateCard, approve: boolean) => {
    if (!runId) throw new Error("no run");
    try {
      return (await decideGate(runId, card.gate_id, card.action_hash, approve)).decision;
    } catch (err) {
      if (err instanceof ApiError) throw new Error(err.status === 410 ? "The approval expired (60 s)." : `${err.status}: ${err.message}`);
      throw err;
    }
  }, [runId]);

  return useMemo(
    () => ({ status, error, events, runId, llm, notice, start, stop, decide }),
    [status, error, events, runId, llm, notice, start, stop, decide],
  );
}
