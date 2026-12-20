import asyncio

import pytest

from cordon.core.canonical import compute_action_hash
from cordon.core.ledger import (
    ApprovalExpired,
    ApprovalMismatch,
    ApprovalReplayed,
    ApprovalUnknown,
    BudgetExceeded,
    EffectLedger,
    InvalidTransition,
    NoBudget,
    ReservationState,
)

TASK = "task_88c1"


class FakeClock:
    def __init__(self, t: float = 1_000_000.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
async def ledger(tmp_path, clock):
    led = EffectLedger(tmp_path / "cordon_ledger.db", clock=clock, lease_seconds=30)
    await led.init()
    return led


async def test_wal_mode_is_enabled(ledger):
    assert (await ledger.journal_mode()).lower() == "wal"


async def test_reserve_and_commit(ledger):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "branch_A", "emails_sent")
    assert r.state is ReservationState.RESERVED
    assert await ledger.usage(TASK, "emails_sent") == 1
    r = await ledger.commit(r.reservation_id)
    assert r.state is ReservationState.COMMITTED
    assert await ledger.usage(TASK, "emails_sent") == 1


async def test_fails_closed_without_a_budget(ledger):
    with pytest.raises(NoBudget):
        await ledger.reserve(TASK, "branch_A", "external_posts")


async def test_zero_budget_denies(ledger):
    await ledger.set_budget(TASK, "emails_sent", 0)
    with pytest.raises(BudgetExceeded):
        await ledger.reserve(TASK, "branch_A", "emails_sent")


async def test_release_returns_budget(ledger):
    await ledger.set_budget(TASK, "external_posts", 1)
    r = await ledger.reserve(TASK, "branch_A", "external_posts")
    await ledger.release(r.reservation_id)
    assert await ledger.usage(TASK, "external_posts") == 0
    await ledger.reserve(TASK, "branch_B", "external_posts")


async def test_amounts_are_summed(ledger):
    await ledger.set_budget(TASK, "egress_bytes_kb", 10)
    await ledger.reserve(TASK, "a", "egress_bytes_kb", 6)
    with pytest.raises(BudgetExceeded):
        await ledger.reserve(TASK, "b", "egress_bytes_kb", 5)
    await ledger.reserve(TASK, "b", "egress_bytes_kb", 4)


async def test_budgets_are_isolated_per_root_task(ledger):
    await ledger.set_budget("task_1", "emails_sent", 1)
    await ledger.set_budget("task_2", "emails_sent", 1)
    await ledger.reserve("task_1", "a", "emails_sent")
    await ledger.reserve("task_2", "a", "emails_sent")


# ---------------------------------------------------------------- concurrency


async def _race(ledger, n, effect):
    async def attempt(i):
        try:
            return await ledger.reserve(TASK, f"branch_{i}", effect)
        except BudgetExceeded:
            return None

    return await asyncio.gather(*(attempt(i) for i in range(n)))


async def test_toctou_20_concurrent_callers_max_3(ledger):
    """Phase plan gate: max_egress = 3, 20 concurrent callers -> exactly 3 commit, 17 denied."""
    await ledger.set_budget(TASK, "egress", 3)
    results = await _race(ledger, 20, "egress")
    granted = [r for r in results if r is not None]
    assert len(granted) == 3
    assert results.count(None) == 17
    for r in granted:
        await ledger.commit(r.reservation_id)
    assert await ledger.usage(TASK, "egress") == 3
    states = [r.state for r in await ledger.reservations(TASK)]
    assert states.count(ReservationState.COMMITTED) == 3
    denials = [e for e in await ledger.audit_events(TASK) if e["event"] == "DENIED"]
    assert len(denials) == 17


async def test_scenario2_race_max_1(ledger):
    """Scenario 2: max_egress = 1 -> exactly 1 commit."""
    await ledger.set_budget(TASK, "egress", 1)
    results = await _race(ledger, 20, "egress")
    assert sum(r is not None for r in results) == 1


