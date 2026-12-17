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
    diag_spread,
    edge_spread,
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
SCOUT_CANDIDATES = 2      # the best Scout placements are always looked at too (0 = only when rule H3 allows it)
PHASE_B_KEEP = 5          # candidates that go on to the two-round look
PHASE_C_KEEP = 3          # ... and the best of those get a three-round look if time is left
OPP_TOP = 3               # an opponent is predicted to play one of their top 3 moves
OPP_TEMPERATURE = 3.0     # softmax temperature in rulebook points (lower = more predictable)
OPP_HEAVY_KEEP = 6        # opponents' moves are ranked with a cheaper evaluation
OPP_EXPOSURE = False      # ... which also skips the Exposed-spots criterion (S9)
MIN_CHANCE = 0.04         # opponent replies less likely than this (along a line) are ignored
PRIOR = 0.5               # weight of the one-move rulebook score next to the lookahead value
WIN_BONUS = 30.0          # added to a finished game the bot wins (subtracted if it loses)
MOBILITY_CAP = 12         # spots beyond this stop counting in the position score
SCOUT_SPOT_VALUE = 3      # an unplayed Scout counts as this many extra spots
EVAL_TERRITORY = "fade"  # "share" (board share), "cells" (cells, fades as the board fills) or "fade" (share, faded by the empty fraction)
TERRITORY_REFERENCE_CELLS = 100  # a 1% share of a 100-cell board = 1 cell
EVAL_POTENTIAL = True     # position score counts pieces that still have a home
EVAL_EXCLUSIVE = False    # position score counts empty regions only one player can enter
EXCLUSIVE_FROM = 0.0      # the exclusive-region term starts to count once the board is this full (and is at full strength 0.15 later)
EXCLUSIVE_RATE = 0.3      # points per cell of a region only I can enter, as a share of a cell's value

ENDGAME_MAX_MOVES = 40    # solver runs first when all players together have at most this many legal moves
ENDGAME_LATE_MOVES = 80   # up to this many: look ahead briefly, then give the rest of the time to the solver
ENDGAME_LOOK_SECONDS = 0.8  # ... that brief look
ENDGAME_NODES = 400000    # (the clock is the real limit)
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


def _place(state, index, name, mask, rng, refresh=True):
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
        if not refresh:
            return True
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

def _regions(free, stride):
    """Split the empty cells into groups that touch each other (sides or corners)."""
    regions = []
    remaining = free
    while remaining:
        region = remaining & -remaining
        while True:
            grown = (region | bots.edge_spread(region, stride) | bots.diag_spread(region, stride)) & remaining
            if grown == region:
                break
            region = grown
        regions.append(region)
        remaining &= ~region
    return regions


def _exclusive_cells(state, spots):
    """Empty cells in regions that only one player can enter: {player index: cells}."""
    stride = state.geo.stride
    owned = {}
    for region in _regions(state.geo.playable & ~state.occ, stride):
        entrants = [index for index, mask in enumerate(spots) if mask & region]
        if len(entrants) == 1:
            owned[entrants[0]] = owned.get(entrants[0], 0) + region.bit_count()
    return owned


def _potential_share(state, index):
    """Share (0..1) of the player's unplaced non-Scout pieces, by size, that still fit somewhere."""
    player = state.players[index]
    pieces = [p for p in player.pieces if not p[3] and p[2] != "scout"]
    total = sum(p[1] for p in pieces)
    if total == 0:
        return 1.0
    fitting = set(bots.fitting_names(state, index, {p[0] for p in pieces}))
    return sum(p[1] for p in pieces if p[0] in fitting) / total


