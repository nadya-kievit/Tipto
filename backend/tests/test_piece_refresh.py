from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

import app.main as main
from app.game.pieces import ALL_PIECES


@pytest.fixture
def match(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(main, "schedule_turn", lambda game_id: None)
    monkeypatch.setattr(main, "choose_starting_player_index", lambda count: 0)
    main.games.clear()
    main.connections.clear()
    with TestClient(main.app) as client:
        room = client.post("/games", json={"settings": {"playerCount": 2}}).json()
        credentials = [client.post(f'/games/{room["gameId"]}/join', json={"color": color}).json()
                       for color in ["Blue", "Red"]]
        game = main.games[room["gameId"]]
        player = game["players"][0]
        # Set up the last piece of an inventory; the board still has room to grow.
        for piece in player["pieces"]:
            piece["placed"] = piece["name"] != "I1"
            piece.pop("ability", None)
        player["pieces"][1]["ability"] = "connector"
        player["pieces"][2]["ability"] = "scout"
        last = next(piece for piece in player["pieces"] if piece["name"] == "I1")
        cells = next(main.valid_placements_for_piece(game, player, last), None)
        if cells is None:
            start = player["startPosition"]
            game["board"].place_piece([start], player["id"], player["color"], "p1-seed")
            cells = next(main.valid_placements_for_piece(game, player, last))
        yield client, game, player, credentials, cells
    main.games.clear()
    main.connections.clear()


def test_last_piece_refreshes_inventory_and_preserves_score_and_board(match):
    _, game, player, _, cells = match
    old_assignments = {piece["ability"]: piece["name"] for piece in player["pieces"] if piece.get("ability")}
    before = deepcopy(game["board"].grid)
    score = main.player_block_count(player) + 1
    main.apply_move(game, player, "I1", cells)
    assert player["completedSets"] == 1
    assert len(player["pieces"]) == len(ALL_PIECES)
    assert all(not piece["placed"] for piece in player["pieces"])
    new_assignments = {piece["ability"]: piece["name"] for piece in player["pieces"] if piece.get("ability")}
    assert set(new_assignments) == {"scout", "connector"}
    assert all(new_assignments[ability] != old_assignments[ability] for ability in old_assignments)
    assert main.player_block_count(player) == score
    assert main.make_leaderboard(game)[0]["blocksPlaced"] == score
    assert not player["isOutOfMoves"]
    assert game["status"] == "playing"
    assert main.can_player_move(game, player)
    assert "pieces refreshed (set 2)" in game["notice"]
    for row_index, row in enumerate(before):
        for col, cell in enumerate(row):
            if cell["occupied"]:
                assert game["board"].grid[row_index][col] == cell


def test_old_connectors_keep_their_edges_and_reused_shapes_get_unique_ids(match):
    _, game, player, _, cells = match
    connector = next(piece for piece in player["pieces"] if piece.get("ability") == "connector")
    old_id = main.board_piece_id(player, connector["name"])
    main.apply_move(game, player, "I1", cells)
    assert old_id in main.placed_connector_ids(player)
    assert main.board_piece_id(player, connector["name"]) != old_id
    # A refreshed inventory is not the player's first move.
    assert main.has_placed_piece(player)
    last_id = game["board"].grid[cells[0]["row"]][cells[0]["col"]]["pieceId"]
    assert last_id == "p1-I1"
    assert main.board_piece_id(player, "I1") == "p1-I1-set2"
    public = main.public_player(player)
    assert public["placedAbilities"][old_id] == "connector"
    assert not any(piece.get("ability") for piece in public["pieces"])


def test_refresh_is_broadcast_to_owner_and_other_players(match):
    client, game, player, credentials, cells = match
    path = f'/games/{game["gameId"]}/ws'
    first, second = credentials
    with client.websocket_connect(f'{path}?playerId={first["playerId"]}&token={first["playerToken"]}') as owner:
        owner.receive_json()
        with client.websocket_connect(f'{path}?playerId={second["playerId"]}&token={second["playerToken"]}') as other:
            other.receive_json()
            owner.receive_json()  # Presence update from the second connection.
            owner.send_json({"type": "place_piece", "pieceName": "I1", "cells": cells})
            own_state = owner.receive_json()["game"]
            other_state = other.receive_json()["game"]
            assert own_state["notice"] == other_state["notice"]
            assert "pieces refreshed (set 2)" in own_state["notice"]
            own_player = next(p for p in own_state["players"] if p["id"] == player["id"])
            other_player = next(p for p in other_state["players"] if p["id"] == player["id"])
            assert sum(bool(p.get("ability")) for p in own_player["pieces"]) == 2
            assert all(not p.get("ability") for p in other_player["pieces"])


@pytest.mark.parametrize("source", ["bot", "timeout"])
def test_automatic_last_piece_also_refreshes_and_notifies(match, monkeypatch, source):
    _, game, player, _, cells = match
    player["isBot"] = source == "bot"
    monkeypatch.setattr(main, "choose_automatic_move", lambda *args: {"pieceName": "I1", "cells": cells})
    main.apply_automatic_turn(game, player["id"], game["turnNumber"], source)
    assert player["completedSets"] == 1
    assert all(not piece["placed"] for piece in player["pieces"])
    assert "pieces refreshed (set 2)" in game["notice"]


def test_refreshed_player_still_runs_out_when_board_is_full(match):
    _, game, player, _, cells = match
    for row in game["board"].grid:
        for cell in row:
            cell.update(occupied=True, player="blocked")
    main.apply_move(game, player, "I1", cells)
    assert player["completedSets"] == 1
    assert player["isOutOfMoves"]
    assert game["status"] == "finished"
    assert "pieces refreshed" in game["notice"]


def test_rematch_clears_refresh_history(match):
    _, game, player, _, cells = match
    main.apply_move(game, player, "I1", cells)
    lobby = main.make_rematch_lobby(game, "next-room")
    fresh = lobby["players"][0]
    assert not main.has_placed_piece(fresh)
    assert main.player_block_count(fresh) == 0
    assert main.placed_abilities(fresh) == {}
    assert main.board_piece_id(fresh, "I1") == "p1-I1"


def test_multiple_refreshes_accumulate_score_and_keep_all_old_specials(match):
    _, game, player, _, cells = match
    main.apply_move(game, player, "I1", cells)
    first_score = main.player_block_count(player)
    old_abilities = main.placed_abilities(player)
    for piece in player["pieces"]:
        piece["placed"] = piece["name"] != "I1"
    second_abilities = main.placed_abilities(player)
    expected = first_score + sum(len(piece.cells) for piece in ALL_PIECES)
    last_piece = next(piece for piece in player["pieces"] if piece["name"] == "I1")
    next_cells = next(main.valid_placements_for_piece(game, player, last_piece))
    main.apply_move(game, player, "I1", next_cells)
    assert player["completedSets"] == 2
    assert main.player_block_count(player) == expected
    assert main.placed_abilities(player).items() >= old_abilities.items()
    assert main.placed_abilities(player).items() >= second_abilities.items()
    assert "pieces refreshed (set 3)" in game["notice"]
    assert game["board"].grid[next_cells[0]["row"]][next_cells[0]["col"]]["pieceId"] == "p1-I1-set2"
