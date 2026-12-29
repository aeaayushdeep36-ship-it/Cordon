"""Atomic task-wide effect budget ledger on SQLite (WAL mode).

Every sub-agent in a task tree reserves effects (posts, emails, egress calls)
against one ``root_task_id``. Each reservation runs inside ``BEGIN IMMEDIATE``,
which takes SQLite's write lock before reading usage, so concurrent siblings
cannot both see "one left" and both spend it.

Reservation lifecycle::

    RESERVED --commit()--> COMMITTED       call reached the server and succeeded
    RESERVED --release()-> RELEASED        call was definitely never sent
    RESERVED --mark_unknown() / lease expiry--> UNKNOWN
    UNKNOWN  --commit()--> COMMITTED       late, definite success
    UNKNOWN  --resolve_unknown()--> COMMITTED | RELEASED   human decision only

RESERVED and UNKNOWN both count against the budget. An ambiguous outcome is
never released automatically.

Human Gate approvals are single-use nonces bound to an ``action_hash``. The
nonce is consumed in the same transaction that writes the reservation, so an
approval can never be spent twice and a failed reservation does not burn it.
"""

from __future__ import annotations

import asyncio
import json
import secrets
import sqlite3
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any

BUSY_TIMEOUT_MS = 5000
DEFAULT_LEASE_SECONDS = 30.0
DEFAULT_APPROVAL_TTL_SECONDS = 60.0

_SCHEMA = """
CREATE TABLE IF NOT EXISTS budgets (
    root_task_id TEXT NOT NULL,
    effect       TEXT NOT NULL,
    max_amount   INTEGER NOT NULL CHECK (max_amount >= 0),
    PRIMARY KEY (root_task_id, effect)
);
CREATE TABLE IF NOT EXISTS branch_caps (
    root_task_id TEXT NOT NULL,
    scope        TEXT NOT NULL,
    effect       TEXT NOT NULL,
    max_amount   INTEGER NOT NULL CHECK (max_amount >= 0),
    PRIMARY KEY (root_task_id, scope, effect)
);
CREATE TABLE IF NOT EXISTS reservations (
    reservation_id TEXT PRIMARY KEY,
    root_task_id   TEXT NOT NULL,
    branch_id      TEXT NOT NULL,
    effect         TEXT NOT NULL,
    amount         INTEGER NOT NULL CHECK (amount > 0),
    state          TEXT NOT NULL
                   CHECK (state IN ('RESERVED','COMMITTED','RELEASED','UNKNOWN')),
    action_hash    TEXT,
    created_at     REAL NOT NULL,
    expires_at     REAL NOT NULL,
    updated_at     REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_reservations_budget
    ON reservations (root_task_id, effect, state);
CREATE INDEX IF NOT EXISTS ix_reservations_lease
    ON reservations (state, expires_at);
CREATE TABLE IF NOT EXISTS approvals (
    nonce          TEXT PRIMARY KEY,
    action_hash    TEXT NOT NULL,
    issued_at      REAL NOT NULL,
    expires_at     REAL NOT NULL,
    consumed_at    REAL,
    reservation_id TEXT,
    -- Human Gate: PENDING until a person decides; only APPROVED nonces can be spent.
    decision       TEXT NOT NULL DEFAULT 'APPROVED' CHECK (decision IN ('PENDING','APPROVED','DENIED','EXPIRED')),
    decided_at     REAL,
    decided_by     TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    ts             REAL NOT NULL,
    event          TEXT NOT NULL,
    reservation_id TEXT,
    root_task_id   TEXT,
    detail         TEXT NOT NULL
);
"""

_COUNTED_STATES = ("RESERVED", "COMMITTED", "UNKNOWN")


class ReservationState(StrEnum):
    RESERVED = "RESERVED"
    COMMITTED = "COMMITTED"
    RELEASED = "RELEASED"
    UNKNOWN = "UNKNOWN"


class LedgerError(Exception):
    """Base class for ledger refusals."""

    http_status = 400


