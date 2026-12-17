"""Bot players for Tipto.

One bot, one set of weights.  Each turn it scores every legal move on ten
criteria (points, blocking, new options, territory, ...) and plays the best
total.  The full rules are written up in the "Tipto bot: move-quality
rulebook"; the criterion numbers S1..S10 below match that document.

Everything here is pure Python and independent of the web server, so the same
code runs inside the live game and inside the headless simulator
(``app/game/botsim.py``).

Board layout used by the bitboards: cell (row, col) is bit ``row * S + col``
where ``S = width + 1``.  The extra column is never playable, so shifting a
mask left or right by one can never wrap onto the next row.
"""

import random

from app.game.pieces import ALL_PIECES



# --------------------------------------------------------------------------
# Piece shapes
# --------------------------------------------------------------------------

def _orientations(cells):
    seen = set()
    result = []
    for flipped in (False, True):
        flipped_cells = [(r, -c if flipped else c) for r, c in cells]
        for rotation in (0, 90, 180, 270):
            rotated = []
            for r, c in flipped_cells:
                if rotation == 90:
                    rotated.append((-c, r))
                elif rotation == 180:
                    rotated.append((-r, -c))
                elif rotation == 270:
                    rotated.append((c, -r))
                else:
                    rotated.append((r, c))
            min_r = min(r for r, _ in rotated)
            min_c = min(c for _, c in rotated)
            normalized = tuple(sorted((r - min_r, c - min_c) for r, c in rotated))
            if normalized not in seen:
                seen.add(normalized)
                result.append(normalized)
    return result


PIECE_NAMES = [piece.name for piece in ALL_PIECES]
PIECE_SIZE = {piece.name: len(piece.cells) for piece in ALL_PIECES}
_PIECE_ORIENTATIONS = {piece.name: _orientations(piece.cells) for piece in ALL_PIECES}


# --------------------------------------------------------------------------
# Geometry (one per board layout, cached)
# --------------------------------------------------------------------------

class Geometry:
    __slots__ = ("width", "height", "stride", "playable", "orients", "flat")

    def __init__(self, width, height, cells):
        self.width = width
        self.height = height
        self.stride = width + 1
        stride = self.stride
        self.playable = 0
        for x, y in cells:
            self.playable |= 1 << (y * stride + x)
        self.orients = {}
        for name, orientations in _PIECE_ORIENTATIONS.items():
            entries = []
            for cells_ in orientations:
                max_r = max(r for r, _ in cells_)
                max_c = max(c for _, c in cells_)
                base = 0
                for r, c in cells_:
                    base |= 1 << (r * stride + c)
                entries.append((cells_, max_r, max_c, base))
            self.orients[name] = entries
        # for each piece: (row offset, column offset, mask at the top-left corner) for every way of
        # laying one of its cells on an anchor cell
        self.flat = {
            name: [
                (delta_r, delta_c, base)
                for cells_, _, _, base in entries
                for delta_r, delta_c in cells_
            ]
            for name, entries in self.orients.items()
        }

    def cell_index(self, row, col):
        return row * self.stride + col


_GEOMETRY_CACHE = {}


def get_geometry(board_config):
    key = (board_config["id"], board_config["width"], board_config["height"])
    geometry = _GEOMETRY_CACHE.get(key)
    if geometry is None:
        geometry = Geometry(board_config["width"], board_config["height"], board_config["cells"])
        _GEOMETRY_CACHE[key] = geometry
    return geometry


# --------------------------------------------------------------------------
# Bit helpers
# --------------------------------------------------------------------------

def edge_spread(mask, stride):
    return (mask << 1) | (mask >> 1) | (mask << stride) | (mask >> stride)


def diag_spread(mask, stride):
    return (mask << (stride + 1)) | (mask << (stride - 1)) | (mask >> (stride + 1)) | (mask >> (stride - 1))


def iter_bits(mask):
    while mask:
        low = mask & -mask
        yield low.bit_length() - 1
        mask ^= low


# --------------------------------------------------------------------------
# State
# --------------------------------------------------------------------------

