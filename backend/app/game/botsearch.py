"""Lookahead for the Tipto bot.

The one-move rulebook in ``bots.py`` ranks every legal move.  This module
adds the two things a strong player does on top of that:

1. **Look ahead.**  The best few candidate moves are played out on a copy of
   the game.  After each candidate every opponent answers (see below), and
   the resulting position is scored.  A second pass plays two full rounds
   (candidate, opponents, my best reply, opponents).
2. **Predict the opponents.**  Opponents are assumed to pick among their own
   top three moves by the same rulebook, with better moves more likely
   (a softmax), so a human who is not perfect is still covered.

Late in the game, when few moves remain for anybody, an exact solver searches
every line to the end of the game and plays the provably best move.

The full rules are in the "Tipto bot rulebook" (v2), sections 10-13.
"""

import math
import random
import time

from app.game import bots
from app.game.bots import (
    DEFAULT_WEIGHTS,
    MAX_SIZE,
    NEW_OPTIONS_FULL,
    TERRITORY_FULL,
    PlayerState,
    State,
    fresh_pieces,
    generate_moves,
    has_move,
    iter_bits,
    mask_to_cells,
    rank_moves,
    spots_of,
    voronoi,
)

SEARCH_SECONDS = 3.0      # total thinking time per move in the live game
ENDGAME_SECONDS = 1.5     # share of that the exact solver may use

CANDIDATES = 8            # moves from the rulebook ranking that get looked at
PHASE_B_KEEP = 5          # candidates that go on to the two-round look
OPP_TOP = 3               # an opponent is predicted to play one of their top 3 moves
OPP_TEMPERATURE = 3.0     # softmax temperature in rulebook points (lower = more predictable)
OPP_HEAVY_KEEP = 6        # opponents' moves are ranked with a cheaper evaluation
MIN_CHANCE = 0.04         # opponent replies less likely than this (along a line) are ignored
PRIOR = 0.5               # weight of the one-move rulebook score next to the lookahead value
WIN_BONUS = 30.0          # added to a finished game the bot wins (subtracted if it loses)
MOBILITY_CAP = 12         # spots beyond this stop counting in the position score
SCOUT_SPOT_VALUE = 3      # an unplayed Scout counts as this many extra spots

ENDGAME_MAX_MOVES = 40    # solver runs when all players together have at most this many legal moves
ENDGAME_NODES = 40000
EXACT_WIN = 1000          # exact solver: a win is worth this much more than any margin


# --------------------------------------------------------------------------
# Copying and stepping a game
# --------------------------------------------------------------------------

def clone_state(state):
    players = []
    for ps in state.players:
        copy = PlayerState(ps.pid, ps.start)
        copy.started = ps.started
        copy.own = ps.own
        copy.conn = ps.conn
        copy.score = ps.score
        copy.out = ps.out
        copy.sets = ps.sets
        copy.pieces = [list(piece) for piece in ps.pieces]
        players.append(copy)
    clone = State(state.geo, players)
    clone.occ = state.occ
    clone.turn = state.turn
    return clone


def _advance(state):
    """Move the turn to the next player who can still move; -1 when nobody can."""
    count = len(state.players)
    for offset in range(1, count + 1):
        candidate = (state.turn + offset) % count
        player = state.players[candidate]
        if player.out:
            continue
        if has_move(state, candidate):
            state.turn = candidate
            return True
        player.out = True
    state.turn = -1
    return False


def _place(state, index, name, mask, rng):
    ps = state.players[index]
    piece = next(p for p in ps.pieces if p[0] == name)
    state.occ |= mask
    ps.own |= mask
    if piece[2] == "connector":
        ps.conn |= mask
    piece[3] = True
    ps.score += piece[1]
    ps.started = True
    refreshed = False
    if all(p[3] for p in ps.pieces):
        previous = {p[2]: p[0] for p in ps.pieces if p[2]}
        ps.pieces = fresh_pieces(previous, rng)
        ps.sets += 1
        refreshed = True
    return refreshed