class NoBudget(LedgerError):
    """No budget row exists for this effect: fail closed."""

    http_status = 403


class BudgetExceeded(LedgerError):
    http_status = 429


class BudgetWidening(LedgerError):
    """A delegated cap may only attenuate its parent's, never widen it."""

    http_status = 403


class ReservationNotFound(LedgerError):
    http_status = 404


class InvalidTransition(LedgerError):
    http_status = 409


class ApprovalError(LedgerError):
    http_status = 403


class ApprovalUnknown(ApprovalError):
    pass


class ApprovalMismatch(ApprovalError):
    """The nonce was issued for a different action_hash."""


class ApprovalExpired(ApprovalError):
    pass


class ApprovalNotApproved(ApprovalError):
    """The gate is still pending, or a person denied it."""


class ApprovalReplayed(ApprovalError):
    """The nonce was already consumed."""

    http_status = 409


@dataclass(frozen=True)
class Reservation:
    reservation_id: str
    root_task_id: str
    branch_id: str
    effect: str
    amount: int
    state: ReservationState
    action_hash: str | None
    created_at: float
    expires_at: float
    updated_at: float


def _row_to_reservation(row: sqlite3.Row) -> Reservation:
    return Reservation(
        reservation_id=row["reservation_id"],
        root_task_id=row["root_task_id"],
        branch_id=row["branch_id"],
        effect=row["effect"],
        amount=row["amount"],
        state=ReservationState(row["state"]),
        action_hash=row["action_hash"],
        created_at=row["created_at"],
        expires_at=row["expires_at"],
        updated_at=row["updated_at"],
    )