class PlayerState:
    __slots__ = ("pid", "start", "started", "own", "conn", "pieces", "score", "out", "sets")

    def __init__(self, pid, start):
        self.pid = pid
        self.start = start
        self.started = False
        self.own = 0
        self.conn = 0
        # [name, size, ability, placed]
        self.pieces = []
        self.score = 0
        self.out = False
        self.sets = 0

    def placed_in_set(self):
        return sum(1 for piece in self.pieces if piece[3])

    def unplaced(self):
        return [piece for piece in self.pieces if not piece[3]]


class State:
    __slots__ = ("geo", "occ", "players", "turn")

    def __init__(self, geo, players):
        self.geo = geo
        self.occ = 0
        self.players = players
        self.turn = 0


def assign_abilities(pieces, previous=None, rng=random):
    """Pick this set's scout and connector the way make_piece_set does."""
    names = [piece[0] for piece in pieces]
    if previous:
        choices = [
            (scout, connector)
            for scout in names for connector in names
            if scout != connector
            and scout != previous.get("scout")
            and connector != previous.get("connector")
        ]
        scout, connector = rng.choice(choices)
    else:
        scout, connector = rng.sample(names, 2)
    for piece in pieces:
        piece[2] = "scout" if piece[0] == scout else "connector" if piece[0] == connector else None


def fresh_pieces(previous_abilities=None, rng=random):
    pieces = [[name, PIECE_SIZE[name], None, False] for name in PIECE_NAMES]
    assign_abilities(pieces, previous_abilities, rng)
    return pieces


def state_from_game(game, connector_ids):
    """Build a State from the live game dict.

    ``connector_ids`` maps player id -> set of board pieceIds that are connectors.
    """
    config = game["boardConfig"]
    geo = get_geometry(config)
    stride = geo.stride
    players = []
    index_by_id = {}
    for player in game["players"]:
        start = player["startPosition"]
        start_cell = geo.cell_index(start["row"], start["col"]) if start else None
        ps = PlayerState(player["id"], start_cell)
        ps.started = player.get("completedSets", 0) > 0 or any(p["placed"] for p in player["pieces"])
        ps.pieces = [
            [p["name"], len(p["cells"]), p.get("ability"), p["placed"]]
            for p in player["pieces"]
        ]
        ps.score = player.get("completedBlocks", 0) + sum(
            len(p["cells"]) for p in player["pieces"] if p["placed"]
        )
        ps.out = bool(player.get("isOutOfMoves"))
        ps.sets = player.get("completedSets", 0)
        index_by_id[player["id"]] = len(players)
        players.append(ps)

    state = State(geo, players)
    grid = game["board"].get_grid()
    for row_index, row in enumerate(grid):
        for col_index, cell in enumerate(row):
            if not cell.get("occupied"):
                continue
            bit = 1 << (row_index * stride + col_index)
            state.occ |= bit
            owner = index_by_id.get(cell.get("player"))
            if owner is None:
                continue
            players[owner].own |= bit
            if cell.get("pieceId") in connector_ids.get(cell.get("player"), ()):
                players[owner].conn |= bit
    current = game["players"][game["currentTurnIndex"]]["id"] if game["players"] else None
    state.turn = index_by_id.get(current, 0)
    return state


# --------------------------------------------------------------------------
# Move generation
# --------------------------------------------------------------------------

def free_cells_for(state, index):
    """Empty playable cells the player may cover (other players' unused start squares are reserved)."""
    reserved = 0
    for other_index, other in enumerate(state.players):
        if other_index != index and not other.started and other.start is not None:
            reserved |= 1 << other.start
    return state.geo.playable & ~state.occ & ~reserved


def regular_anchors(stride, free, own, conn):
    """Cells a regular piece may cover to connect: diagonal to my pieces or beside my connector,
    never beside my own non-connector pieces."""
    nonconn = own & ~conn
    return free & (diag_spread(own, stride) | edge_spread(conn, stride)) & ~edge_spread(nonconn, stride)


def _placements_at(geo, name, anchor_cells, free):
    """Every distinct legal mask for the piece that covers at least one anchor cell.

    No bounds checks are needed beyond the negative offsets: every placement that leaves the board
    covers the never-playable spacer column or a cell outside the grid, so it fails the free test.
    """
    stride = geo.stride
    flat = geo.flat[name]
    seen = set()
    for anchor in anchor_cells:
        anchor_row, anchor_col = divmod(anchor, stride)
        for delta_r, delta_c, base in flat:
            off_r = anchor_row - delta_r
            off_c = anchor_col - delta_c
            if off_r < 0 or off_c < 0:
                continue
            mask = base << (off_r * stride + off_c)
            if mask & free == mask and mask not in seen:
                seen.add(mask)
                yield mask