def _play(state, index, name, mask, rng):
    """Place a piece and pass the turn on."""
    state.turn = index
    _place(state, index, name, mask, rng)
    _advance(state)


def _signature(state):
    return (
        state.occ,
        state.turn,
        tuple((p.own, p.conn, p.out, tuple((q[3], q[2]) for q in p.pieces)) for p in state.players),
    )


# --------------------------------------------------------------------------
# Position score
# --------------------------------------------------------------------------

def evaluate(state, me, weights):
    """How good the position is for player ``me``, in the same rulebook points as a move score.

    Mixes the same ingredients the move criteria use: score lead, my share of
    the board, and how many spots I have against the opponents.
    """
    players = state.players
    others = [i for i in range(len(players)) if i != me]
    if not others:
        return 0.0
    scores = [players[i].score for i in others]
    reference = 0.5 * sum(scores) / len(scores) + 0.5 * max(scores)
    value = weights["points"] / MAX_SIZE * (players[me].score - reference)

    if state.turn == -1:  # game over
        lead = players[me].score - max(scores)
        return value + (WIN_BONUS if lead > 0 else -WIN_BONUS if lead < 0 else 0.0)

    stride = state.geo.stride
    all_free = state.geo.playable & ~state.occ
    spots = []
    mobility = []
    for index, player in enumerate(players):
        if player.out:
            spots.append(0)
            mobility.append(0)
            continue
        mask = spots_of(state, index)
        spots.append(mask)
        count = mask.bit_count()
        if player.started and any(p[2] == "scout" and not p[3] for p in player.pieces):
            count += SCOUT_SPOT_VALUE
        mobility.append(min(count, MOBILITY_CAP))
    counts = voronoi(stride, all_free, spots)
    total = sum(counts)
    share = counts[me] / total if total else 0.0
    value += weights["territory"] / TERRITORY_FULL * share
    opponent_mobility = sum(mobility[i] for i in others) / len(others)
    value += weights["new_options"] / NEW_OPTIONS_FULL * (mobility[me] - opponent_mobility)
    return value


# --------------------------------------------------------------------------
# Predicting opponents and playing out lines
# --------------------------------------------------------------------------

class _Context:
    def __init__(self, weights, rng):
        self.weights = weights
        self.rng = rng
        self.cache = {}

    def ranking(self, state, index, top):
        key = (_signature(state), index, top)
        found = self.cache.get(key)
        if found is None:
            state.turn, saved = index, state.turn
            ranked, _ = rank_moves(state, index, self.weights, self.rng, heavy_keep=OPP_HEAVY_KEEP)
            state.turn = saved
            found = ranked[:top]
            self.cache[key] = found
        return found

    def distribution(self, state, index):
        """The opponent's likely moves as [(probability, piece name, mask)], best first."""
        ranked = self.ranking(state, index, OPP_TOP)
        if not ranked:
            return []
        best = ranked[0][0]
        weights = [math.exp((entry[0] - best) / OPP_TEMPERATURE) for entry in ranked]
        total = sum(weights)
        return [(weight / total, entry[1][0], entry[2]) for weight, entry in zip(weights, ranked)]

    def best_reply(self, state, index):
        ranked = self.ranking(state, index, 1)
        if not ranked:
            return None
        return ranked[0][1][0], ranked[0][2]


class _Timeout(Exception):
    pass