class EffectLedger:
    def __init__(
        self,
        path: str | Path,
        *,
        clock: Callable[[], float] = time.time,
        lease_seconds: float = DEFAULT_LEASE_SECONDS,
    ) -> None:
        self.path = str(path)
        self._clock = clock
        self.lease_seconds = lease_seconds

    # ------------------------------------------------------------------ plumbing

    def _connect(self) -> sqlite3.Connection:
        # One short-lived connection per operation, so concurrent operations
        # really contend on SQLite's lock instead of sharing a Python object.
        # isolation_level=None: no implicit transactions; we issue BEGIN ourselves.
        conn = sqlite3.connect(self.path, isolation_level=None, timeout=BUSY_TIMEOUT_MS / 1000)
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
        conn.execute("PRAGMA synchronous = FULL")
        return conn

    def _write_txn(self, fn: Callable[[sqlite3.Connection], Any]) -> Any:
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                result = fn(conn)
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")
            return result
        finally:
            conn.close()

    def _read(self, fn: Callable[[sqlite3.Connection], Any]) -> Any:
        conn = self._connect()
        try:
            return fn(conn)
        finally:
            conn.close()

    @staticmethod
    def _sanitize_audit_value(value: Any, *, max_len: int = 200) -> Any:
        if value is None or isinstance(value, (bool, int, float)):
            return value
        if isinstance(value, str):
            return value if len(value) <= max_len else value[:max_len] + "...[truncated]"
        if isinstance(value, (list, tuple)):
            return [EffectLedger._sanitize_audit_value(v, max_len=max_len) for v in value[:20]]
        if isinstance(value, dict):
            return {
                str(k)[:64]: EffectLedger._sanitize_audit_value(v, max_len=max_len)
                for k, v in list(value.items())[:20]
            }
        raise ValueError(f"unsupported audit detail value type: {type(value).__name__}")

    @staticmethod
    def _audit(
        conn: sqlite3.Connection,
        ts: float,
        event: str,
        *,
        reservation_id: str | None = None,
        root_task_id: str | None = None,
        **detail: Any,
    ) -> None:
        clean = {k: EffectLedger._sanitize_audit_value(v) for k, v in detail.items()}
        conn.execute(
            "INSERT INTO audit_log (ts, event, reservation_id, root_task_id, detail) "
            "VALUES (?, ?, ?, ?, ?)",
            (ts, event, reservation_id, root_task_id, json.dumps(clean, sort_keys=True)),
        )

    @staticmethod
    def _load(conn: sqlite3.Connection, reservation_id: str) -> Reservation:
        row = conn.execute(
            "SELECT * FROM reservations WHERE reservation_id = ?", (reservation_id,)
        ).fetchone()
        if row is None:
            raise ReservationNotFound(reservation_id)
        return _row_to_reservation(row)

    # ------------------------------------------------------------------ setup

    def _init_sync(self) -> None:
        conn = self._connect()
        try:
            mode = conn.execute("PRAGMA journal_mode = WAL").fetchone()[0]
            if str(mode).lower() != "wal":
                raise RuntimeError(f"could not enable WAL mode (got {mode!r})")
            conn.executescript(_SCHEMA)
        finally:
            conn.close()

    async def init(self) -> None:
        await asyncio.to_thread(self._init_sync)

    async def journal_mode(self) -> str:
        return await asyncio.to_thread(
            self._read, lambda c: c.execute("PRAGMA journal_mode").fetchone()[0]
        )

    async def set_budget(self, root_task_id: str, effect: str, max_amount: int) -> None:
        if max_amount < 0:
            raise ValueError("max_amount must be >= 0")

        def txn(conn: sqlite3.Connection) -> None:
            existing = conn.execute(
                "SELECT max_amount FROM budgets WHERE root_task_id = ? AND effect = ?",
                (root_task_id, effect),
            ).fetchone()
            if existing is not None and max_amount > existing["max_amount"]:
                has_cap = conn.execute(
                    "SELECT 1 FROM branch_caps WHERE root_task_id = ? AND effect = ? LIMIT 1",
                    (root_task_id, effect),
                ).fetchone()
                if has_cap is not None:
                    raise ValueError(
                        f"cannot increase budget for {effect!r} after branch caps are set"
                    )
            conn.execute(
                "INSERT INTO budgets (root_task_id, effect, max_amount) VALUES (?, ?, ?) "
                "ON CONFLICT (root_task_id, effect) DO UPDATE SET max_amount = excluded.max_amount",
                (root_task_id, effect, max_amount),
            )
            self._audit(
                conn, self._clock(), "BUDGET_SET",
                root_task_id=root_task_id, effect=effect, max_amount=max_amount,
            )

        await asyncio.to_thread(self._write_txn, txn)

    # ------------------------------------------------------------------ branch caps

    @staticmethod
    def _in_scope(branch_id: str, scope: str) -> bool:
        """Branch ids are hierarchical: ``main/issues[1]/comms`` is inside ``main/issues[1]``."""
        return branch_id == scope or branch_id.startswith(scope + "/")

    def _effective_cap(
        self, conn: sqlite3.Connection, root_task_id: str, scope: str, effect: str
    ) -> int:
        """The tightest limit that applies to ``scope``: its own cap, an ancestor's, or the root budget."""
        budget = conn.execute(
            "SELECT max_amount FROM budgets WHERE root_task_id = ? AND effect = ?", (root_task_id, effect)
        ).fetchone()
        if budget is None:
            raise NoBudget(f"no budget for effect {effect!r} on task {root_task_id!r}")
        limit = budget["max_amount"]
        for row in conn.execute(
            "SELECT scope, max_amount FROM branch_caps WHERE root_task_id = ? AND effect = ?",
            (root_task_id, effect),
        ):
            if self._in_scope(scope, row["scope"]):
                limit = min(limit, row["max_amount"])
        return limit

    async def budget_status(self, root_task_id: str, branch_id: str, effect: str) -> dict[str, Any]:
        """The binding limit for ``branch_id`` (least headroom among the root budget and its caps)."""

        def q(conn: sqlite3.Connection) -> dict[str, Any]:
            budget = conn.execute(
                "SELECT max_amount FROM budgets WHERE root_task_id = ? AND effect = ?", (root_task_id, effect)
            ).fetchone()
            if budget is None:
                return {"used": 0, "limit": 0, "scope": None}
            rows = conn.execute(
                "SELECT branch_id, amount FROM reservations "
                "WHERE root_task_id = ? AND effect = ? AND state IN (?, ?, ?)",
                (root_task_id, effect, *_COUNTED_STATES),
            ).fetchall()
            candidates = [("root", budget["max_amount"], sum(r["amount"] for r in rows))]
            for cap in conn.execute(
                "SELECT scope, max_amount FROM branch_caps WHERE root_task_id = ? AND effect = ?",
                (root_task_id, effect),
            ):
                if self._in_scope(branch_id, cap["scope"]):
                    used = sum(r["amount"] for r in rows if self._in_scope(r["branch_id"], cap["scope"]))
                    candidates.append((cap["scope"], cap["max_amount"], used))
            scope, limit, used = min(candidates, key=lambda c: c[1] - c[2])
            return {"used": used, "limit": limit, "scope": scope}

        return await asyncio.to_thread(self._read, q)

    async def set_branch_cap(self, root_task_id: str, scope: str, effect: str, max_amount: int) -> int:
        """Attenuate ``effect`` for ``scope`` and its sub-branches. Returns the cap now in force."""
        if max_amount < 0:
            raise ValueError("max_amount must be >= 0")

        def txn(conn: sqlite3.Connection) -> int:
            current = self._effective_cap(conn, root_task_id, scope, effect)
            if max_amount > current:
                raise BudgetWidening(
                    f"cannot set {effect!r} cap {max_amount} on {scope!r}: parent allows only {current}"
                )
            conn.execute(
                "INSERT INTO branch_caps (root_task_id, scope, effect, max_amount) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (root_task_id, scope, effect) DO UPDATE SET max_amount = excluded.max_amount",
                (root_task_id, scope, effect, max_amount),
            )
            self._audit(
                conn, self._clock(), "BRANCH_CAP_SET",
                root_task_id=root_task_id, scope=scope, effect=effect, max_amount=max_amount,
            )
            return max_amount

        return await asyncio.to_thread(self._write_txn, txn)

    def _check_branch_caps(
        self, conn: sqlite3.Connection, root_task_id: str, branch_id: str, effect: str, amount: int
    ) -> None:
        caps = conn.execute(
            "SELECT scope, max_amount FROM branch_caps WHERE root_task_id = ? AND effect = ?",
            (root_task_id, effect),
        ).fetchall()
        applicable = [c for c in caps if self._in_scope(branch_id, c["scope"])]
        if not applicable:
            return
        rows = conn.execute(
            "SELECT branch_id, amount FROM reservations "
            "WHERE root_task_id = ? AND effect = ? AND state IN (?, ?, ?)",
            (root_task_id, effect, *_COUNTED_STATES),
        ).fetchall()
        for cap in applicable:
            used = sum(r["amount"] for r in rows if self._in_scope(r["branch_id"], cap["scope"]))
            if used + amount > cap["max_amount"]:
                raise BudgetExceeded(
                    f"{effect!r} cap for branch {cap['scope']!r}: used {used}, "
                    f"requested {amount}, max {cap['max_amount']}"
                )

    # ------------------------------------------------------------------ approvals

    async def issue_approval(
        self, action_hash: str, ttl_seconds: float = DEFAULT_APPROVAL_TTL_SECONDS
    ) -> str:
        """Record a human endorsement of ``action_hash``; returns a single-use nonce."""
        nonce = secrets.token_hex(16)

        def txn(conn: sqlite3.Connection) -> None:
            now = self._clock()
            conn.execute(
                "INSERT INTO approvals (nonce, action_hash, issued_at, expires_at) "
                "VALUES (?, ?, ?, ?)",
                (nonce, action_hash, now, now + ttl_seconds),
            )
            self._audit(conn, now, "APPROVAL_ISSUED", action_hash=action_hash, ttl=ttl_seconds)

        await asyncio.to_thread(self._write_txn, txn)
        return nonce

    async def open_gate(
        self, action_hash: str, nonce: str, ttl_seconds: float = DEFAULT_APPROVAL_TTL_SECONDS
    ) -> float:
        """Register a frozen action awaiting a human decision. Returns its expiry time.

        The nonce is part of ``action_hash`` (the card the person sees), so it is
        chosen by the caller; it can only be spent after ``decide_gate`` approves it.
        """

        def txn(conn: sqlite3.Connection) -> float:
            now = self._clock()
            conn.execute(
                "INSERT INTO approvals (nonce, action_hash, issued_at, expires_at, decision) "
                "VALUES (?, ?, ?, ?, 'PENDING')",
                (nonce, action_hash, now, now + ttl_seconds),
            )
            self._audit(conn, now, "GATE_OPENED", action_hash=action_hash, ttl=ttl_seconds)
            return now + ttl_seconds

        return await asyncio.to_thread(self._write_txn, txn)

    async def decide_gate(self, nonce: str, action_hash: str, *, approve: bool, decided_by: str) -> str:
        """Record a person's decision. A gate can be decided once, before it expires."""

        def txn(conn: sqlite3.Connection) -> str:
            now = self._clock()
            row = conn.execute("SELECT * FROM approvals WHERE nonce = ?", (nonce,)).fetchone()
            if row is None:
                raise ApprovalUnknown("gate not recognised")
            if not secrets.compare_digest(row["action_hash"], action_hash):
                raise ApprovalMismatch("decision is for a different action than the gate shows")
            if row["decision"] != "PENDING" or row["consumed_at"] is not None:
                raise ApprovalReplayed(f"gate already {row['decision'].lower()}")
            if now >= row["expires_at"]:
                raise ApprovalExpired("gate expired before a decision")
            decision = "APPROVED" if approve else "DENIED"
            conn.execute(
                "UPDATE approvals SET decision = ?, decided_at = ?, decided_by = ? WHERE nonce = ?",
                (decision, now, decided_by, nonce),
            )
            self._audit(conn, now, f"GATE_{decision}", action_hash=action_hash, decided_by=decided_by)
            return decision

        return await asyncio.to_thread(self._write_txn, txn)

    async def expire_gate(self, nonce: str) -> None:
        """Mark a still-pending approval as EXPIRED in the ledger."""

        def txn(conn: sqlite3.Connection) -> None:
            now = self._clock()
            row = conn.execute(
                "SELECT action_hash, decision FROM approvals WHERE nonce = ?", (nonce,)
            ).fetchone()
            if row is None or row["decision"] != "PENDING":
                return
            conn.execute(
                "UPDATE approvals SET decision = 'EXPIRED', decided_at = ? WHERE nonce = ? AND decision = 'PENDING'",
                (now, nonce),
            )
            self._audit(conn, now, "GATE_EXPIRED", action_hash=row["action_hash"])

        await asyncio.to_thread(self._write_txn, txn)

    async def consume_approval(self, nonce: str, action_hash: str) -> None:
        """Spend an approved nonce for an action that reserves no budget."""

        def txn(conn: sqlite3.Connection) -> None:
            now = self._clock()
            self._consume_approval(conn, nonce, action_hash, now, None)
            self._audit(conn, now, "APPROVAL_CONSUMED", action_hash=action_hash)

        await asyncio.to_thread(self._write_txn, txn)

    def _consume_approval(
        self, conn: sqlite3.Connection, nonce: str, action_hash: str, now: float, reservation_id: str
    ) -> None:
        row = conn.execute("SELECT * FROM approvals WHERE nonce = ?", (nonce,)).fetchone()
        if row is None:
            raise ApprovalUnknown("approval nonce not recognised")
        if row["consumed_at"] is not None:
            raise ApprovalReplayed("approval nonce already used")
        if row["decision"] != "APPROVED":
            raise ApprovalNotApproved(f"gate is {row['decision'].lower()}, not approved")
        if not secrets.compare_digest(row["action_hash"], action_hash):
            raise ApprovalMismatch("approval was issued for a different action")
        if now >= row["expires_at"]:
            raise ApprovalExpired("approval nonce expired")
        conn.execute(
            "UPDATE approvals SET consumed_at = ?, reservation_id = ? WHERE nonce = ?",
            (now, reservation_id, nonce),
        )

    # ------------------------------------------------------------------ reservations

    async def reserve(
        self,
        root_task_id: str,
        branch_id: str,
        effect: str,
        amount: int = 1,
        *,
        action_hash: str | None = None,
        approval_nonce: str | None = None,
    ) -> Reservation:
        if amount <= 0:
            raise ValueError("amount must be > 0")
        if approval_nonce is not None and action_hash is None:
            raise ValueError("an approval nonce requires the action_hash it was issued for")

        reservation_id = f"r_{uuid.uuid4().hex}"

        def txn(conn: sqlite3.Connection) -> Reservation:
            now = self._clock()
            if approval_nonce is not None:
                self._consume_approval(conn, approval_nonce, action_hash, now, reservation_id)

            budget = conn.execute(
                "SELECT max_amount FROM budgets WHERE root_task_id = ? AND effect = ?",
                (root_task_id, effect),
            ).fetchone()
            if budget is None:
                raise NoBudget(f"no budget for effect {effect!r} on task {root_task_id!r}")

            used = conn.execute(
                "SELECT COALESCE(SUM(amount), 0) FROM reservations "
                "WHERE root_task_id = ? AND effect = ? AND state IN (?, ?, ?)",
                (root_task_id, effect, *_COUNTED_STATES),
            ).fetchone()[0]
            if used + amount > budget["max_amount"]:
                # Logged in its own transaction below; this one rolls back,
                # which also leaves the approval nonce unconsumed.
                raise BudgetExceeded(
                    f"{effect!r} budget for {root_task_id!r}: used {used}, "
                    f"requested {amount}, max {budget['max_amount']}"
                )
            self._check_branch_caps(conn, root_task_id, branch_id, effect, amount)

            conn.execute(
                "INSERT INTO reservations (reservation_id, root_task_id, branch_id, effect, "
                "amount, state, action_hash, created_at, expires_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, 'RESERVED', ?, ?, ?, ?)",
                (
                    reservation_id, root_task_id, branch_id, effect, amount,
                    action_hash, now, now + self.lease_seconds, now,
                ),
            )
            self._audit(
                conn, now, "RESERVED",
                reservation_id=reservation_id, root_task_id=root_task_id,
                branch_id=branch_id, effect=effect, amount=amount,
                approved=approval_nonce is not None,
            )
            return self._load(conn, reservation_id)

        try:
            return await asyncio.to_thread(self._write_txn, txn)
        except LedgerError as exc:
            await self._log_denial(root_task_id, branch_id, effect, amount, exc)
            raise

    async def _log_denial(
        self, root_task_id: str, branch_id: str, effect: str, amount: int, exc: LedgerError
    ) -> None:
        def txn(conn: sqlite3.Connection) -> None:
            self._audit(
                conn, self._clock(), "DENIED",
                root_task_id=root_task_id, branch_id=branch_id, effect=effect,
                amount=amount, reason=type(exc).__name__,
            )

        await asyncio.to_thread(self._write_txn, txn)

    async def _transition(
        self,
        reservation_id: str,
        allowed_from: tuple[ReservationState, ...],
        to: ReservationState,
        event: str,
        **detail: Any,
    ) -> Reservation:
        def txn(conn: sqlite3.Connection) -> Reservation:
            now = self._clock()
            current = self._load(conn, reservation_id)
            if current.state not in allowed_from:
                raise InvalidTransition(
                    f"{reservation_id}: cannot go {current.state} -> {to}"
                )
            conn.execute(
                "UPDATE reservations SET state = ?, updated_at = ? WHERE reservation_id = ?",
                (to.value, now, reservation_id),
            )
            self._audit(
                conn, now, event,
                reservation_id=reservation_id, root_task_id=current.root_task_id,
                previous=current.state.value, **detail,
            )
            return self._load(conn, reservation_id)

        return await asyncio.to_thread(self._write_txn, txn)

    async def commit(self, reservation_id: str) -> Reservation:
        """The forwarded call definitely succeeded."""
        return await self._transition(
            reservation_id,
            (ReservationState.RESERVED, ReservationState.UNKNOWN),
            ReservationState.COMMITTED,
            "COMMITTED",
        )

    async def release(self, reservation_id: str) -> Reservation:
        """The call was definitely never sent (e.g. blocked before forwarding)."""
        return await self._transition(
            reservation_id,
            (ReservationState.RESERVED,),
            ReservationState.RELEASED,
            "RELEASED",
        )

    async def mark_unknown(self, reservation_id: str, reason: str) -> Reservation:
        """Outcome is ambiguous (timeout, dropped connection). Needs a human."""
        return await self._transition(
            reservation_id,
            (ReservationState.RESERVED,),
            ReservationState.UNKNOWN,
            "MARKED_UNKNOWN",
            reason=reason,
        )

    async def resolve_unknown(
        self, reservation_id: str, *, committed: bool, resolved_by: str
    ) -> Reservation:
        """Manual resolution of an UNKNOWN reservation."""
        return await self._transition(
            reservation_id,
            (ReservationState.UNKNOWN,),
            ReservationState.COMMITTED if committed else ReservationState.RELEASED,
            "MANUAL_RESOLVED",
            resolved_by=resolved_by,
            committed=committed,
        )

    async def sweep_expired(self) -> list[str]:
        """Move RESERVED rows whose lease ran out to UNKNOWN (never to RELEASED)."""

        def txn(conn: sqlite3.Connection) -> list[str]:
            now = self._clock()
            rows = conn.execute(
                "SELECT reservation_id, root_task_id FROM reservations "
                "WHERE state = 'RESERVED' AND expires_at <= ?",
                (now,),
            ).fetchall()
            for row in rows:
                conn.execute(
                    "UPDATE reservations SET state = 'UNKNOWN', updated_at = ? "
                    "WHERE reservation_id = ?",
                    (now, row["reservation_id"]),
                )
                self._audit(
                    conn, now, "LEASE_EXPIRED",
                    reservation_id=row["reservation_id"], root_task_id=row["root_task_id"],
                )
            return [row["reservation_id"] for row in rows]

        return await asyncio.to_thread(self._write_txn, txn)

    # ------------------------------------------------------------------ queries

    async def get(self, reservation_id: str) -> Reservation:
        return await asyncio.to_thread(self._read, lambda c: self._load(c, reservation_id))

    async def usage(self, root_task_id: str, effect: str) -> int:
        def q(conn: sqlite3.Connection) -> int:
            return conn.execute(
                "SELECT COALESCE(SUM(amount), 0) FROM reservations "
                "WHERE root_task_id = ? AND effect = ? AND state IN (?, ?, ?)",
                (root_task_id, effect, *_COUNTED_STATES),
            ).fetchone()[0]

        return await asyncio.to_thread(self._read, q)

    async def reservations(self, root_task_id: str) -> list[Reservation]:
        def q(conn: sqlite3.Connection) -> list[Reservation]:
            rows = conn.execute(
                "SELECT * FROM reservations WHERE root_task_id = ? ORDER BY created_at, rowid",
                (root_task_id,),
            ).fetchall()
            return [_row_to_reservation(r) for r in rows]

        return await asyncio.to_thread(self._read, q)

    async def audit_events(self, root_task_id: str | None = None) -> list[dict[str, Any]]:
        def q(conn: sqlite3.Connection) -> list[dict[str, Any]]:
            if root_task_id is None:
                rows = conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM audit_log WHERE root_task_id = ? ORDER BY id", (root_task_id,)
                ).fetchall()
            return [
                {**dict(r), "detail": json.loads(r["detail"])} for r in rows
            ]

        return await asyncio.to_thread(self._read, q)
