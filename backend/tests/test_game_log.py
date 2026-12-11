import json
import random

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app import game_log
from app.game import bots
from scripts import analyze_log


@pytest.fixture
def client(monkeypatch):
    for task in main.turn_tasks.values():
        task.cancel()
    main.turn_tasks.clear()
    main.games.clear()
    main.connections.clear()
    monkeypatch.setattr(main, "schedule_turn", lambda game_id: None)
    monkeypatch.setattr(main, "choose_starting_player_index", lambda count: 0)
    with TestClient(main.app) as test_client:
        yield test_client


def play_logged_game(client, tmp_path, moves=30, layout="square"):
    game_log.enable(tmp_path)
    room = client.post("/games", json={"settings": {
        "lobbyMode": True, "boardLayout": layout, "playerCount": 3, "moveTimeLimitSeconds": None,
    }}).json()
    host = client.post(f'/games/{room["gameId"]}/join', json={"adminToken": room["adminToken"]}).json()
    for _ in range(2):
        client.post(f'/games/{room["gameId"]}/bots', json=host)
    assert client.post(f'/games/{room["gameId"]}/start', json=host).status_code == 200
    game = main.games[room["gameId"]]
    rng = random.Random(5)
    for _ in range(moves):
        if game["status"] != "playing":
            break
        player = game["players"][game["currentTurnIndex"]]
        if player["isBot"]:
            move = main.choose_bot_move(game, player, rng)
            info = {"path": "test"}
        else:
            move = main.choose_automatic_move(game, player, rng)
            info = None
        if move is None:
            player["isOutOfMoves"] = True
            main.refresh_out_of_moves(game)
            main.advance_turn(game)
            continue
        main.apply_move(game, player, move["pieceName"], move["cells"], source="bot" if info else "human", info=info)
    return game


def read_log(tmp_path):
    files = list(tmp_path.glob("*.jsonl"))
    assert len(files) == 1
    return [json.loads(line) for line in files[0].read_text().splitlines()], files[0]


def test_a_game_writes_a_header_and_one_line_per_move(client, tmp_path):
    game = play_logged_game(client, tmp_path)
    records, _ = read_log(tmp_path)
    assert records[0]["type"] == "game"
    assert records[0]["playerCount"] == 3
    moves = [r for r in records if r["type"] == "move"]
    assert len(moves) == len(game["moveHistory"])
    assert [m["n"] for m in moves] == list(range(1, len(moves) + 1))
    assert any(m.get("bot") == {"path": "test"} for m in moves)
    assert {m["source"] for m in moves} >= {"bot", "human"}


def test_logged_positions_rebuild_into_the_state_the_bot_sees(client, tmp_path):
    game = play_logged_game(client, tmp_path, moves=24)
    records, path = read_log(tmp_path)
    header = records[0]
    moves = [r for r in records if r["type"] == "move"]
    last = moves[-1]
    # the last logged position is the one before the last move; rebuild it and compare with a live replay
    state = analyze_log.state_from_record(header, last)
    assert state.turn == last["mover"]
    live = bots.state_from_game(game, {p["id"]: main.placed_connector_ids(p) for p in game["players"]})
    # undo the last move on the live state by comparing occupancy: live minus last move's cells == logged
    stride = state.geo.stride
    last_mask = 0
    for row, col in last["cells"]:
        last_mask |= 1 << (row * stride + col)
    assert state.occ == live.occ & ~last_mask
    for logged, current in zip(state.players, live.players):
        assert logged.score <= current.score
    # a rebuilt position offers the same legal moves as the live engine did, including the played one
    assert analyze_log.played_move(state, last) in {
        (piece[0], mask) for piece, mask in bots.generate_moves(state, last["mover"])
    }


def test_analyzer_runs_on_a_log(client, tmp_path, capsys):
    play_logged_game(client, tmp_path, moves=12)
    _, path = read_log(tmp_path)
    analyze_log.analyze(path)
    output = capsys.readouterr().out
    assert "rulebook" in output
    assert "human moves:" in output


def test_logging_can_be_switched_off(client, tmp_path):
    game_log.disable()
    room = client.post("/games", json={"settings": {"lobbyMode": True, "playerCount": 2}}).json()
    host = client.post(f'/games/{room["gameId"]}/join', json={"adminToken": room["adminToken"]}).json()
    client.post(f'/games/{room["gameId"]}/bots', json=host)
    client.post(f'/games/{room["gameId"]}/start', json=host)
    game = main.games[room["gameId"]]
    player = game["players"][game["currentTurnIndex"]]
    move = main.choose_automatic_move(game, player, random.Random(1))
    main.apply_move(game, player, move["pieceName"], move["cells"])
    assert list(tmp_path.glob("*")) == []


def test_a_broken_log_folder_never_stops_a_move(client, tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("x")
    game_log.enable(blocker / "inside")  # cannot be created
    room = client.post("/games", json={"settings": {"lobbyMode": True, "playerCount": 2}}).json()
    host = client.post(f'/games/{room["gameId"]}/join', json={"adminToken": room["adminToken"]}).json()
    client.post(f'/games/{room["gameId"]}/bots', json=host)
    client.post(f'/games/{room["gameId"]}/start', json=host)
    game = main.games[room["gameId"]]
    player = game["players"][game["currentTurnIndex"]]
    move = main.choose_automatic_move(game, player, random.Random(1))
    main.apply_move(game, player, move["pieceName"], move["cells"])
    assert game["moveHistory"]
