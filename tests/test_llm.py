import json

import httpx
import pytest

from cordon.config import MissingAPIKey, groq_api_key, load_dotenv
from cordon.llm.groq import GroqClient, GroqError, GroqRateLimited, estimate_tokens
from cordon.llm.limiter import (
    DailyQuotaExhausted,
    ModelLimits,
    RateLimiter,
    RequestTooLarge,
    parse_reset,
)

QWEN = "qwen/qwen3.8-27b"


class Clock:
    """Fake monotonic + wall clock whose sleep advances time instantly."""

    def __init__(self, wall: float = 1_798_000_000.0) -> None:  # 2026-12-23 UTC
        self.mono = 1000.0
        self.wall = wall
        self.slept: list[float] = []

    def monotonic(self) -> float:
        return self.mono

    def time(self) -> float:
        return self.wall

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.mono += seconds
        self.wall += seconds


def limiter(clock: Clock, **overrides) -> RateLimiter:
    limits = dict(rpm=10, rpd=100, tpm=8000, tpd=200_000)
    limits.update(overrides)
    return RateLimiter(ModelLimits(**limits), clock=clock.monotonic, wall_clock=clock.time, sleep=clock.sleep)


# ---------------------------------------------------------------- limiter


@pytest.mark.parametrize(
    "text,seconds",
    [("2m59.56s", 179.56), ("7.66s", 7.66), ("1h2m", 3720), ("250ms", 0.25), ("2", 2.0), ("", None), ("soon", None)],
)
def test_parse_reset(text, seconds):
    result = parse_reset(text)
    assert result == pytest.approx(seconds) if seconds is not None else result is None


async def test_tokens_per_minute_cap_forces_a_wait():
    c = Clock()
    lim = limiter(c)
    await lim.acquire(3000)
    await lim.acquire(3000)
    assert c.slept == []
    await lim.acquire(3000)  # 9000 > 8000: must wait for the first to age out
    assert sum(c.slept) == pytest.approx(60.0)


async def test_requests_per_minute_cap_forces_a_wait():
    c = Clock()
    lim = limiter(c)
    for _ in range(10):
        await lim.acquire(10)
    assert c.slept == []
    await lim.acquire(10)
    assert sum(c.slept) == pytest.approx(60.0)


async def test_settle_frees_tokens_when_actual_is_lower():
    c = Clock()
    lim = limiter(c)
    t1 = await lim.acquire(5000)
    lim.settle(t1, 1000)
    await lim.acquire(5000)  # 1000 + 5000 fits
    assert c.slept == []
    assert lim.remaining_today() == (98, 200_000 - 6000)


async def test_daily_request_cap_raises_instead_of_waiting():
    c = Clock()
    lim = limiter(c, rpd=3)
    for _ in range(3):
        await lim.acquire(10)
    with pytest.raises(DailyQuotaExhausted):
        await lim.acquire(10)


async def test_daily_token_cap_raises():
    c = Clock()
    lim = limiter(c, tpd=5000)
    await lim.acquire(4000)
    with pytest.raises(DailyQuotaExhausted):
        await lim.acquire(2000)


async def test_daily_counter_resets_at_utc_midnight():
    c = Clock()
    lim = limiter(c, rpd=1)
    await lim.acquire(10)
    c.wall += 86_400
    c.mono += 86_400
    await lim.acquire(10)


async def test_single_call_larger_than_tpm_is_rejected():
    with pytest.raises(RequestTooLarge):
        await limiter(Clock()).acquire(8001)


async def test_headers_reporting_zero_requests_left_stop_today():
    c = Clock()
    lim = limiter(c)
    lim.observe_headers({"x-ratelimit-remaining-requests": "0"})
    with pytest.raises(DailyQuotaExhausted):
        await lim.acquire(10)