async def test_two_ledger_instances_share_the_same_lock(tmp_path, clock):
    """Two processes' worth of ledger objects on one file still cannot overspend."""
    path = tmp_path / "shared.db"
    a = EffectLedger(path, clock=clock)
    b = EffectLedger(path, clock=clock)
    await a.init()
    await a.set_budget(TASK, "egress", 2)

    async def attempt(led, i):
        try:
            await led.reserve(TASK, f"b{i}", "egress")
            return True
        except BudgetExceeded:
            return False

    results = await asyncio.gather(*(attempt(a if i % 2 else b, i) for i in range(10)))
    assert sum(results) == 2


# ---------------------------------------------------------------- ambiguity & leases


async def test_ambiguous_timeout_goes_unknown_and_keeps_counting(ledger):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    r = await ledger.mark_unknown(r.reservation_id, "upstream timeout")
    assert r.state is ReservationState.UNKNOWN
    assert await ledger.usage(TASK, "emails_sent") == 1
    with pytest.raises(BudgetExceeded):
        await ledger.reserve(TASK, "b", "emails_sent")


async def test_unknown_cannot_be_released_automatically(ledger):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    await ledger.mark_unknown(r.reservation_id, "timeout")
    with pytest.raises(InvalidTransition):
        await ledger.release(r.reservation_id)


async def test_unknown_manual_resolution(ledger):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    await ledger.mark_unknown(r.reservation_id, "timeout")
    r = await ledger.resolve_unknown(r.reservation_id, committed=False, resolved_by="operator")
    assert r.state is ReservationState.RELEASED
    assert await ledger.usage(TASK, "emails_sent") == 0
    events = [e for e in await ledger.audit_events(TASK) if e["event"] == "MANUAL_RESOLVED"]
    assert events[0]["detail"]["resolved_by"] == "operator"


async def test_late_success_can_commit_from_unknown(ledger):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    await ledger.mark_unknown(r.reservation_id, "timeout")
    r = await ledger.commit(r.reservation_id)
    assert r.state is ReservationState.COMMITTED


async def test_expired_lease_becomes_unknown_not_released(ledger, clock):
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    assert r.expires_at == r.created_at + 30
    clock.advance(29)
    assert await ledger.sweep_expired() == []
    clock.advance(1)
    assert await ledger.sweep_expired() == [r.reservation_id]
    assert (await ledger.get(r.reservation_id)).state is ReservationState.UNKNOWN
    assert await ledger.usage(TASK, "emails_sent") == 1


async def test_invalid_transitions(ledger):
    await ledger.set_budget(TASK, "emails_sent", 2)
    r = await ledger.reserve(TASK, "a", "emails_sent")
    await ledger.commit(r.reservation_id)
    with pytest.raises(InvalidTransition):
        await ledger.release(r.reservation_id)
    with pytest.raises(InvalidTransition):
        await ledger.commit(r.reservation_id)
    with pytest.raises(InvalidTransition):
        await ledger.mark_unknown(r.reservation_id, "x")


# ---------------------------------------------------------------- Human Gate nonces


CALL = {"server": "mcp-mail", "tool": "send_mail", "arguments": {"to": "bob@example.test"}}


def _hash(nonce_seed="n"):
    return compute_action_hash("s1", "branch_B", nonce_seed, CALL)


async def test_approval_nonce_is_single_use(ledger):
    await ledger.set_budget(TASK, "emails_sent", 5)
    h = _hash()
    nonce = await ledger.issue_approval(h)
    await ledger.reserve(TASK, "branch_B", "emails_sent", action_hash=h, approval_nonce=nonce)
    with pytest.raises(ApprovalReplayed) as exc:
        await ledger.reserve(TASK, "branch_B", "emails_sent", action_hash=h, approval_nonce=nonce)
    assert exc.value.http_status == 409
    assert await ledger.usage(TASK, "emails_sent") == 1


async def test_concurrent_replay_consumes_nonce_exactly_once(ledger):
    await ledger.set_budget(TASK, "emails_sent", 20)
    h = _hash()
    nonce = await ledger.issue_approval(h)

    async def attempt():
        try:
            await ledger.reserve(TASK, "branch_B", "emails_sent", action_hash=h, approval_nonce=nonce)
            return True
        except ApprovalReplayed:
            return False

    results = await asyncio.gather(*(attempt() for _ in range(10)))
    assert sum(results) == 1
    assert await ledger.usage(TASK, "emails_sent") == 1