def expected_value(ctx, state, me, arrivals, deadline, chance=1.0, steps=0):
    """Average position score over the opponents' likely replies.

    ``arrivals`` is how many more times the turn must come back to ``me`` before the
    position is scored (1 = one full round, 2 = two rounds with my best reply in between).
    """
    if time.monotonic() > deadline:
        raise _Timeout
    if state.turn == -1:
        return evaluate(state, me, ctx.weights)
    current = state.turn
    if current == me:
        if arrivals <= 1:
            return evaluate(state, me, ctx.weights)
        reply = ctx.best_reply(state, me)
        if reply is None:
            return evaluate(state, me, ctx.weights)
        child = clone_state(state)
        _play(child, me, reply[0], reply[1], ctx.rng)
        return expected_value(ctx, child, me, arrivals - 1, deadline, chance, steps)
    if steps >= 4 * len(state.players) * arrivals:
        return evaluate(state, me, ctx.weights)
    options = ctx.distribution(state, current)
    if not options:
        child = clone_state(state)
        child.players[current].out = True
        _advance(child)
        return expected_value(ctx, child, me, arrivals, deadline, chance, steps)
    kept = [option for option in options if option[0] * chance >= MIN_CHANCE] or options[:1]
    norm = sum(option[0] for option in kept)
    total = 0.0
    for probability, name, mask in kept:
        child = clone_state(state)
        _play(child, current, name, mask, ctx.rng)
        share = probability / norm
        total += share * expected_value(ctx, child, me, arrivals, deadline, chance * share, steps + 1)
    return total


# --------------------------------------------------------------------------
# Exact endgame
# --------------------------------------------------------------------------

class _Abort(Exception):
    pass


def _count_moves(state, limit):
    total = 0
    for index, player in enumerate(state.players):
        if player.out:
            continue
        for _ in generate_moves(state, index):
            total += 1
            if total > limit:
                return total
    return total


def solve_endgame(state, me, ordered_moves, deadline):
    """Search every line to the end of the game; return the best (piece name, mask), or None.

    Opponents are assumed to play the line that is worst for ``me`` (a win is
    worth far more than any margin).  Gives up (None) if the position is too
    big, the clock runs out, or somebody would finish their whole piece set.
    """
    if _count_moves(state, ENDGAME_MAX_MOVES) > ENDGAME_MAX_MOVES:
        return None

    rng = random.Random(0)
    table = {}
    nodes = [0]

    def terminal(st):
        scores = [p.score for i, p in enumerate(st.players) if i != me]
        margin = st.players[me].score - max(scores) if scores else st.players[me].score
        return margin + (EXACT_WIN if margin > 0 else 0)

    def solve(st, alpha, beta):
        nodes[0] += 1
        if nodes[0] > ENDGAME_NODES or (nodes[0] & 63 == 0 and time.monotonic() > deadline):
            raise _Abort
        mover = st.turn
        key = _signature(st)
        stored = table.get(key)
        if stored is not None:
            value, kind = stored
            if kind == "exact":
                return value
            if kind == "lower" and value >= beta:
                return value
            if kind == "upper" and value <= alpha:
                return value
        moves = list(generate_moves(st, mover))
        if not moves:
            passed = clone_state(st)
            passed.players[mover].out = True
            count = len(passed.players)
            for offset in range(1, count + 1):
                candidate = (mover + offset) % count
                if not passed.players[candidate].out:
                    passed.turn = candidate
                    return solve(passed, alpha, beta)
            return terminal(passed)
        moves.sort(key=lambda item: item[0][1], reverse=True)
        maximizing = mover == me
        original = (alpha, beta)
        best = -10 ** 9 if maximizing else 10 ** 9
        for piece, mask in moves:
            child = clone_state(st)
            if _place(child, mover, piece[0], mask, rng):
                raise _Abort
            nxt = None
            count = len(child.players)
            for offset in range(1, count + 1):
                candidate = (mover + offset) % count
                if not child.players[candidate].out:
                    nxt = candidate
                    break
            child.turn = mover if nxt is None else nxt
            value = solve(child, alpha, beta)
            if maximizing:
                best = max(best, value)
                alpha = max(alpha, best)
            else:
                best = min(best, value)
                beta = min(beta, best)
            if alpha >= beta:
                break
        if best <= original[0]:
            table[key] = (best, "upper")
        elif best >= original[1]:
            table[key] = (best, "lower")
        else:
            table[key] = (best, "exact")
        return best

    root = clone_state(state)
    root.turn = me
    try:
        best_value = None
        best_move = None
        for name, mask in ordered_moves:
            child = clone_state(root)
            if _place(child, me, name, mask, rng):
                return None
            nxt = None
            count = len(child.players)
            for offset in range(1, count + 1):
                candidate = (me + offset) % count
                if not child.players[candidate].out:
                    nxt = candidate
                    break
            child.turn = me if nxt is None else nxt
            floor = -10 ** 9 if best_value is None else best_value - 1
            value = solve(child, floor, 10 ** 9)
            if best_value is None or value > best_value:
                best_value, best_move = value, (name, mask)
    except _Abort:
        return None
    return best_move


