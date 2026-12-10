import pytest

from app import main


@pytest.fixture(autouse=True)
def instant_bots(monkeypatch):
    """Bots look ahead for up to 3 seconds in the live game; tests use the instant one-move rulebook."""
    monkeypatch.setattr(main, "BOT_THINK_SECONDS", 0)
