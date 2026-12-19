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


def groq_api_key() -> str:
    load_dotenv()
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key:
        raise MissingAPIKey(
            "GROQ_API_KEY is not set. Put it in the .env file at the repository root "
            "(GROQ_API_KEY=gsk_...) or set it as an environment variable."
        )
    return key


QWEN_MODEL = "qwen/qwen3.8-27b"
PROMPT_GUARD_MODEL = "meta-llama/llama-prompt-guard-2-86m"