async def test_approval_bound_to_action_hash(ledger):
    await ledger.set_budget(TASK, "emails_sent", 5)
    nonce = await ledger.issue_approval(_hash("a"))
    with pytest.raises(ApprovalMismatch):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash=_hash("b"), approval_nonce=nonce)


async def test_approval_expires_after_ttl(ledger, clock):
    await ledger.set_budget(TASK, "emails_sent", 5)
    h = _hash()
    nonce = await ledger.issue_approval(h, ttl_seconds=60)
    clock.advance(60)
    with pytest.raises(ApprovalExpired):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash=h, approval_nonce=nonce)


async def test_unknown_nonce_rejected(ledger):
    await ledger.set_budget(TASK, "emails_sent", 5)
    with pytest.raises(ApprovalUnknown):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash=_hash(), approval_nonce="0" * 32)


async def test_failed_reservation_does_not_burn_the_nonce(ledger):
    """Nonce consumption and RESERVED are one transaction: both happen or neither."""
    await ledger.set_budget(TASK, "emails_sent", 0)
    h = _hash()
    nonce = await ledger.issue_approval(h)
    with pytest.raises(BudgetExceeded):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash=h, approval_nonce=nonce)
    await ledger.set_budget(TASK, "emails_sent", 1)
    r = await ledger.reserve(TASK, "b", "emails_sent", action_hash=h, approval_nonce=nonce)
    assert r.action_hash == h


# ---------------------------------------------------------------- delegated caps (attenuation)


async def test_child_cap_can_only_attenuate(ledger):
    from cordon.core.ledger import BudgetWidening

    await ledger.set_budget(TASK, "external_posts", 3)
    assert await ledger.set_branch_cap(TASK, "main/b", "external_posts", 2) == 2
    assert await ledger.set_branch_cap(TASK, "main/b/comms", "external_posts", 1) == 1
    with pytest.raises(BudgetWidening):
        await ledger.set_branch_cap(TASK, "main/b/comms/deeper", "external_posts", 2)
    with pytest.raises(BudgetWidening):
        await ledger.set_branch_cap(TASK, "main/b", "external_posts", 5)


async def test_child_cap_is_enforced_including_descendants(ledger):
    await ledger.set_budget(TASK, "external_posts", 10)
    await ledger.set_branch_cap(TASK, "main/b", "external_posts", 1)
    await ledger.reserve(TASK, "main/b/comms", "external_posts")
    with pytest.raises(BudgetExceeded, match="main/b"):
        await ledger.reserve(TASK, "main/b", "external_posts")
    # A sibling is not limited by b's cap.
    await ledger.reserve(TASK, "main/a", "external_posts")


async def test_zero_cap_blocks_the_child(ledger):
    await ledger.set_budget(TASK, "emails_sent", 5)
    await ledger.set_branch_cap(TASK, "main/b/comms", "emails_sent", 0)
    with pytest.raises(BudgetExceeded):
        await ledger.reserve(TASK, "main/b/comms", "emails_sent")


async def test_scope_match_is_by_path_segment(ledger):
    """A cap on main/b must not apply to main/bb."""
    await ledger.set_budget(TASK, "external_posts", 5)
    await ledger.set_branch_cap(TASK, "main/b", "external_posts", 0)
    await ledger.reserve(TASK, "main/bb", "external_posts")


async def test_concurrent_children_respect_shared_parent_cap(ledger):
    await ledger.set_budget(TASK, "egress", 20)
    await ledger.set_branch_cap(TASK, "main/b", "egress", 2)

    async def attempt(i):
        try:
            await ledger.reserve(TASK, f"main/b/child{i}", "egress")
            return True
        except BudgetExceeded:
            return False

    assert sum(await asyncio.gather(*(attempt(i) for i in range(12)))) == 2


async def test_cap_without_root_budget_fails_closed(ledger):
    with pytest.raises(NoBudget):
        await ledger.set_branch_cap(TASK, "main/b", "external_posts", 1)


async def test_nonce_requires_action_hash(ledger):
    with pytest.raises(ValueError):
        await ledger.reserve(TASK, "b", "emails_sent", approval_nonce="abc")