async def test_headers_reporting_zero_tokens_block_until_reset():
    c = Clock()
    lim = limiter(c)
    lim.observe_headers({"x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "7.5s"})
    await lim.acquire(10)
    assert sum(c.slept) == pytest.approx(7.5)


# ---------------------------------------------------------------- client


def _ok(model=QWEN, total=120, headers=None):
    body = {
        "id": "chatcmpl-1",
        "model": model,
        "system_fingerprint": "fp_test",
        "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": total},
    }
    return httpx.Response(200, json=body, headers=headers or {"x-ratelimit-remaining-requests": "99"})


def _client(handler, clock: Clock, tmp_path=None, **kw) -> GroqClient:
    return GroqClient(
        api_key="gsk_test_secret_value",
        transport=httpx.MockTransport(handler),
        limiters={QWEN: limiter(clock)},
        call_log=(tmp_path / "calls.jsonl") if tmp_path else None,
        **kw,
    )


async def test_chat_sends_auth_and_body_and_logs_without_the_key(tmp_path):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["auth"] = request.headers["authorization"]
        seen["body"] = json.loads(request.content)
        return _ok()

    async with _client(handler, Clock(), tmp_path) as client:
        result = await client.chat(
            model=QWEN, messages=[{"role": "user", "content": "hi"}],
            temperature=0.2, seed=7, reasoning_effort="none", tools=None,
        )

    assert seen["auth"] == "Bearer gsk_test_secret_value"
    assert seen["body"]["seed"] == 7 and seen["body"]["reasoning_effort"] == "none"
    assert "tools" not in seen["body"]  # None-valued params are dropped
    assert result.content == "ok"
    assert result.system_fingerprint == "fp_test"
    assert result.total_tokens == 120

    log = (tmp_path / "calls.jsonl").read_text(encoding="utf-8")
    assert "gsk_test_secret_value" not in log
    entry = json.loads(log.splitlines()[0])
    assert entry["model"] == QWEN and entry["system_fingerprint"] == "fp_test"


async def test_settles_on_prompt_tokens_when_total_is_reported_as_zero():
    """Prompt Guard returns total_tokens=0 with nonzero prompt_tokens."""

    def handler(request):
        resp = _ok()
        body = json.loads(resp.content)
        body["usage"] = {"prompt_tokens": 35, "completion_tokens": 0, "total_tokens": 0}
        return httpx.Response(200, json=body)

    clock = Clock()
    client = _client(handler, clock)
    async with client:
        await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}], max_completion_tokens=16)
    assert client.limiters[QWEN].remaining_today()[1] == 200_000 - 35


async def test_429_honours_retry_after_then_succeeds():
    calls = []

    def handler(request):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, json={"error": {"message": "slow down"}}, headers={"retry-after": "3"})
        return _ok()

    clock = Clock()
    async with _client(handler, clock) as client:
        result = await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])
    assert result.content == "ok"
    assert len(calls) == 2
    assert sum(clock.slept) == pytest.approx(3.0)


async def test_transport_error_is_retried():
    """Observed live: 'Server disconnected without sending a response.'"""
    calls = []

    def handler(request):
        calls.append(1)
        if len(calls) == 1:
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.")
        return _ok()

    async with _client(handler, Clock()) as client:
        result = await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])
    assert result.content == "ok" and len(calls) == 2


async def test_persistent_transport_error_raises():
    def handler(request):
        raise httpx.ConnectError("down")

    async with _client(handler, Clock(), max_retries=1) as client:
        with pytest.raises(GroqError, match="request to Groq failed"):
            await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])


async def test_output_tokens_per_minute_cap_forces_a_wait():
    c = Clock()
    lim = limiter(c, otpm=1000)
    await lim.acquire(100, output_tokens=900)
    await lim.acquire(100, output_tokens=900)
    assert sum(c.slept) == pytest.approx(60.0)
    with pytest.raises(RequestTooLarge):
        await lim.acquire(100, output_tokens=1001)


async def test_persistent_429_raises_rate_limited():
    def handler(request):
        return httpx.Response(429, json={}, headers={"retry-after": "1"})

    async with _client(handler, Clock(), max_retries=1) as client:
        with pytest.raises(GroqRateLimited):
            await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])


async def test_daily_exhaustion_from_headers_stops_the_next_call():
    def handler(request):
        return _ok(headers={"x-ratelimit-remaining-requests": "0"})

    async with _client(handler, Clock()) as client:
        await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])
        with pytest.raises(GroqRateLimited):
            await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])


async def test_http_error_is_raised_with_body():
    def handler(request):
        return httpx.Response(400, json={"error": {"message": "bad reasoning_format"}})

    async with _client(handler, Clock()) as client:
        with pytest.raises(GroqError) as exc:
            await client.chat(model=QWEN, messages=[{"role": "user", "content": "hi"}])
    assert exc.value.status == 400
    assert exc.value.body["error"]["message"] == "bad reasoning_format"


async def test_unknown_model_is_refused():
    async with _client(lambda r: _ok(), Clock()) as client:
        with pytest.raises(GroqError, match="no rate limiter"):
            await client.chat(model="some/other-model", messages=[])


def test_estimate_includes_output_budget():
    body = {"model": QWEN, "messages": [{"role": "user", "content": "x" * 300}], "max_completion_tokens": 500}
    assert estimate_tokens(body) > 600


def test_empty_key_is_refused():
    with pytest.raises(ValueError):
        GroqClient(api_key="")


# ---------------------------------------------------------------- config


def test_load_dotenv_does_not_override_real_env(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text('# comment\nGROQ_API_KEY="gsk_from_file"\nexport OTHER=1\n', encoding="utf-8")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("OTHER", raising=False)
    load_dotenv(env)
    import os

    assert os.environ["GROQ_API_KEY"] == "gsk_from_file"
    assert os.environ["OTHER"] == "1"
    monkeypatch.setenv("GROQ_API_KEY", "gsk_real_env")
    load_dotenv(env)
    assert os.environ["GROQ_API_KEY"] == "gsk_real_env"


def test_missing_key_gives_a_helpful_error(monkeypatch, tmp_path):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.setattr("cordon.config.REPO_ROOT", tmp_path)
    with pytest.raises(MissingAPIKey, match=r"\.env"):
        groq_api_key()