# --------------------------------------------------------------------------
# The search
# --------------------------------------------------------------------------

def _tie_pick(ranked, rng):
    rounded = [(round(final / bots.TIE_STEP) * bots.TIE_STEP, piece, mask) for final, piece, mask in ranked]
    best = max(item[0] for item in rounded)
    piece, mask = rng.choice([(item[1], item[2]) for item in rounded if item[0] == best])
    return piece[0], mask


def search_move(state, index, weights=None, rng=random, seconds=SEARCH_SECONDS):
    """Pick (piece_name, mask) for the player with lookahead, or None when there is no legal move."""
    weights = weights or DEFAULT_WEIGHTS
    started = time.monotonic()
    deadline = started + seconds

    ranked, killed = rank_moves(state, index, weights, rng)
    if not ranked:
        return None
    if killed or len(ranked) == 1 or seconds <= 0:
        return _tie_pick(ranked, rng)

    # exact endgame
    ordered = [(piece[0], mask) for _, piece, mask in ranked]
    seen = set(ordered)
    for piece, mask in generate_moves(state, index):
        if (piece[0], mask) not in seen:
            ordered.append((piece[0], mask))
            seen.add((piece[0], mask))
    exact = solve_endgame(state, index, ordered, min(deadline, started + ENDGAME_SECONDS))
    if exact is not None:
        return exact

    ctx = _Context(weights, rng)
    entries = [
        {"move": (piece[0], mask), "prior": final, "a": None, "b": None}
        for final, piece, mask in ranked[:CANDIDATES]
    ]

    def blended(entry, key):
        return entry[key] + PRIOR * entry["prior"]

    # phase A: one full round ahead for every candidate
    try:
        for entry in entries:
            child = clone_state(state)
            _play(child, index, entry["move"][0], entry["move"][1], rng)
            entry["a"] = expected_value(ctx, child, index, 1, deadline)
    except _Timeout:
        pass
    scored = [e for e in entries if e["a"] is not None]
    if not scored:
        return _tie_pick(ranked, rng)
    scored.sort(key=lambda e: blended(e, "a"), reverse=True)

    # phase B: two full rounds ahead for the best few, best first
    try:
        for entry in scored[:PHASE_B_KEEP]:
            child = clone_state(state)
            _play(child, index, entry["move"][0], entry["move"][1], rng)
            entry["b"] = expected_value(ctx, child, index, 2, deadline)
    except _Timeout:
        pass
    deep = [e for e in scored if e["b"] is not None]
    if deep:
        return max(deep, key=lambda e: blended(e, "b"))["move"]
    return scored[0]["move"]


def snapshot(game, player_id, connector_ids):
    """Copy the live game into a bot State (quick); returns (state, seat index)."""
    state = bots.state_from_game(game, connector_ids)
    index = next(i for i, p in enumerate(game["players"]) if p["id"] == player_id)
    return state, index


def move_from_snapshot(state, index, weights=None, rng=random, seconds=SEARCH_SECONDS):
    """Think about a snapshot (safe to run in a worker thread); returns {"pieceName", "cells"} or None."""
    move = search_move(state, index, weights, rng, seconds)
    if move is None:
        return None
    name, mask = move
    return {"pieceName": name, "cells": mask_to_cells(mask, state.geo.stride)}


def choose_game_move(game, player_id, connector_ids, weights=None, rng=random, seconds=0):
    """Entry point for the live server: returns {"pieceName", "cells"} or None.

    ``seconds`` is the thinking time; 0 plays the one-move rulebook only.
    """
    state, index = snapshot(game, player_id, connector_ids)
    return move_from_snapshot(state, index, weights, rng, seconds)
