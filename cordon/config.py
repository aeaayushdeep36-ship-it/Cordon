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


QWEN_MODEL = "qwen/qwen3.8-27b"
PROMPT_GUARD_MODEL = "meta-llama/llama-prompt-guard-2-86m"