def _has_placement(geo, name, anchor_cells, free, forbidden):
    """Is there at least one legal mask? ``forbidden`` = cells (my non-connector pieces) the piece may not
    touch by an edge, 0 when the piece is free to touch them."""
    stride = geo.stride
    flat = geo.flat[name]
    for anchor in anchor_cells:
        anchor_row, anchor_col = divmod(anchor, stride)
        for delta_r, delta_c, base in flat:
            off_r = anchor_row - delta_r
            off_c = anchor_col - delta_c
            if off_r < 0 or off_c < 0:
                continue
            mask = base << (off_r * stride + off_c)
            if mask & free == mask and not (forbidden and edge_spread(mask, stride) & forbidden):
                return True
    return False


def piece_anchor_cells(state, index, piece, free, sample_scout=None, rng=random, cache=None):
    ps = state.players[index]
    stride = state.geo.stride
    if not ps.started:
        return [ps.start]
    ability = piece[2]
    if ability == "connector":
        return list(iter_bits(free & (diag_spread(ps.own, stride) | edge_spread(ps.own, stride))))
    if ability == "scout":
        usable = free & ~edge_spread(ps.own & ~ps.conn, stride)
        cells = list(iter_bits(usable))
        if sample_scout is not None and len(cells) > sample_scout:
            real = set(iter_bits(regular_anchors(stride, free, ps.own, ps.conn)))
            cells = list(real | set(rng.sample(cells, sample_scout)))
        return cells
    if cache is not None:
        cells = cache.get("regular")
        if cells is None:
            cells = cache["regular"] = list(iter_bits(regular_anchors(stride, free, ps.own, ps.conn)))
        return cells
    return list(iter_bits(regular_anchors(stride, free, ps.own, ps.conn)))


def generate_moves(state, index, piece_names=None, sample_scout=None, rng=random, largest_first=False):
    """Yield (piece, mask) for every legal move of the player (scout placements optionally sampled)."""
    ps = state.players[index]
    geo = state.geo
    stride = geo.stride
    free = free_cells_for(state, index)
    nonconn = ps.own & ~ps.conn
    cache = {}
    pieces = sorted(ps.pieces, key=lambda item: -item[1]) if largest_first else ps.pieces
    for piece in pieces:
        if piece[3] or (piece_names is not None and piece[0] not in piece_names):
            continue
        anchors = piece_anchor_cells(state, index, piece, free, sample_scout, rng, cache)
        check_forbidden = ps.started and piece[2] != "connector" and nonconn
        for mask in _placements_at(geo, piece[0], anchors, free):
            if check_forbidden and edge_spread(mask, stride) & nonconn:
                continue
            yield piece, mask


def fitting_names(state, index, names):
    """Of the given unplaced piece names, those that have at least one legal placement."""
    ps = state.players[index]
    geo = state.geo
    stride = geo.stride
    free = free_cells_for(state, index)
    nonconn = ps.own & ~ps.conn
    forbidden_all = nonconn
    cache = {}
    found = []
    for piece in ps.pieces:
        if piece[3] or piece[0] not in names:
            continue
        anchors = piece_anchor_cells(state, index, piece, free, None, random, cache)
        forbidden = forbidden_all if ps.started and piece[2] != "connector" else 0
        if _has_placement(geo, piece[0], anchors, free, forbidden):
            found.append(piece[0])
    return found


def has_move(state, index):
    ps = state.players[index]
    geo = state.geo
    stride = geo.stride
    free = free_cells_for(state, index)
    nonconn = ps.own & ~ps.conn
    forbidden_all = nonconn
    cache = {}
    for piece in sorted((p for p in ps.pieces if not p[3]), key=lambda p: p[1]):
        anchors = piece_anchor_cells(state, index, piece, free, None, random, cache)
        forbidden = forbidden_all if ps.started and piece[2] != "connector" else 0
        if _has_placement(geo, piece[0], anchors, free, forbidden):
            return True
    return False


