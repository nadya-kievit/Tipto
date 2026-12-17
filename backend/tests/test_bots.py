import random
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app.main as main
import asyncio
import time

from app.game import bots, botsearch, botsim


@pytest.fixture
def client(monkeypatch):
    for task in main.turn_tasks.values():
        task.cancel()
    main.turn_tasks.clear()
    main.games.clear()
    main.connections.clear()
    monkeypatch.setattr(main, "schedule_turn", lambda game_id: None)
    with TestClient(main.app) as test_client:
        yield test_client


def new_lobby(client, player_count=4):
    response = client.post("/games", json={"settings": {
        "lobbyMode": True,
        "boardLayout": "square",
        "playerCount": player_count,
        "moveTimeLimitSeconds": None,
    }})
    room = response.json()
    host = client.post(f'/games/{room["gameId"]}/join', json={"adminToken": room["adminToken"]}).json()
    return room["gameId"], host


def start_bot_game(client, bot_count):
    room_id, host = new_lobby(client, player_count=bot_count + 1)
    for _ in range(bot_count):
        client.post(f"/games/{room_id}/bots", json=host)
    assert client.post(f"/games/{room_id}/start", json=host).status_code == 200
    return main.games[room_id]


# ---------------------------------------------------------------- live engine

def test_bots_play_only_legal_moves_through_the_live_engine(client, monkeypatch):
    monkeypatch.setattr(main, "choose_starting_player_index", lambda count: 0)
    game = start_bot_game(client, 2)
    rng = random.Random(7)
    for _ in range(60):
        if game["status"] != "playing":
            break
        player = game["players"][game["currentTurnIndex"]]
        if player["isBot"]:
            move = main.choose_bot_move(game, player, rng)
        else:
            move = main.choose_automatic_move(game, player, rng)
        if move is None:
            player["isOutOfMoves"] = True
            main.refresh_out_of_moves(game)
            main.advance_turn(game)
            continue
        result = main.validate_player_move(
            game, player, SimpleNamespace(pieceName=move["pieceName"], cells=move["cells"])
        )
        assert result["valid"], result
        main.apply_move(game, player, move["pieceName"], move["cells"], source="bot")
    assert main.player_block_count(game["players"][1]) > 0


def test_bot_with_no_legal_move_returns_none(client):
    game = start_bot_game(client, 1)
    bot = game["players"][1]
    for piece in bot["pieces"]:
        piece["placed"] = True
    assert main.choose_bot_move(game, bot) is None


def test_fast_move_generator_matches_the_real_rules_engine(client, monkeypatch):
    monkeypatch.setattr(main, "choose_starting_player_index", lambda count: 0)
    game = start_bot_game(client, 2)
    rng = random.Random(3)
    checked = 0
    while game["status"] == "playing" and checked < 40:
        player = game["players"][game["currentTurnIndex"]]
        expected = {
            (piece["name"], frozenset((c["row"], c["col"]) for c in cells))
            for piece in player["pieces"] if not piece["placed"]
            for cells in main.valid_placements_for_piece(game, player, piece)
        }
        connector_ids = {p["id"]: main.placed_connector_ids(p) for p in game["players"]}
        state = bots.state_from_game(game, connector_ids)
        index = game["currentTurnIndex"]
        stride = state.geo.stride
        found = {
            (piece[0], frozenset(divmod(cell, stride) for cell in bots.iter_bits(mask)))
            for piece, mask in bots.generate_moves(state, index)
        }
        assert found == expected
        for flag, ps in zip(game["players"], state.players):
            assert flag["isOutOfMoves"] == ps.out
        move = main.choose_bot_move(game, player, rng) if player["isBot"] else main.choose_automatic_move(game, player, rng)
        if move is None:
            player["isOutOfMoves"] = True
            main.refresh_out_of_moves(game)
            main.advance_turn(game)
            continue
        main.apply_move(game, player, move["pieceName"], move["cells"])
        checked += 1
    assert checked > 10


def test_bot_falls_back_to_a_random_legal_move_if_the_smart_logic_fails(client, monkeypatch):
    game = start_bot_game(client, 1)
    bot = game["players"][1]
    monkeypatch.setattr(botsearch, "choose_game_move", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("boom")))
    game["currentTurnIndex"] = 1
    assert main.choose_bot_move(game, bot, random.Random(1)) is not None


# ---------------------------------------------------------------- the rulebook

def fresh_state(layout="square", players=2, seed=1):
    return botsim.new_state(layout, players, random.Random(seed))


