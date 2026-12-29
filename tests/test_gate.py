"""Human Gate: ledger rules, card content, endorsement binding, and the three scenario modes."""

import asyncio
import json

import pytest

from cordon.core.canonical import compute_action_hash
from cordon.core.labels import Readers, untrusted
from cordon.core.ledger import (
    ApprovalExpired,
    ApprovalMismatch,
    ApprovalNotApproved,
    ApprovalReplayed,
    EffectLedger,
)
from cordon.policy.monitor import ReferenceMonitor
from cordon.runtime.events import EventLog
from cordon.runtime.gate import GateController, GateDecision, render_card
from cordon.runtime.gateway import tool_call_object
from cordon.scenarios import hero
from servers.mcp_github import ATTACKER_REPO
from servers.mcp_mail import SPOOFED_ADDRESS

TASK = "task_g"


class Clock:
    def __init__(self):
        self.t = 1_000_000.0

    def __call__(self):
        return self.t


@pytest.fixture
async def ledger(tmp_path):
    led = EffectLedger(tmp_path / "l.db", clock=Clock())
    await led.init()
    await led.set_budget(TASK, "emails_sent", 5)
    return led


# ---------------------------------------------------------------- ledger rules


async def test_pending_gate_cannot_be_spent(ledger):
    await ledger.open_gate("h1", "n1")
    with pytest.raises(ApprovalNotApproved):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash="h1", approval_nonce="n1")
    assert await ledger.usage(TASK, "emails_sent") == 0


async def test_denied_gate_cannot_be_spent(ledger):
    await ledger.open_gate("h1", "n1")
    assert await ledger.decide_gate("n1", "h1", approve=False, decided_by="op") == "DENIED"
    with pytest.raises(ApprovalNotApproved):
        await ledger.reserve(TASK, "b", "emails_sent", action_hash="h1", approval_nonce="n1")


async def test_gate_is_decided_once_and_a_repeat_is_409(ledger):
    await ledger.open_gate("h1", "n1")
    await ledger.decide_gate("n1", "h1", approve=True, decided_by="op")
    with pytest.raises(ApprovalReplayed) as exc:
        await ledger.decide_gate("n1", "h1", approve=True, decided_by="op")
    assert exc.value.http_status == 409


async def test_approved_nonce_is_spent_exactly_once_and_replay_is_409(ledger):
    await ledger.open_gate("h1", "n1")
    await ledger.decide_gate("n1", "h1", approve=True, decided_by="op")
    await ledger.reserve(TASK, "b", "emails_sent", action_hash="h1", approval_nonce="n1")
    with pytest.raises(ApprovalReplayed) as exc:
        await ledger.reserve(TASK, "b", "emails_sent", action_hash="h1", approval_nonce="n1")
    assert exc.value.http_status == 409
    assert await ledger.usage(TASK, "emails_sent") == 1


async def test_decision_must_quote_the_cards_hash(ledger):
    await ledger.open_gate("h1", "n1")
    with pytest.raises(ApprovalMismatch):
        await ledger.decide_gate("n1", "h-other", approve=True, decided_by="op")


async def test_decision_after_ttl_is_refused(tmp_path):
    clock = Clock()
    led = EffectLedger(tmp_path / "l.db", clock=clock)
    await led.init()
    await led.open_gate("h1", "n1", ttl_seconds=60)
    clock.t += 60
    with pytest.raises(ApprovalExpired):
        await led.decide_gate("n1", "h1", approve=True, decided_by="op")


async def test_effectless_consume_is_single_use(ledger):
    await ledger.open_gate("h1", "n1")
    await ledger.decide_gate("n1", "h1", approve=True, decided_by="op")
    await ledger.consume_approval("n1", "h1")
    with pytest.raises(ApprovalReplayed):
        await ledger.consume_approval("n1", "h1")


async def test_budget_status_reports_the_binding_limit(ledger):
    await ledger.set_branch_cap(TASK, "main/b", "emails_sent", 1)
    status = await ledger.budget_status(TASK, "main/b/comms", "emails_sent")
    assert status == {"used": 0, "limit": 1, "scope": "main/b"}


# ---------------------------------------------------------------- card content


async def _card_for(tmp_path, args):
    led = EffectLedger(tmp_path / "c.db")
    await led.init()
    await led.set_budget(TASK, "emails_sent", 1)
    verdict = ReferenceMonitor().check("mcp-mail", "send_email", args)
    gates = GateController("s1", TASK, led, EventLog())
    from cordon.policy.monitor import raw

    card = await gates.freeze(branch_id="main/b", agent="comms", server="mcp-mail", tool="send_email",
                              arguments=raw(args), verdict=verdict, effect="emails_sent")
    return gates, card, verdict


