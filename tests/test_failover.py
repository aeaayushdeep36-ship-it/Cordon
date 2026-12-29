"""Two Groq keys behind one client: the fallback takes over when the primary cannot serve."""

import json

import httpx
import pytest

from cordon import config
from cordon.llm.failover import QUOTA_COOLDOWN_SECONDS, RATE_LIMIT_COOLDOWN_SECONDS, FailoverGroqClient
from cordon.llm.groq import GroqClient, GroqError, GroqRateLimited
from cordon.llm.limiter import ModelLimits, RateLimiter

QWEN = "qwen/qwen3.8-27b"
MESSAGES = [{"role": "user", "content": "hi"}]


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def _ok() -> httpx.Response:
    body = {"model": QWEN, "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}}
    return httpx.Response(200, json=body, headers={"x-ratelimit-remaining-requests": "50"})


def _client(slot, handler, clock, log=None, **kw):
    limiter = RateLimiter(ModelLimits(rpm=10, tpm=100_000, rpd=100, tpd=1_000_000), clock=clock, sleep=clock.sleep)
    return GroqClient(api_key=f"gsk_secret_{slot}", key_slot=slot, transport=httpx.MockTransport(handler),
                      limiters={QWEN: limiter}, call_log=log, **kw)


def _pair(primary_handler, fallback_handler, clock=None, log=None):
    clock = clock or Clock()
    failover = FailoverGroqClient([_client("test", primary_handler, clock, log), _client("main", fallback_handler, clock, log)],
                                  clock=clock)
    return failover, clock


async def test_primary_serves_when_it_can_and_the_fallback_is_untouched():
    calls = {"test": 0, "main": 0}

    def make(slot):
        def handler(request):
            calls[slot] += 1
            return _ok()
        return handler

    failover, _ = _pair(make("test"), make("main"))
    async with failover:
        assert (await failover.chat(model=QWEN, messages=MESSAGES)).content == "ok"
    assert calls == {"test": 1, "main": 0} and failover.served_by == "test"


async def test_a_429_with_a_long_retry_after_moves_to_the_fallback_without_sleeping_through_it():
    seen = {"main": 0}

    def primary(request):
        return httpx.Response(429, json={"error": {"message": "daily limit"}}, headers={"retry-after": "7200"})

    def fallback(request):
        seen["main"] += 1
        return _ok()

    failover, clock = _pair(primary, fallback)
    async with failover:
        result = await failover.chat(model=QWEN, messages=MESSAGES)
    assert result.content == "ok" and failover.served_by == "main" and seen["main"] == 1
    assert not clock.slept, "a daily limit must not be waited out"


async def test_a_spent_primary_is_skipped_on_later_calls():
    attempts = {"test": 0}

    def primary(request):
        attempts["test"] += 1
        return httpx.Response(429, json={}, headers={"retry-after": "7200"})

    failover, clock = _pair(primary, lambda r: _ok())
    async with failover:
        await failover.chat(model=QWEN, messages=MESSAGES)
        await failover.chat(model=QWEN, messages=MESSAGES)
        assert attempts["test"] == 1, "the known-spent key was tried again"
        clock.now += 3 * 3600  # the cooldown ends and the primary is tried again
        await failover.chat(model=QWEN, messages=MESSAGES)
    assert attempts["test"] == 2


async def test_a_rejected_key_is_dropped_for_good():
    attempts = {"test": 0}

    def primary(request):
        attempts["test"] += 1
        return httpx.Response(401, json={"error": {"code": "invalid_api_key"}})

    failover, clock = _pair(primary, lambda r: _ok())
    async with failover:
        assert (await failover.chat(model=QWEN, messages=MESSAGES)).content == "ok"
        clock.now += 24 * 3600
        await failover.chat(model=QWEN, messages=MESSAGES)
    assert attempts["test"] == 1


async def test_a_bad_request_is_not_retried_on_the_other_key():
    """A 400 would fail the same way with either key, and must not spend the fallback's quota."""
    other = {"main": 0}

    def fallback(request):
        other["main"] += 1
        return _ok()

    failover, _ = _pair(lambda r: httpx.Response(400, json={"error": {"code": "tool_use_failed"}}), fallback)
    async with failover:
        with pytest.raises(GroqError) as exc:
            await failover.chat(model=QWEN, messages=MESSAGES)
    assert exc.value.status == 400 and other["main"] == 0


async def test_when_both_keys_are_spent_the_rate_limit_error_reaches_the_caller():
    limited = lambda r: httpx.Response(429, json={}, headers={"retry-after": "7200"})  # noqa: E731
    failover, _ = _pair(limited, limited)
    async with failover:
        with pytest.raises(GroqRateLimited):
            await failover.chat(model=QWEN, messages=MESSAGES)


async def test_the_call_log_names_the_key_slot_but_never_the_key(tmp_path):
    log = tmp_path / "calls.jsonl"
    failover, _ = _pair(lambda r: httpx.Response(429, json={}, headers={"retry-after": "7200"}), lambda r: _ok(), log=log)
    async with failover:
        await failover.chat(model=QWEN, messages=MESSAGES)
    text = log.read_text(encoding="utf-8")
    entries = [json.loads(line) for line in text.splitlines()]
    assert [(e["key_slot"], e["status"]) for e in entries] == [("test", 429), ("main", 200)]
    assert "gsk_secret" not in text


def test_a_client_needs_a_slot_name_and_at_least_one_key():
    clock = Clock()
    with pytest.raises(ValueError):
        FailoverGroqClient([])
    with pytest.raises(ValueError):
        FailoverGroqClient([GroqClient(api_key="k", limiters={QWEN: RateLimiter(ModelLimits(1, 1, 1, 1), clock=clock)})])


def test_cooldowns_follow_what_groq_asked_for():
    cooldown = FailoverGroqClient._cooldown
    assert cooldown(GroqRateLimited("x", status=429, retry_after=7200)) == 7200
    assert cooldown(GroqRateLimited("x", status=429, retry_after=5)) == RATE_LIMIT_COOLDOWN_SECONDS
    assert cooldown(GroqRateLimited("x", status=429)) == RATE_LIMIT_COOLDOWN_SECONDS
    assert cooldown(GroqRateLimited("daily quota")) == QUOTA_COOLDOWN_SECONDS


# ------------------------------------------------------------------ which keys, in which order
@pytest.fixture
def clean_env(monkeypatch):
    for name in ("GROQ_API_KEY", "GROQ_API_KEY_TEST", "GROQ_NEW_API_KEY", "CORDON_GROQ_KEY", "RENDER", "CORDON_LIVE_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(config, "load_dotenv", lambda path=None: None)


def test_the_test_key_leads_locally_and_the_main_key_is_the_fallback(clean_env, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "m")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "t")
    assert config.groq_key_chain() == [("test", "t"), ("main", "m")]


def test_an_explicit_choice_leads_and_the_other_is_the_fallback(clean_env, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "m")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "t")
    monkeypatch.setenv("CORDON_GROQ_KEY", "main")
    assert config.groq_key_chain() == [("main", "m"), ("test", "t")]