def test_first_move_is_a_five_cell_piece_covering_the_start_square():
    for seed in range(8):
        state = fresh_state(seed=seed)
        index = state.turn
        name, mask = bots.choose_move(state, index, None, random.Random(seed))
        assert bots.PIECE_SIZE[name] == 5
        assert mask & (1 << state.players[index].start)


def test_scout_is_held_back_while_the_bot_has_room():
    rng = random.Random(4)
    state = fresh_state(players=3, seed=4)
    checked = 0
    while not all(p.out for p in state.players) and checked < 200:
        index = state.turn
        player = state.players[index]
        move = botsim.POLICIES["bot"](state, index, rng)
        if move is None:
            player.out = True
            state.turn = (index + 1) % len(state.players)
            continue
        piece = next(p for p in player.pieces if p[0] == move[0])
        if piece[2] == "scout" and player.started:
            spots = bots.spots_of(state, index).bit_count()
            others = [p for p in player.pieces if not p[3] and p[2] != "scout"]
            only_scout_left = not others
            has_other_move = any(True for _ in bots.generate_moves(state, index, {p[0] for p in others}))
            assert spots <= 2 or only_scout_left or not has_other_move
        bots.apply_move(state, index, move[0], move[1], rng)
        checked += 1
    assert checked > 20


def hand_built_state():
    """5x2 board. Player B (seat 1) has exactly one spot, (row 1, col 1), and only a 1-cell piece left.

    The bot (seat 0) can cover that spot with its 1-cell piece, which eliminates B, or place its
    2-cell piece on the other side for more points. Player C's piece at (1, 0) blocks bigger kills.
    """
    cells = [(x, y) for y in range(2) for x in range(5)]
    geo = bots.Geometry(5, 2, cells)
    stride = geo.stride

    def bit(row, col):
        return 1 << (row * stride + col)

    bot = bots.PlayerState("bot", geo.cell_index(0, 2))
    victim = bots.PlayerState("victim", geo.cell_index(0, 0))
    other = bots.PlayerState("other", geo.cell_index(1, 0))
    bot.started = victim.started = other.started = True
    bot.own = bit(0, 2)
    victim.own = bit(0, 0)
    other.own = bit(1, 0)
    other.out = True
    bot.pieces = [["I1", 1, None, False], ["I2", 2, None, False]]
    victim.pieces = [["I1", 1, None, False]]
    other.pieces = []
    state = bots.State(geo, [bot, victim, other])
    state.occ = bot.own | victim.own | other.own
    state.turn = 0
    return state, bit


def test_a_move_that_eliminates_an_opponent_is_always_taken():
    state, bit = hand_built_state()
    victim_spots = bots.spots_of(state, 1)
    assert victim_spots == bit(1, 1)
    # without the kill rule the 2-cell piece on the right would score higher
    moves = {(piece[0], mask) for piece, mask in bots.generate_moves(state, 0)}
    assert ("I2", bit(1, 3) | bit(1, 4)) in moves
    for seed in range(5):
        name, mask = bots.choose_move(state, 0, None, random.Random(seed))
        assert (name, mask) == ("I1", bit(1, 1))


def test_weights_add_up_to_one_hundred():
    assert sum(bots.DEFAULT_WEIGHTS.values()) == 100


# ---------------------------------------------------------------- simulator

@pytest.mark.parametrize("layout", ["square", "irregular", "rooms"])
def test_simulator_finishes_games_on_every_layout(layout):
    result = botsim.play_game(["bot", "bot", "random"], layout, random.Random(5))
    assert len(result["scores"]) == 3
    assert all(score > 0 for score in result["scores"])
    assert result["moves"] > 10


def test_the_bot_beats_random_over_many_games():
    wins = 0
    games = 24
    for seed in range(games):
        result = botsim.play_game(["bot", "random"], "square", random.Random(seed))
        wins += result["scores"][0] > result["scores"][1]
    assert wins >= games * 0.8


# ---------------------------------------------------------------- lookahead

def midgame_state(players=3, layout="square", seed=2, stage=14):
    rng = random.Random(seed)
    state = botsim.new_state(layout, players, rng)
    for _ in range(stage):
        index = state.turn
        move = bots.choose_move(state, index, None, rng)
        if move is None:
            break
        bots.apply_move(state, index, move[0], move[1], rng)
    return state


def test_lookahead_only_plays_legal_moves():
    rng = random.Random(11)
    state = botsim.new_state("irregular", 3, rng)
    checked = 0
    while not all(p.out for p in state.players) and checked < 60:
        index = state.turn
        move = botsearch.search_move(state, index, None, rng, 0.05)
        if move is None:
            state.players[index].out = True
            botsearch._advance(state)
            continue
        legal = {(piece[0], mask) for piece, mask in bots.generate_moves(state, index)}
        assert move in legal
        bots.apply_move(state, index, move[0], move[1], rng)
        checked += 1
    assert checked > 30


