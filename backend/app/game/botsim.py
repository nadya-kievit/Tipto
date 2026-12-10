"""Headless bot-vs-bot simulator for Tipto (no server, no browser)."""

import random
import time

from app.game import bots, botsearch
from app.game.board_layouts import get_board_config

# Seat kinds a simulation understands. Each policy is (state, seat index, rng) -> (piece name, mask) or None.
SEARCH_SECONDS = 0.3  # thinking time per move for the "search" policy (the live game uses botsearch.SEARCH_SECONDS)

POLICIES = {
    "random": lambda state, index, rng: bots.random_move(state, index, rng),
    "bot": lambda state, index, rng: bots.choose_move(state, index, None, rng),
    "search": lambda state, index, rng: botsearch.search_move(state, index, None, rng, SEARCH_SECONDS),
}


def new_state(layout, player_count, rng):
    config = get_board_config(layout, player_count)
    geo = bots.get_geometry(config)
    starts = rng.sample(config["startPositions"], player_count)
    players = []
    for number, (x, y) in enumerate(starts, start=1):
        player = bots.PlayerState(f"p{number}", geo.cell_index(y, x))
        player.pieces = bots.fresh_pieces(None, rng)
        players.append(player)
    state = bots.State(geo, players)
    state.turn = rng.randrange(player_count)
    return state


def play_game(kinds, layout="square", rng=None, max_moves=2000):
    """kinds: one entry per seat (a key of POLICIES). Returns scores and stats."""
    rng = rng or random.Random()
    state = new_state(layout, len(kinds), rng)
    moves = 0
    think = [0.0] * len(kinds)
    while not all(p.out for p in state.players) and moves < max_moves:
        index = state.turn
        player = state.players[index]
        if player.out:
            break
        started = time.perf_counter()
        move = POLICIES[kinds[index]](state, index, rng)
        think[index] += time.perf_counter() - started
        if move is None:
            player.out = True
            for offset in range(1, len(state.players) + 1):
                candidate = (index + offset) % len(state.players)
                if not state.players[candidate].out:
                    state.turn = candidate
                    break
            continue
        bots.apply_move(state, index, move[0], move[1], rng)
        moves += 1
    return {
        "scores": [p.score for p in state.players],
        "moves": moves,
        "think": think,
    }