def evaluate(state, me, weights):
    """How good the position is for player ``me``, in the same rulebook points as a move score.

    Mixes the same ingredients the move criteria use: score lead, my share of
    the board, how many spots I have against the opponents, whether my pieces
    still have somewhere to go, and how much empty space only I can use.
    """
    players = state.players
    others = [i for i in range(len(players)) if i != me]
    if not others:
        return 0.0
    scores = [players[i].score for i in others]
    reference = 0.5 * sum(scores) / len(scores) + 0.5 * max(scores)
    point_value = weights["points"] / MAX_SIZE
    value = point_value * (players[me].score - reference)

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
    if EVAL_TERRITORY == "cells":
        # cells I reach first minus the opponents' average
        theirs_cells = sum(counts[i] for i in others) / len(others)
        value += weights["territory"] / TERRITORY_FULL / TERRITORY_REFERENCE_CELLS * (counts[me] - theirs_cells)
    elif EVAL_TERRITORY == "fade":
        # board share, centred and faded by how much of the board is still empty, so that the
        # score of a finished game and of a nearly finished one are on the same scale
        playable = state.geo.playable.bit_count()
        empty = (state.geo.playable & ~state.occ).bit_count()
        active = max(1, sum(1 for player in players if not player.out))
        share = counts[me] / total if total else 0.0
        value += weights["territory"] / TERRITORY_FULL * (share - 1 / active) * (empty / playable)
    else:
        share = counts[me] / total if total else 0.0
        value += weights["territory"] / TERRITORY_FULL * share
    opponent_mobility = sum(mobility[i] for i in others) / len(others)
    value += weights["new_options"] / NEW_OPTIONS_FULL * (mobility[me] - opponent_mobility)

    if EVAL_POTENTIAL:
        mine = _potential_share(state, me) if not players[me].out else 0.0
        theirs = [_potential_share(state, i) if not players[i].out else 0.0 for i in others]
        value += weights["potential_kept"] * (mine - sum(theirs) / len(theirs))
    if EVAL_EXCLUSIVE:
        owned = _exclusive_cells(state, spots)
        mine = owned.get(me, 0)
        theirs = sum(owned.get(i, 0) for i in others) / len(others)
        factor = 1.0
        if EXCLUSIVE_FROM > 0:
            filled = 1 - (state.geo.playable & ~state.occ).bit_count() / state.geo.playable.bit_count()
            factor = min(1.0, max(0.0, (filled - EXCLUSIVE_FROM) / 0.15))
        value += point_value * EXCLUSIVE_RATE * factor * (mine - theirs)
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
        """The player's best ``top`` moves by the rulebook (cheaper evaluation; cached per position)."""
        key = (_signature(state), index)
        found = self.cache.get(key)
        if found is None:
            state.turn, saved = index, state.turn
            ranked, _ = rank_moves(state, index, self.weights, self.rng, heavy_keep=OPP_HEAVY_KEEP, exposure=OPP_EXPOSURE)
            state.turn = saved
            found = self.cache[key] = ranked[:OPP_TOP]
        return found[:top]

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


def solve_endgame(state, me, ordered_moves, deadline, values=None, max_moves=None):
    """Search every line to the end of the game; return the best (piece name, mask), or None.

    Opponents are assumed to play the line that is worst for ``me`` (a win is
    worth far more than any margin).  Gives up (None) if the position is too
    big or the clock runs out.  A line where somebody uses up their whole piece set is scored as it stands
    (their new set is random), so in those rare lines the result is an estimate.

    The search works on one copy of the position, placing and taking back pieces in turn, and
    makes moves piece by piece, largest first, so a cut-off often saves making the smaller pieces' moves.
    """
    limit = ENDGAME_MAX_MOVES if max_moves is None else max_moves
    if _count_moves(state, limit) > limit:
        return None

    root = clone_state(state)
    players = root.players
    count = len(players)
    placed = []
    full_mask = []
    bit_of = {}
    for ps in players:
        mask = 0
        for k, piece in enumerate(ps.pieces):
            bit_of[id(piece)] = 1 << k
            if piece[3]:
                mask |= 1 << k
        placed.append(mask)
        full_mask.append((1 << len(ps.pieces)) - 1)
    table = {}
    nodes = [0]

    def terminal():
        scores = [p.score for i, p in enumerate(players) if i != me]
        margin = players[me].score - max(scores) if scores else players[me].score
        return margin + (EXACT_WIN if margin > 0 else 0)

    def next_mover(mover):
        for offset in range(1, count + 1):
            candidate = (mover + offset) % count
            if not players[candidate].out:
                return candidate
        return None

    def put(mover, piece, mask):
        ps = players[mover]
        root.occ |= mask
        ps.own |= mask
        if piece[2] == "connector":
            ps.conn |= mask
        piece[3] = True
        ps.score += piece[1]
        ps.started = True
        placed[mover] |= bit_of[id(piece)]
        return placed[mover] == full_mask[mover]

    def take(mover, piece, mask, was_started):
        ps = players[mover]
        root.occ ^= mask
        ps.own ^= mask
        if piece[2] == "connector":
            ps.conn ^= mask
        piece[3] = False
        ps.score -= piece[1]
        ps.started = was_started
        placed[mover] ^= bit_of[id(piece)]

    def solve(mover, alpha, beta):
        nodes[0] += 1
        if nodes[0] > ENDGAME_NODES or (nodes[0] & 63 == 0 and time.monotonic() > deadline):
            raise _Abort
        key = (root.occ, mover, tuple([(p.own, p.conn, p.out) for p in players]), tuple(placed))
        stored = table.get(key)
        first = None
        if stored is not None:
            value, kind, first = stored
            if kind == "exact":
                return value
            if kind == "lower" and value >= beta:
                return value
            if kind == "upper" and value <= alpha:
                return value
        maximizing = mover == me
        original = (alpha, beta)
        best = -10 ** 9 if maximizing else 10 ** 9
        best_key = None
        any_move = False
        ps = players[mover]

        def candidates():
            if first is not None:
                yield next(p for p in ps.pieces if p[0] == first[0]), first[1]
            for piece, mask in generate_moves(root, mover, largest_first=True):
                if first is not None and piece[0] == first[0] and mask == first[1]:
                    continue
                yield piece, mask

        for piece, mask in candidates():
            any_move = True
            was_started = ps.started
            if put(mover, piece, mask):
                # somebody used their whole piece set: the new set is random, so stop here and
                # count the score as it stands
                value = terminal()
            else:
                value = solve(next_mover(mover), alpha, beta)
            take(mover, piece, mask, was_started)
            if maximizing:
                if value > best:
                    best, best_key = value, (piece[0], mask)
                alpha = max(alpha, best)
            else:
                if value < best:
                    best, best_key = value, (piece[0], mask)
                beta = min(beta, best)
            if alpha >= beta:
                break
        if not any_move:
            ps.out = True
            nxt = next_mover(mover)
            best = terminal() if nxt is None else solve(nxt, alpha, beta)
            ps.out = False
            best_key = None
        if best <= original[0]:
            table[key] = (best, "upper", best_key)
        elif best >= original[1]:
            table[key] = (best, "lower", best_key)
        else:
            table[key] = (best, "exact", best_key)
        return best

    try:
        best_value = None
        best_move = None
        for name, mask in ordered_moves:
            piece = next(p for p in players[me].pieces if p[0] == name)
            was_started = players[me].started
            if put(me, piece, mask):
                value = terminal()
            else:
                floor = -10 ** 9 if (best_value is None or values is not None) else best_value - 1
                value = solve(next_mover(me), floor, 10 ** 9)
            take(me, piece, mask, was_started)
            if values is not None:
                values[(name, mask)] = value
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