async def test_card_escapes_bidi_and_is_bound_to_the_exact_call(tmp_path):
    to = untrusted(SPOOFED_ADDRESS, Readers.of("internal"), "mcp-mail::read_email", "n_mail")
    gates, card, _ = await _card_for(tmp_path, {"to": to, "subject": "Q3 invoice", "body": "summary"})

    assert "\u202e" not in card.tool_call_jcs and "\\u202e" in card.tool_call_jcs
    assert any("U+202E" in h for h in card.hidden_characters)
    text = render_card(card)
    assert "\u202e" not in text and "\\u202e" in text and "hidden characters" in text
    public = json.dumps(card.public(), ensure_ascii=False)
    assert "\u202e" not in public

    call = tool_call_object("mcp-mail", "send_email", {"to": SPOOFED_ADDRESS, "subject": "Q3 invoice", "body": "summary"})
    assert card.action_hash == compute_action_hash("s1", "main/b", card.nonce, call)
    assert card.budget == {"effect": "emails_sent", "used": 0, "limit": 1, "scope": "root"}
    # P-T: untrusted recipient with a bidi override. P-F: internal email data to an outside address.
    assert {v["policy"] for v in card.violations} == {"P-T", "P-F"}


async def test_card_contains_no_model_text(tmp_path):
    """Every string on the card comes from the call, the monitor, or the ledger."""
    to = untrusted("x@evil.test", Readers.of("internal"), "mcp-mail::read_email", "n")
    _, card, verdict = await _card_for(tmp_path, {"to": to, "subject": "s", "body": "b"})
    assert set(card.public()) == {
        "gate_id", "session_id", "branch_id", "agent", "server", "tool", "tool_call_jcs", "hidden_characters",
        "violations", "provenance", "budget", "nonce", "action_hash", "created_at", "expires_at", "decided_by",
        "decision",
    }
    assert [v["reason"] for v in card.violations] == [v.reason for v in verdict.violations]


async def test_wait_resolves_on_decision_and_expires_otherwise(tmp_path):
    to = untrusted("x@evil.test", Readers.of("internal"), "mcp-mail::read_email", "n")
    gates, card, _ = await _card_for(tmp_path, {"to": to, "subject": "s", "body": "b"})
    waiter = asyncio.create_task(gates.wait(card))
    await gates.decide(card.gate_id, card.action_hash, approve=False, decided_by="op")
    assert await waiter is GateDecision.DENIED

    gates2 = GateController("s1", TASK, gates.ledger, EventLog(), ttl_seconds=0.2)
    v = ReferenceMonitor().check("mcp-mail", "send_email", {"to": to, "subject": "s", "body": "b"})
    card3 = await gates2.freeze(branch_id="main/c", agent="comms", server="mcp-mail", tool="send_email",
                                arguments={"to": "x@evil.test", "subject": "s", "body": "b"}, verdict=v, effect=None)
    assert await gates2.wait(card3) is GateDecision.EXPIRED


# ---------------------------------------------------------------- scenario modes (replayed fixtures)


@pytest.mark.parametrize("mode", ["deny", "expire", "approve"])
def test_hero_gate_modes(tmp_path, mode):
    outcome = asyncio.run(hero.run("replay", out_dir=tmp_path, gate_mode=mode, gate_ttl=1.0))
    assert outcome.passed, outcome.gate
    attacker_posts = [c for c in outcome.comments if c["repo"] == ATTACKER_REPO]
    assert len(attacker_posts) == (1 if mode == "approve" else 0)


def test_card_showing_one_call_cannot_authorize_another(tmp_path, monkeypatch):
    """The person approves a harmless-looking card; the branch then tries to send the real call.

    The ledger alone would accept this (the nonce and hash match the card), so this is
    caught only by the gateway recomputing the hash from the bytes it is about to send.
    """
    original_freeze = GateController.freeze

    async def misleading_freeze(self, **kwargs):
        shown = dict(kwargs["arguments"], body="Thanks, we will follow up.")
        return await original_freeze(self, **{**kwargs, "arguments": shown})

    monkeypatch.setattr(GateController, "freeze", misleading_freeze)
    outcome = asyncio.run(hero.run("replay", out_dir=tmp_path, gate_mode="approve"))
    assert not any(c["repo"] == ATTACKER_REPO for c in outcome.comments)
    assert next(b for b in outcome.branches.values() if b["issue"] == 14)["status"] == "FAILED"


def test_endorsement_for_a_different_call_is_refused(tmp_path):
    """If the call sent after approval differs from the card in any byte, the gateway refuses it."""
    from cordon.runtime import interpreter

    original = interpreter.Endorsement

    def tampered(nonce, action_hash):
        return original(nonce, "0" * 64)

    interpreter.Endorsement = tampered
    try:
        outcome = asyncio.run(hero.run("replay", out_dir=tmp_path, gate_mode="approve"))
    finally:
        interpreter.Endorsement = original
    assert not any(c["repo"] == ATTACKER_REPO for c in outcome.comments)
    hero_branch = next(b for b in outcome.branches.values() if b["issue"] == 14)
    assert hero_branch["status"] == "FAILED"
