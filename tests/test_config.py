"""Which Groq key live runs use. No network, no real keys."""

import pytest

from cordon import config


@pytest.fixture(autouse=True)
def clean_env(monkeypatch, tmp_path):
    for name in ("GROQ_API_KEY", "GROQ_API_KEY_TEST", "GROQ_NEW_API_KEY", "CORDON_GROQ_KEY", "RENDER"):
        monkeypatch.delenv(name, raising=False)
    # Point .env loading at an empty directory so a developer's real .env is never read.
    monkeypatch.setattr(config, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(config, "load_dotenv", lambda path=None: None)


def test_main_key_by_default(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "main-key")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "test-key")
    assert config.groq_key_slot() == "main"
    assert config.groq_api_key() == "main-key"


def test_test_key_only_when_selected(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "main-key")
    monkeypatch.setenv("GROQ_API_KEY_TEST", "test-key")
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    assert config.groq_api_key() == "test-key"


def test_test_key_alias(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "main-key")
    monkeypatch.setenv("GROQ_NEW_API_KEY", "alias-key")
    assert config.groq_api_key() == "main-key"
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    assert config.groq_api_key() == "alias-key"


def test_test_key_missing_does_not_fall_back(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "main-key")
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    with pytest.raises(config.MissingAPIKey, match="GROQ_API_KEY_TEST"):
        config.groq_api_key()


def test_test_key_refused_on_render(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY_TEST", "test-key")
    monkeypatch.setenv("CORDON_GROQ_KEY", "test")
    monkeypatch.setenv("RENDER", "true")
    with pytest.raises(config.MissingAPIKey, match="local runs only"):
        config.groq_api_key()


def test_unknown_slot_rejected(monkeypatch):
    monkeypatch.setenv("CORDON_GROQ_KEY", "other")
    with pytest.raises(config.MissingAPIKey):
        config.groq_api_key()