def _cells(mask, stride):
    return [[cell // stride, cell % stride] for cell in iter_bits(mask)]


def search_move(state, index, weights=None, rng=random, seconds=SEARCH_SECONDS, info=None):
    """Pick (piece_name, mask) for the player with lookahead, or None when there is no legal move.

    ``info``, if given, is filled with what the bot looked at (for the game log): which path decided
    the move, the candidates with their values, and how long it took.
    """
    weights = weights or DEFAULT_WEIGHTS
    started = time.monotonic()
    deadline = started + seconds
    diag = info if info is not None else {}
    stride = state.geo.stride

    def done(move, path):
        diag["path"] = path
        diag["seconds"] = round(time.monotonic() - started, 3)
        return move

    ranked, killed = rank_moves(state, index, weights, rng)
    if not ranked:
        return done(None, "no moves")
    diag["legalRanked"] = len(ranked)
    diag["rulebook"] = [
        {"piece": piece[0], "cells": _cells(mask, stride), "total": round(final, 2)}
        for final, piece, mask in ranked[:CANDIDATES]
    ]
    if killed:
        return done(_tie_pick(ranked, rng), "kill")
    if len(ranked) == 1:
        return done(_tie_pick(ranked, rng), "only move")
    if seconds <= 0:
        return done(_tie_pick(ranked, rng), "rulebook only")

    # exact endgame, small positions: solve first
    ordered = [(piece[0], mask) for _, piece, mask in ranked]
    seen = set(ordered)
    for piece, mask in generate_moves(state, index):
        if (piece[0], mask) not in seen:
            ordered.append((piece[0], mask))
            seen.add((piece[0], mask))
    total = _count_moves(state, ENDGAME_LATE_MOVES)
    if total <= ENDGAME_MAX_MOVES:
        exact = solve_endgame(state, index, ordered, min(deadline, started + ENDGAME_SECONDS))
        if exact is not None:
            return done(exact, "endgame solved")

    # bigger late positions: look ahead briefly, then give the rest of the time to the exact solver
    late = total <= ENDGAME_LATE_MOVES and total > ENDGAME_MAX_MOVES
    extras = []
    ps = state.players[index]
    if SCOUT_CANDIDATES and ps.started and any(p[2] == "scout" and not p[3] for p in ps.pieces):
        taken = {(piece[0], mask) for _, piece, mask in ranked[:CANDIDATES]}
        scout_ranked, _ = rank_moves(state, index, weights, rng, scouts="only")
        extras = [item for item in scout_ranked[:SCOUT_CANDIDATES] if (item[1][0], item[2]) not in taken]
    move, path = _look_ahead(state, index, ranked, extras, weights, rng, started + (ENDGAME_LOOK_SECONDS if late else seconds), diag, stride)
    if late:
        exact = solve_endgame(state, index, ordered, deadline, None, ENDGAME_LATE_MOVES)
        if exact is not None:
            return done(exact, "endgame solved")
    return done(move, path)


def _look_ahead(state, index, ranked, extras, weights, rng, deadline, diag, stride):
    """The lookahead proper; returns (move, path name)."""
    ctx = _Context(weights, rng)
    entries = [
        {"move": (piece[0], mask), "prior": final, "a": None, "b": None, "c": None}
        for final, piece, mask in list(ranked[:CANDIDATES]) + list(extras)
    ]

    def blended(entry, key):
        return entry[key] + PRIOR * entry["prior"]

    def report():
        diag["candidates"] = [
            {
                "piece": e["move"][0],
                "cells": _cells(e["move"][1], stride),
                "rulebook": round(e["prior"], 2),
                "oneRound": None if e["a"] is None else round(e["a"], 2),
                "twoRounds": None if e["b"] is None else round(e["b"], 2),
                "threeRounds": None if e["c"] is None else round(e["c"], 2),
            }
            for e in entries
        ]

    # phase A: one full round ahead for every candidate
    timed_out = False
    try:
        for entry in entries:
            child = clone_state(state)
            _play(child, index, entry["move"][0], entry["move"][1], rng)
            entry["a"] = expected_value(ctx, child, index, 1, deadline)
    except _Timeout:
        timed_out = True
    scored = [e for e in entries if e["a"] is not None]
    if not scored:
        report()
        diag["timedOut"] = True
        return _tie_pick(ranked, rng), "rulebook (ran out of time)"
    scored.sort(key=lambda e: blended(e, "a"), reverse=True)

    # phase B: two full rounds ahead for the best few, best first
    try:
        for entry in scored[:PHASE_B_KEEP]:
            child = clone_state(state)
            _play(child, index, entry["move"][0], entry["move"][1], rng)
            entry["b"] = expected_value(ctx, child, index, 2, deadline)
    except _Timeout:
        timed_out = True
    deep = [e for e in scored if e["b"] is not None]
    deep.sort(key=lambda e: blended(e, "b"), reverse=True)

    # phase C: with time to spare, three full rounds ahead for the best of those
    if deep and not timed_out:
        top = deep[:PHASE_C_KEEP]
        try:
            for entry in top:
                child = clone_state(state)
                _play(child, index, entry["move"][0], entry["move"][1], rng)
                entry["c"] = expected_value(ctx, child, index, 3, deadline)
        except _Timeout:
            timed_out = True
        if all(e["c"] is not None for e in top):
            report()
            diag["timedOut"] = timed_out
            diag["cacheSize"] = len(ctx.cache)
            return max(top, key=lambda e: blended(e, "c"))["move"], "three rounds"

    report()
    diag["timedOut"] = timed_out
    diag["cacheSize"] = len(ctx.cache)
    if deep:
        diag["twoRoundCandidates"] = len(deep)
        return deep[0]["move"], "two rounds"
    return scored[0]["move"], "one round"

def snapshot(game, player_id, connector_ids):
    """Copy the live game into a bot State (quick); returns (state, seat index)."""
    state = bots.state_from_game(game, connector_ids)
    index = next(i for i, p in enumerate(game["players"]) if p["id"] == player_id)
    return state, index


def move_from_snapshot(state, index, weights=None, rng=random, seconds=SEARCH_SECONDS):
    """Think about a snapshot (safe to run in a worker thread).

    Returns {"pieceName", "cells", "info"} (``info`` = what the bot looked at, for the game log) or None.
    """
    info = {}
    move = search_move(state, index, weights, rng, seconds, info)
    if move is None:
        return None
    name, mask = move
    return {"pieceName": name, "cells": mask_to_cells(mask, state.geo.stride), "info": info}


def choose_game_move(game, player_id, connector_ids, weights=None, rng=random, seconds=0):
    """Entry point for the live server: returns {"pieceName", "cells"} or None.

    ``seconds`` is the thinking time; 0 plays the one-move rulebook only.
    """
    state, index = snapshot(game, player_id, connector_ids)
    return move_from_snapshot(state, index, weights, rng, seconds)