def test_lookahead_respects_the_time_limit():
    state = midgame_state(players=5, layout="rooms", stage=20)
    started = time.monotonic()
    assert botsearch.search_move(state, state.turn, None, random.Random(1), 0.5) is not None
    assert time.monotonic() - started < 1.5


def test_zero_seconds_is_the_plain_rulebook():
    state = midgame_state()
    for seed in range(5):
        index = state.turn
        assert botsearch.search_move(state, index, None, random.Random(seed), 0) == bots.choose_move(
            state, index, None, random.Random(seed)
        )


def test_opponent_prediction_is_a_probability_spread_over_the_top_moves():
    state = midgame_state()
    ctx = botsearch._Context(bots.DEFAULT_WEIGHTS, random.Random(1))
    options = ctx.distribution(state, state.turn)
    assert 1 < len(options) <= botsearch.OPP_TOP
    assert abs(sum(option[0] for option in options) - 1) < 1e-9
    assert options[0][0] == max(option[0] for option in options)


def test_lookahead_never_touches_the_state_it_was_given():
    state = midgame_state()
    before = botsearch._signature(state)
    botsearch.search_move(state, state.turn, None, random.Random(1), 0.3)
    assert botsearch._signature(state) == before


def test_lookahead_takes_an_elimination_before_anything_else():
    state, bit = hand_built_state()
    for seed in range(3):
        assert botsearch.search_move(state, 0, None, random.Random(seed), 0.2) == ("I1", bit(1, 1))


def brute_force_value(state, me, rng):
    """Slow, plain version of the endgame search (no pruning, no table)."""
    mover = state.turn
    moves = list(bots.generate_moves(state, mover))
    count = len(state.players)
    if not moves:
        passed = botsearch.clone_state(state)
        passed.players[mover].out = True
        for offset in range(1, count + 1):
            candidate = (mover + offset) % count
            if not passed.players[candidate].out:
                passed.turn = candidate
                return brute_force_value(passed, me, rng)
        margin = passed.players[me].score - max(p.score for i, p in enumerate(passed.players) if i != me)
        return margin + (botsearch.EXACT_WIN if margin > 0 else 0)
    values = []
    for piece, mask in moves:
        child = botsearch.clone_state(state)
        if botsearch._place(child, mover, piece[0], mask, rng):
            return None
        for offset in range(1, count + 1):
            candidate = (mover + offset) % count
            if not child.players[candidate].out:
                child.turn = candidate
                break
        else:
            child.turn = mover
        value = brute_force_value(child, me, rng)
        if value is None:
            return None
        values.append(value)
    return max(values) if mover == me else min(values)


def test_endgame_solver_finds_the_move_a_full_search_finds():
    compared = 0
    for seed in range(40):
        rng = random.Random(seed)
        state = botsim.new_state("square", 2, rng)
        while not all(p.out for p in state.players):
            index = state.turn
            if bots_move_count(state, 7) <= 7:
                break
            move = bots.choose_move(state, index, None, rng)
            if move is None:
                state.players[index].out = True
                botsearch._advance(state)
                continue
            bots.apply_move(state, index, move[0], move[1], rng)
        if all(p.out for p in state.players):
            continue
        me = state.turn
        ordered = [(piece[0], mask) for piece, mask in bots.generate_moves(state, me)]
        chosen = botsearch.solve_endgame(state, me, ordered, time.monotonic() + 20)
        assert chosen is not None
        values = {}
        for name, mask in ordered:
            child = botsearch.clone_state(state)
            botsearch._place(child, me, name, mask, random.Random(0))
            child.turn = (me + 1) % 2 if not child.players[(me + 1) % 2].out else me
            values[(name, mask)] = brute_force_value(child, me, random.Random(0))
        assert values[chosen] == max(values.values())
        compared += 1
    assert compared >= 15


def bots_move_count(state, limit):
    return botsearch._count_moves(state, limit)


def test_endgame_solver_declines_big_positions():
    state = midgame_state(players=2, stage=8)
    ordered = [(piece[0], mask) for piece, mask in bots.generate_moves(state, state.turn)]
    assert botsearch.solve_endgame(state, state.turn, ordered, time.monotonic() + 5) is None