def mask_to_cells(mask, stride):
    return [{"row": cell // stride, "col": cell % stride} for cell in iter_bits(mask)]


# --------------------------------------------------------------------------
# Applying moves (used by the simulator; the live server uses its own engine)
# --------------------------------------------------------------------------

def apply_move(state, index, piece_name, mask, rng=random):
    ps = state.players[index]
    piece = next(p for p in ps.pieces if p[0] == piece_name)
    state.occ |= mask
    ps.own |= mask
    if piece[2] == "connector":
        ps.conn |= mask
    piece[3] = True
    ps.score += piece[1]
    ps.started = True
    if all(p[3] for p in ps.pieces):
        previous = {p[2]: p[0] for p in ps.pieces if p[2]}
        ps.pieces = fresh_pieces(previous, rng)
        ps.sets += 1
    for other_index, other in enumerate(state.players):
        if not other.out and not has_move(state, other_index):
            other.out = True
    for offset in range(1, len(state.players) + 1):
        candidate = (state.turn + offset) % len(state.players)
        if not state.players[candidate].out:
            state.turn = candidate
            break


def voronoi(stride, free, sources):
    """Chebyshev multi-source flood fill: cells each source set reaches strictly first."""
    counts = [0] * len(sources)
    current = [source & free for source in sources]
    claimed = 0
    for _ in range(60):
        once = 0
        twice = 0
        for front in current:
            twice |= once & front
            once |= front
        current = [front & ~twice for front in current]
        claimed |= once
        grew = False
        for index, front in enumerate(current):
            if front:
                counts[index] += front.bit_count()
                grew = True
        if not grew:
            break
        next_fronts = []
        for front in current:
            spread = (
                front | (front << 1) | (front >> 1) | (front << stride) | (front >> stride)
                | (front << (stride + 1)) | (front << (stride - 1))
                | (front >> (stride + 1)) | (front >> (stride - 1))
            )
            next_fronts.append(spread & free & ~claimed)
        current = next_fronts
    return counts


# --------------------------------------------------------------------------
# Move quality (the rulebook)
# --------------------------------------------------------------------------
#
# Each turn the bot scores every legal move on ten criteria, adds them up with
# fixed weights and plays the best total.  The weights add up to 100, so a
# perfect move scores 100.  Criterion numbers (S1..S10) match the rulebook.

DEFAULT_WEIGHTS = {
    "points": 30,              # S1  squares covered
    "block": 20,               # S2  percent of opponents' spots covered
    "territory": 10,           # S4  shift in my share of the board
    "new_options": 8,          # S3  net change in my own spots
    "potential_kept": 8,       # S5  my remaining pieces that still have a home
    "opponent_potential": 8,   # S7  opponents' placeable pieces removed
    "urgency": 6,              # S6  use the piece that is running out of places
    "connector_early": 4,      # S10 Connector placed early in open space
    "dead_cells": 3,           # S8  penalty for walling off empty cells
    "exposed": 3,              # S9  penalty for spots an opponent can cover next turn
}

HEAVY_KEEP = 30        # territory, potential kept and opponent potential are only computed for the best 30
SCOUT_SAMPLE = 70      # how many anchor cells a Scout is tried at (it can go almost anywhere)
MAX_SIZE = 5           # largest piece, used to scale Points
NEW_OPTIONS_FULL = 8   # net spots that earn a full S3 score
TERRITORY_FULL = 0.05  # share shift that earns a full S4 score
KILL_ALONE_ONLY = True # H1 applies only when exactly one opponent is still in the game (1v1)
SCOUT_GATE = 2         # H3: the Scout is considered when the bot has at most this many spots
SAFE_SPOTS = 2         # H2 (spot count, used for predicting opponents): spots to keep (1 when the Scout is still in hand)
SAFETY = "danger"      # H2 for the bot's own choice: "danger" (no move may be killable by one reply), "count" or "both"
DANGER_CHECK = 16      # how many of the best moves are checked for danger
TIE_STEP = 0.5         # totals are rounded to this before ties are broken at random


def _clamp(value, low, high):
    return max(low, min(high, value))


def spots_of(state, index):
    """The player's spots (rulebook section 2). A player who hasn't started has only their start square."""
    ps = state.players[index]
    if not ps.started:
        return (1 << ps.start) if ps.start is not None else 0
    return regular_anchors(state.geo.stride, free_cells_for(state, index), ps.own, ps.conn)


def _non_scout_names(ps):
    return {piece[0] for piece in ps.pieces if not piece[3] and piece[2] != "scout"}


def piece_fits(state, index):
    """{piece name: OR of every legal placement mask} for the player's unplaced non-Scout pieces."""
    ps = state.players[index]
    names = _non_scout_names(ps)
    covers = {}
    for piece, mask in generate_moves(state, index, names):
        covers[piece[0]] = covers.get(piece[0], 0) | mask
    return covers


def opponent_profile(state, index):
    """What an opponent could do right now: (OR of all their placement masks, {fitting piece: size})."""
    ps = state.players[index]
    covers = piece_fits(state, index)
    sizes = {piece[0]: piece[1] for piece in ps.pieces}
    cover = 0
    fitting = {}
    for name, mask in covers.items():
        cover |= mask
        fitting[name] = sizes[name]
    return cover, fitting


def _fit_still_exists(state, index, names):
    """Of the given piece names, those that still have at least one legal placement."""
    return fitting_names(state, index, set(names))


def _my_potential_after(state, index, piece, mask):
    """S5: share of my other unplaced non-Scout pieces (by size) that still have a home after this move."""
    ps = state.players[index]
    others = [p for p in ps.pieces if not p[3] and p is not piece and p[2] != "scout"]
    total = sum(p[1] for p in others)
    if total == 0:
        return 100.0
    saved = (state.occ, ps.own, ps.conn, ps.started)
    state.occ |= mask
    ps.own |= mask
    if piece[2] == "connector":
        ps.conn |= mask
    ps.started = True
    try:
        fitting = set(_fit_still_exists(state, index, [p[0] for p in others]))
    finally:
        state.occ, ps.own, ps.conn, ps.started = saved
    return 100.0 * sum(p[1] for p in others if p[0] in fitting) / total


def _opponent_potential_loss(state, opponent_data, mask):
    """S7: summed percent of each opponent's placeable piece size removed by this move (capped at 100)."""
    saved = state.occ
    state.occ |= mask
    loss = 0.0
    try:
        for index, _, fitting in opponent_data:
            before = sum(fitting.values())
            if before <= 0:
                continue
            still = _fit_still_exists(state, index, list(fitting))
            after = sum(fitting[name] for name in still)
            loss += (before - after) / before
    finally:
        state.occ = saved
    return min(100.0, 100.0 * loss)


def _opponent_has_no_move_after(state, index, mask):
    saved = state.occ
    state.occ |= mask
    try:
        return not has_move(state, index)
    finally:
        state.occ = saved


def _demote_killable(state, index, scored, after_spots, rivals, scout_in_hand):
    """Rule H2: move to the back of the list every move after which one opponent move could leave me
    without any spot (so without a move): I would be out of the game for good.

    Only the best DANGER_CHECK moves are checked.  Moves are never removed, so a position where every
    move is risky still gets an answer.  Holding the Scout makes me safe (it can go anywhere).
    """
    opponent_masks = None
    safe, risky = [], []
    for position, entry in enumerate(scored):
        if position >= DANGER_CHECK:
            safe.append(entry)
            continue
        _, piece, mask = entry
        spots = after_spots.get((piece[0], mask), 0)
        if scout_in_hand and piece[2] != "scout":
            safe.append(entry)
            continue
        count = spots.bit_count()
        if count > MAX_SIZE:
            safe.append(entry)
            continue
        if count == 0:
            risky.append(entry)
            continue
        if opponent_masks is None:
            opponent_masks = [
                m for j in rivals for _, m in generate_moves(state, j)
            ]
        if any(not (m & mask) and not (spots & ~m) for m in opponent_masks):
            risky.append(entry)
        else:
            safe.append(entry)
    return safe + risky if safe else scored


def choose_move(state, index, weights=None, rng=random):
    """Pick (piece_name, mask) for the player, or None when there is no legal move."""
    ranked, _ = rank_moves(state, index, weights, rng)
    if not ranked:
        return None
    rounded = [(round(final / TIE_STEP) * TIE_STEP, piece, mask) for final, piece, mask in ranked]
    best = max(item[0] for item in rounded)
    piece, mask = rng.choice([(item[1], item[2]) for item in rounded if item[0] == best])
    return piece[0], mask


def rank_moves(state, index, weights=None, rng=random, heavy_keep=HEAVY_KEEP, exposure=True, scouts="gate"):
    """Score the player's moves with the rulebook.

    Returns ``(ranked, killed)``: ``ranked`` is a list of ``(total, piece, mask)`` sorted best first
    (empty when there is no legal move) and ``killed`` says the list holds only moves that eliminate
    an opponent (rule H1).  ``exposure=False`` skips the Exposed-spots criterion (S9, treated as 0),
    which saves about half the time; the lookahead uses it when predicting opponents.
    ``scouts``: "gate" (Scout moves only when rule H3 opens the gate), "also" (Scout moves are always
    ranked with the rest) or "only" (rank just the Scout's moves).
    """
    weights = weights or DEFAULT_WEIGHTS
    ps = state.players[index]
    geo = state.geo
    stride = geo.stride

    free = free_cells_for(state, index)
    own, conn = ps.own, ps.conn
    nonconn = own & ~conn
    diag_own = diag_spread(own, stride)
    conn_edge = edge_spread(conn, stride)
    forbidden = edge_spread(nonconn, stride)
    started = ps.started
    my_spots_before = spots_of(state, index)
    n_before = my_spots_before.bit_count() if started else 0

    remaining = [p for p in ps.pieces if not p[3]]
    scout_in_hand = any(p[2] == "scout" for p in remaining)
    only_piece_left = len(remaining) == 1
    placed_in_set = ps.placed_in_set()

    # ---- candidates: every legal non-Scout move, plus Scout moves only when H3 opens the gate
    non_scout = _non_scout_names(ps)
    candidates = list(generate_moves(state, index, non_scout)) if scouts != "only" else []
    gate_open = started and n_before <= SCOUT_GATE
    if scouts in ("also", "only") and started:
        gate_open = True
    scout_moves = []
    if scout_in_hand and (gate_open or not candidates or only_piece_left):
        scout_names = {p[0] for p in remaining if p[2] == "scout"}
        scout_moves = list(generate_moves(state, index, scout_names, sample_scout=SCOUT_SAMPLE, rng=rng))
    candidates.extend(scout_moves)
    if not candidates:
        return [], False

    # fit(piece): number of my spots that some legal placement of the piece covers (Scout excluded)
    covers = {}
    for piece, mask in candidates:
        if piece[2] != "scout":
            covers[piece[0]] = covers.get(piece[0], 0) | mask
    fit = {name: max(1, (cover & my_spots_before).bit_count()) for name, cover in covers.items()}

    # ---- what the opponents look like right now
    opponents = []          # (index, spots) for opponents who have started and still have spots
    opponent_data = []      # (index, cover, fitting) for S7 / S9
    cover_union = 0
    for other_index, other in enumerate(state.players):
        if other_index == index or other.out or not other.started:
            continue
        spots = spots_of(state, other_index)
        if exposure:
            cover, fitting = opponent_profile(state, other_index)
        else:
            cover = 0
            names = _non_scout_names(other)
            sizes = {piece[0]: piece[1] for piece in other.pieces}
            fitting = {name: sizes[name] for name in fitting_names(state, other_index, names)}
        cover_union |= cover
        opponent_data.append((other_index, cover, fitting))
        if spots:
            opponents.append((other_index, spots, spots.bit_count()))

    # territory sources before the move (everyone still in the game)
    all_free = geo.playable & ~state.occ
    rivals = [i for i, other in enumerate(state.players) if i != index and not other.out]
    rival_spots = {i: spots_of(state, i) for i in rivals}
    counts_before = voronoi(stride, all_free, [my_spots_before] + [rival_spots[i] for i in rivals])
    total_before = sum(counts_before)
    share_before = counts_before[0] / total_before if total_before else 0.0

    isolated_before = (all_free & ~edge_spread(all_free, stride)).bit_count()

    w = weights
    cheap = []
    kills = []
    for piece, mask in candidates:
        name, size, ability, _ = piece
        edges = edge_spread(mask, stride)
        diags = diag_spread(mask, stride)
        free_after = free & ~mask
        if ability == "connector":
            conn_edge_after = conn_edge | edges
            forbidden_after = forbidden
        else:
            conn_edge_after = conn_edge
            forbidden_after = forbidden | edges
        spots_after = free_after & (diag_own | diags | conn_edge_after) & ~forbidden_after
        n_after = spots_after.bit_count()

        s1 = 100.0 * size / MAX_SIZE

        block = 0.0
        possible_kill = []
        for other_index, spots, count in opponents:
            block += (spots & mask).bit_count() / count
            if not (spots & ~mask):
                possible_kill.append(other_index)
        s2 = min(100.0, 100.0 * block)

        s3 = 100.0 * _clamp((n_after - n_before) / NEW_OPTIONS_FULL, -1.0, 1.0)

        s6 = 0.0 if ability == "scout" else 100.0 / fit.get(name, 1)

        open_after = all_free & ~mask
        dead = max(0, (open_after & ~edge_spread(open_after, stride)).bit_count() - isolated_before)
        s8 = -100.0 * min(1.0, dead / 4.0)

        s9 = -100.0 * (spots_after & cover_union).bit_count() / n_after if n_after else 0.0

        s10 = 0.0
        if ability == "connector" and placed_in_set <= 2:
            if (edges & free_after & ~forbidden_after).bit_count() >= 3:
                s10 = 100.0

        total = (
            w["points"] * s1 + w["block"] * s2 + w["new_options"] * s3 + w["urgency"] * s6
            + w["dead_cells"] * s8 + w["exposed"] * s9 + w["connector_early"] * s10
        ) / 100.0
        entry = (total, piece, mask, spots_after, n_after, (s1, s2, s3, s6, s8, s9, s10))
        cheap.append(entry)
        # H1: a move that leaves some opponent with no spots might eliminate them
        if possible_kill and any(_opponent_has_no_move_after(state, i, mask) for i in possible_kill):
            kills.append(entry)

    # ---- hard rules
    kill_rule = bool(kills) and (len(rivals) == 1 or not KILL_ALONE_ONLY)
    if kill_rule:
        pool = kills
    elif exposure and SAFETY == "danger":
        pool = cheap
    else:
        floor = 1 if scout_in_hand else SAFE_SPOTS
        safe = [entry for entry in cheap if entry[4] >= floor or len(remaining) == 1 and entry[1] is remaining[0]]
        pool = safe or cheap

    pool.sort(key=lambda entry: entry[0], reverse=True)
    finalists = pool[:heavy_keep]

    # ---- heavy criteria for the finalists: S4, S5, S7
    rival_sources_after = [rival_spots[i] for i in rivals]
    scored = []
    after_spots = {}
    for total, piece, mask, spots_after, _, _ in finalists:
        after_spots[(piece[0], mask)] = spots_after
        free_after_all = all_free & ~mask
        counts = voronoi(
            stride, free_after_all, [spots_after] + [spots & ~mask for spots in rival_sources_after]
        )
        denominator = sum(counts)
        share_after = counts[0] / denominator if denominator else 0.0
        s4 = 100.0 * _clamp((share_after - share_before) / TERRITORY_FULL, -1.0, 1.0)
        s5 = _my_potential_after(state, index, piece, mask)
        s7 = _opponent_potential_loss(state, opponent_data, mask)
        final = total + (w["territory"] * s4 + w["potential_kept"] * s5 + w["opponent_potential"] * s7) / 100.0
        scored.append((final, piece, mask))

    scored.sort(key=lambda item: item[0], reverse=True)
    if exposure and SAFETY in ("danger", "both") and len(remaining) > 1 and not kill_rule:
        scored = _demote_killable(state, index, scored, after_spots, rivals, scout_in_hand)
    return scored, kill_rule


def random_move(state, index, rng=random):
    """The old behaviour: shuffle the pieces, take a random legal placement of the first that fits."""
    ps = state.players[index]
    pieces = [p for p in ps.pieces if not p[3]]
    rng.shuffle(pieces)
    for piece in pieces:
        chosen = None
        count = 0
        for _, mask in generate_moves(state, index, {piece[0]}):
            count += 1
            if rng.randrange(count) == 0:
                chosen = mask
        if chosen is not None:
            return piece[0], chosen
    return None


def choose_game_move(game, player_id, connector_ids, weights=None, rng=random):
    """Entry point for the live server: returns {"pieceName", "cells"} or None."""
    state = state_from_game(game, connector_ids)
    index = next(i for i, p in enumerate(game["players"]) if p["id"] == player_id)
    move = choose_move(state, index, weights, rng)
    if move is None:
        return None
    name, mask = move
    return {"pieceName": name, "cells": mask_to_cells(mask, state.geo.stride)}
