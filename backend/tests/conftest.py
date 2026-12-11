import pytest

from app import main


@pytest.fixture(autouse=True)
def instant_bots(monkeypatch):
    """Bots look ahead for up to 3 seconds in the live game; tests use the instant one-move rulebook."""
    monkeypatch.setattr(main, "BOT_THINK_SECONDS", 0)


@pytest.fixture(autouse=True)
def no_game_logs():
    """Tests never write game logs unless they ask for them."""
    from app import game_log

    game_log.disable()
    yield
    game_log.disable()