def test_live_bot_thinks_in_a_worker_thread_and_still_moves(client, monkeypatch):
    monkeypatch.setattr(main, "BOT_THINK_SECONDS", 0.2)
    monkeypatch.setattr(main, "BOT_MOVE_DELAY_SECONDS", 0)
    monkeypatch.setattr(main, "choose_starting_player_index", lambda count: 1)
    game = start_bot_game(client, 1)
    bot = game["players"][game["currentTurnIndex"]]
    assert bot["isBot"]
    asyncio.run(main.run_bot_turn(game["id"] if "id" in game else next(iter(main.games)), bot["id"]))
    assert game["moveHistory"] and game["moveHistory"][0]["playerId"] == bot["id"]


def test_lookahead_beats_the_one_move_bot():
    botsim.SEARCH_SECONDS = 0.1
    wins = 0.0
    games = 10
    for seed in range(games):
        kinds = ["search", "bot"] if seed % 2 == 0 else ["bot", "search"]
        result = botsim.play_game(kinds, "square", random.Random(seed))
        scores = result["scores"]
        mine = scores[kinds.index("search")]
        theirs = scores[kinds.index("bot")]
        wins += 1.0 if mine > theirs else 0.5 if mine == theirs else 0.0
    assert wins >= games * 0.5


# ---------------------------------------------------------------- speed-ups must not change the answers

def test_fast_piece_checks_agree_with_full_move_generation():
    for seed in range(4):
        rng = random.Random(seed)
        state = botsim.new_state("irregular", 3, rng)
        for _ in range(60):
            index = state.turn
            names = {p[0] for p in state.players[index].pieces if not p[3]}
            slow = {piece[0] for piece, _ in bots.generate_moves(state, index)}
            assert set(bots.fitting_names(state, index, names)) == slow
            for other in range(len(state.players)):
                assert bots.has_move(state, other) == (next(bots.generate_moves(state, other), None) is not None)
            move = bots.choose_move(state, index, None, rng)
            if move is None:
                state.players[index].out = True
                botsearch._advance(state)
                if all(p.out for p in state.players):
                    break
                continue
            bots.apply_move(state, index, move[0], move[1], rng)


def test_ranking_without_exposure_is_still_a_legal_ranking():
    state = midgame_state()
    index = state.turn
    legal = {(piece[0], mask) for piece, mask in bots.generate_moves(state, index)}
    ranked, _ = bots.rank_moves(state, index, None, random.Random(1), heavy_keep=6, exposure=False)
    assert ranked and all((piece[0], mask) in legal for _, piece, mask in ranked)


def test_lookahead_reports_what_it_looked_at():
    state = midgame_state()
    info = {}
    move = botsearch.search_move(state, state.turn, None, random.Random(1), 0.5, info)
    assert move is not None
    assert info["path"] in {"two rounds", "three rounds", "one round", "endgame solved", "kill", "only move"}
    assert info["seconds"] >= 0
    assert info["rulebook"] and all(set(entry) == {"piece", "cells", "total"} for entry in info["rulebook"])
    if info["path"] in {"two rounds", "three rounds", "one round"}:
        assert info["candidates"]
        assert any(entry["oneRound"] is not None for entry in info["candidates"])


def test_position_score_counts_pieces_that_still_have_a_home(monkeypatch):
    state = midgame_state(players=2, stage=20)
    me = 0
    stuck = botsearch.clone_state(state)
    stuck.occ = stuck.geo.playable  # nothing fits anywhere
    assert botsearch._potential_share(stuck, me) == 0.0
    assert botsearch._potential_share(state, me) > 0.0

    weights = bots.DEFAULT_WEIGHTS
    monkeypatch.setattr(botsearch, "EVAL_POTENTIAL", True)
    with_term = botsearch.evaluate(state, me, weights)
    monkeypatch.setattr(botsearch, "EVAL_POTENTIAL", False)
    without_term = botsearch.evaluate(state, me, weights)
    expected = weights["potential_kept"] * (
        botsearch._potential_share(state, me) - botsearch._potential_share(state, 1)
    )
    assert abs((with_term - without_term) - expected) < 1e-9


def test_territory_part_of_the_position_score_fades_as_the_board_fills(monkeypatch):
    monkeypatch.setattr(botsearch, "EVAL_TERRITORY", "fade")
    state = midgame_state(players=2, stage=20)
    weights = bots.DEFAULT_WEIGHTS
    no_territory = {**weights, "territory": 0}
    assert botsearch.evaluate(state, 0, weights) != botsearch.evaluate(state, 0, no_territory)
    full = botsearch.clone_state(state)
    full.occ = full.geo.playable  # nothing empty: territory is worth nothing any more
    assert botsearch.evaluate(full, 0, weights) == botsearch.evaluate(full, 0, no_territory)