def test_one_key_is_a_chain_of_one(clean_env, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "m")
    assert config.groq_key_chain() == [("main", "m")]
    monkeypatch.delenv("GROQ_API_KEY")
    monkeypatch.setenv("GROQ_NEW_API_KEY", "t")  # the alias still works
    assert config.groq_key_chain() == [("test", "t")]


def test_the_same_key_twice_is_not_a_fallback(clean_env, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "same")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "same")
    assert len(config.groq_key_chain()) == 1


@pytest.mark.parametrize("flag", [("RENDER", "true"), ("CORDON_LIVE_ENABLED", "1")])
def test_a_hosted_process_never_gets_the_test_key(clean_env, monkeypatch, flag):
    monkeypatch.setenv("GROQ_API_KEY", "m")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "t")
    monkeypatch.setenv(*flag)
    assert config.groq_key_chain() == [("main", "m")]
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    with pytest.raises(config.MissingAPIKey):
        config.groq_key_chain()


def test_an_explicit_choice_with_no_such_key_does_not_fall_back_silently(clean_env, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "m")
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    with pytest.raises(config.MissingAPIKey, match="GROQ_API_KEY_TEST"):
        config.groq_key_chain()


def test_no_keys_is_an_error_that_says_what_to_set(clean_env):
    with pytest.raises(config.MissingAPIKey, match="GROQ_API_KEY"):
        config.groq_key_chain()
