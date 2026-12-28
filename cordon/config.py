"""Settings from environment variables, with an optional local ``.env`` file.

Real environment variables win over ``.env``. Secrets are read here and never
logged.
"""

from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


class MissingAPIKey(RuntimeError):
    pass


def load_dotenv(path: str | Path | None = None) -> None:
    """Load KEY=VALUE lines into ``os.environ`` without overriding existing values."""
    path = Path(path) if path else REPO_ROOT / ".env"
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


def groq_key_slot() -> str:
    """Which key live runs use: ``main`` (GROQ_API_KEY) or ``test`` (GROQ_API_KEY_TEST).

    The test key is for local testing and benchmark recording only. Select it with
    ``CORDON_GROQ_KEY=test``. It is refused on a deployment (Render sets ``RENDER``),
    so the hosted backend only ever uses GROQ_API_KEY.
    """
    load_dotenv()
    slot = os.environ.get("CORDON_GROQ_KEY", "main").strip().lower() or "main"
    if slot not in ("main", "test"):
        raise MissingAPIKey(f"CORDON_GROQ_KEY must be 'main' or 'test', not {slot!r}")
    # Any sign of a hosted backend refuses the test key: Render sets RENDER, and a process that serves
    # public live runs sets CORDON_LIVE_ENABLED. A platform we did not think of still has that flag.
    if slot == "test" and (os.environ.get("RENDER") or os.environ.get("CORDON_LIVE_ENABLED") == "1"):
        raise MissingAPIKey("the test Groq key is for local runs only; deployments use GROQ_API_KEY")
    return slot


def groq_api_key() -> str:
    slot = groq_key_slot()
    name = "GROQ_API_KEY_TEST" if slot == "test" else "GROQ_API_KEY"
    key = os.environ.get(name, "").strip()
    if not key and slot == "test":
        key = os.environ.get("GROQ_NEW_API_KEY", "").strip()  # accepted alias for the test key
    if not key:
        raise MissingAPIKey(
            f"{name} is not set. Put it in the .env file at the repository root "
            f"({name}=gsk_...) or set it as an environment variable."
        )
    return key


def _is_hosted() -> bool:
    """True in a deployment: Render sets RENDER, a process serving public live runs sets CORDON_LIVE_ENABLED."""
    return bool(os.environ.get("RENDER")) or os.environ.get("CORDON_LIVE_ENABLED") == "1"


def _key_in_env(slot: str) -> str:
    if slot == "main":
        return os.environ.get("GROQ_API_KEY", "").strip()
    return (os.environ.get("GROQ_API_KEY_TEST") or os.environ.get("GROQ_NEW_API_KEY") or "").strip()


def groq_key_chain() -> list[tuple[str, str]]:
    """Every Groq key this process may use, as ``(slot, key)``, primary first.

    The second key is a fallback: ``FailoverGroqClient`` moves to it when the first runs out of quota or
    is rejected. Which key leads is ``CORDON_GROQ_KEY`` (``main`` or ``test``); unset, the test key leads
    when one is configured, so benchmark and test runs spend it and leave the main key's quota to the
    deployed demo. A hosted process only ever gets the main key, as ``groq_key_slot`` enforces.
    """
    load_dotenv()
    if os.environ.get("CORDON_GROQ_KEY", "").strip():
        primary = groq_key_slot()  # validates the value and refuses the test key when hosted
        if not _key_in_env(primary):
            # An explicit choice is never replaced silently by the other key.
            groq_api_key()  # raises MissingAPIKey naming the variable that is missing
    else:
        primary = "test" if _key_in_env("test") and not _is_hosted() else "main"
    other = "main" if primary == "test" else "test"
    chain = [(primary, _key_in_env(primary))]
    if not (other == "test" and _is_hosted()):
        chain.append((other, _key_in_env(other)))
    present = [(slot, key) for slot, key in chain if key]
    if not present:
        raise MissingAPIKey(
            "no Groq key is set. Put GROQ_API_KEY (and optionally GROQ_API_KEY_TEST, used first for "
            "local runs) in the .env file at the repository root, or set them as environment variables."
        )
    if len({key for _, key in present}) < len(present):
        present = present[:1]  # the same key twice is one key, not a fallback
    return present


QWEN_MODEL = "qwen/qwen3.8-27b"
PROMPT_GUARD_MODEL = "meta-llama/llama-prompt-guard-2-86m"