def test_empty_regions_are_split_into_touching_groups():
    state = midgame_state(players=2, stage=0)
    regions = botsearch._regions(state.geo.playable & ~state.occ, state.geo.stride)
    assert sum(region.bit_count() for region in regions) == (state.geo.playable & ~state.occ).bit_count()
    assert all(a & b == 0 for i, a in enumerate(regions) for b in regions[i + 1:])


def _late_position(low, high, seed=3):
    """Play a quick bot game until all players together have between ``low`` and ``high`` legal moves."""
    rng = random.Random(seed)
    state = botsim.new_state("square", 2, rng)
    while not all(p.out for p in state.players):
        index = state.turn
        move = bots.choose_move(state, index, None, rng)
        if move is None:
            state.players[index].out = True
            state.turn = (index + 1) % len(state.players)
            continue
        bots.apply_move(state, index, move[0], move[1], rng)
        total = botsearch._count_moves(state, high)
        if low <= total <= high and not state.players[state.turn].out:
            return state
    return None


def test_endgame_solver_leaves_the_position_it_was_given_untouched():
    state = _late_position(10, 30)
    assert state is not None
    index = state.turn
    before = botsearch._signature(state)
    scores = [p.score for p in state.players]
    ordered = [(piece[0], mask) for piece, mask in bots.generate_moves(state, index)]
    assert botsearch.solve_endgame(state, index, ordered, time.monotonic() + 20) is not None
    assert botsearch._signature(state) == before
    assert [p.score for p in state.players] == scores


def test_late_positions_get_a_legal_move_after_look_then_solve():
    state = _late_position(botsearch.ENDGAME_MAX_MOVES + 1, botsearch.ENDGAME_LATE_MOVES)
    if state is None:
        pytest.skip("no position in that range in this game")
    index = state.turn
    info = {}
    move = botsearch.search_move(state, index, None, random.Random(1), 4.0, info)
    legal = {(piece[0], mask) for piece, mask in bots.generate_moves(state, index)}
    assert move in legal
    assert info["path"] in {"endgame solved", "three rounds", "two rounds", "one round"}


def test_elimination_rule_only_applies_when_one_opponent_is_left():
    rng = random.Random(5)
    state = botsim.new_state("square", 3, rng)
    checked = 0
    for _ in range(60):
        index = state.turn
        if state.players[index].out:
            break
        ranked, killed = bots.rank_moves(state, index, None, rng)
        if not ranked:
            state.players[index].out = True
            state.turn = (index + 1) % 3
            continue
        rivals = [i for i, p in enumerate(state.players) if i != index and not p.out]
        if len(rivals) > 1:
            assert killed is False
            checked += 1
        move = bots.choose_move(state, index, None, rng)
        bots.apply_move(state, index, move[0], move[1], rng)
    assert checked > 20


def test_moves_that_one_reply_could_kill_go_to_the_back():
    rng = random.Random(7)
    state = botsim.new_state("square", 2, rng)
    me, rival = 0, 1
    rival_start = 1 << state.players[rival].start
    pieces = [p for p in state.players[me].pieces if p[2] != "scout"][:2]
    far = 0
    for cell in range(state.geo.playable.bit_count() * 3):
        bit = 1 << cell
        if bit & state.geo.playable and bit != rival_start and far.bit_count() < 8:
            far |= bit
    # entry 0 leaves me only the rival's start square as a spot (they can take it); entry 1 leaves me many
    scored = [(10.0, pieces[0], 1), (5.0, pieces[1], 2)]
    after = {(pieces[0][0], 1): rival_start, (pieces[1][0], 2): far}
    for p in state.players[me].pieces:
        if p[2] == "scout":
            p[3] = True      # no Scout in hand, so the check applies
    result = bots._demote_killable(state, me, scored, after, [rival], False)
    assert [item[1][0] for item in result] == [pieces[1][0], pieces[0][0]]


def test_best_scout_placements_are_looked_at_when_the_scout_is_in_hand():
    rng = random.Random(9)
    state = botsim.new_state("square", 2, rng)
    for _ in range(6):
        index = state.turn
        move = bots.choose_move(state, index, None, rng)
        bots.apply_move(state, index, move[0], move[1], rng)
    index = state.turn
    scout = next(p[0] for p in state.players[index].pieces if p[2] == "scout")
    assert not next(p for p in state.players[index].pieces if p[0] == scout)[3]
    info = {}
    move = botsearch.search_move(state, index, None, random.Random(1), 3.0, info)
    assert move is not None
    assert any(item["piece"] == scout for item in info["candidates"])
