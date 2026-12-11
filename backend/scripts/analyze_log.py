"""Read a Tipto game log and show how the moves compare with the bot's rulebook.

Usage (from the backend folder):
    python -m scripts.analyze_log logs/games/<file>.jsonl            # one line per move + summary
    python -m scripts.analyze_log <file> --deep 20                   # also re-search bot moves for 20 s each
    python -m scripts.analyze_log <file> --deep 20 --who human       # re-search the human moves instead
    python -m scripts.analyze_log --latest                           # newest log in logs/games

For every move it shows who played it, the piece, where it ranks in the one-move rulebook
(1 = the rulebook's top choice) and how far its total is below the best.  Once the position is
small enough (``--exact-moves``) the game is solved exactly to the end, and every move is marked with
its true result (win/draw/loss and final score lead with best play from both sides); a move that
gives up ground is flagged MISTAKE.  With ``--deep`` a position is also searched again with a much
longer clock, and the report says where that search would have played something else.
"""

import argparse
import json
import random
from pathlib import Path

from app.game import bots, botsearch
from app.game.board_layouts import get_board_config

LOG_DIR = Path(__file__).resolve().parent.parent / "logs" / "games"


def load(path):
    records = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                records.append(json.loads(line))
    header = next(record for record in records if record["type"] == "game")
    moves = [record for record in records if record["type"] == "move"]
    end = next((record for record in records if record["type"] == "end"), None)
    return header, moves, end


def state_from_record(header, record):
    """Rebuild the bot's State for the position before a logged move."""
    layout = header["settings"].get("boardLayout") or header["layout"]
    config = get_board_config(layout, header["playerCount"])
    geo = bots.get_geometry(config)
    stride = geo.stride
    position = record["position"]

    players = []
    for entry in position["players"]:
        start = entry["start"]
        ps = bots.PlayerState(entry["id"], geo.cell_index(start[0], start[1]) if start else None)
        ps.pieces = [[name, bots.PIECE_SIZE[name], ability, placed] for name, ability, placed in entry["pieces"]]
        ps.score = entry["score"]
        ps.out = entry["out"]
        ps.sets = entry["sets"]
        players.append(ps)

    state = bots.State(geo, players)
    for row, text in enumerate(position["board"]):
        for col, char in enumerate(text):
            if char in "#.":
                continue
            bit = 1 << (row * stride + col)
            state.occ |= bit
            if char.isdigit():
                owner = int(char)
                players[owner].own |= bit
            else:
                owner = ord(char) - ord("a")
                players[owner].own |= bit
                players[owner].conn |= bit
    for ps, entry in zip(players, position["players"]):
        ps.started = entry["sets"] > 0 or any(piece[3] for piece in ps.pieces) or bool(ps.own)
    state.turn = record["mover"]
    return state


def played_move(state, record):
    stride = state.geo.stride
    mask = 0
    for row, col in record["cells"]:
        mask |= 1 << (row * stride + col)
    return record["piece"], mask


def rank_of(state, index, move):
    ranked, _ = bots.rank_moves(state, index, None, random.Random(0))
    for position, (final, piece, mask) in enumerate(ranked, start=1):
        if (piece[0], mask) == move:
            return position, final, ranked[0][0], len(ranked)
    return None, None, ranked[0][0] if ranked else None, len(ranked)


def describe(state, move):
    """Piece name and its cells as (row,col) pairs, so different orientations read differently."""
    name, mask = move
    cells = sorted(divmod(cell, state.geo.stride) for cell in bots.iter_bits(mask))
    return name + " " + "".join(f"({row},{col})" for row, col in cells)


def margin_text(value):
    """Turn an exact endgame value into words: the final score lead, and who wins."""
    if value is None:
        return "?"
    lead = value - botsearch.EXACT_WIN if value >= botsearch.EXACT_WIN else value
    outcome = "win" if value >= botsearch.EXACT_WIN else "draw" if lead == 0 else "loss"
    return f"{outcome} {lead:+d}"


def exact_check(state, index, move, seconds, max_moves):
    """If the position is small enough to solve exactly: (value of the played move, best value, best move)."""
    ordered = [(piece[0], mask) for piece, mask in bots.generate_moves(state, index)]
    if move not in ordered:
        return None
    values = {}
    old_nodes = botsearch.ENDGAME_NODES
    botsearch.ENDGAME_NODES = 400000
    try:
        best = botsearch.solve_endgame(state, index, ordered, __import__("time").monotonic() + seconds, values, max_moves)
    finally:
        botsearch.ENDGAME_NODES = old_nodes
    if best is None or move not in values:
        return None
    return values[move], max(values.values()), best


def analyze(path, deep=0.0, who="bot", show_all=True, exact_seconds=5.0, exact_moves=80):
    header, moves, end = load(path)
    names = [p["name"] for p in header["players"]]
    print(f"{Path(path).name}: {header['layout']} board, {header['playerCount']} players")
    print("  " + ", ".join(f"{i}={n}{' (bot)' if p['isBot'] else ''}" for i, (n, p) in enumerate(zip(names, header['players']))))
    weights = bots.DEFAULT_WEIGHTS
    humans_top1 = humans_top3 = humans_total = 0
    gaps = []
    disagreements = []
    mistakes = []

    for record in moves:
        state = state_from_record(header, record)
        index = record["mover"]
        move = played_move(state, record)
        rank, total, best, shortlist = rank_of(state, index, move)
        exact = exact_check(state, index, move, exact_seconds, exact_moves) if exact_seconds else None
        is_bot = header["players"][index]["isBot"]
        if not is_bot:
            humans_total += 1
            if rank == 1:
                humans_top1 += 1
            if rank is not None and rank <= 3:
                humans_top3 += 1
            if total is not None:
                gaps.append(best - total)
        gap = "" if total is None else f"-{best - total:4.1f}"
        rank_text = "out of list" if rank is None else f"#{rank}/{shortlist}"
        scores = "/".join(str(p["score"]) for p in record["position"]["players"])
        note = ""
        info = record.get("bot")
        if info:
            note = f" [{info.get('path')}, {info.get('seconds')}s]"
        exact_note = ""
        if exact:
            played_value, best_value, best_move = exact
            exact_note = f"  EXACT: played {margin_text(played_value)}"
            if played_value < best_value:
                exact_note += f", best {margin_text(best_value)} with {describe(state, best_move)}  <-- MISTAKE"
                mistakes.append(record["n"])
        line = f"  {record['n']:3d} {names[index]:<10} {record['source']:<7} {describe(state, move):<34} rulebook {rank_text:<12}{gap:>7}  scores {scores}{note}{exact_note}"
        if show_all:
            print(line)
        if deep and ((who == "bot") == is_bot or who == "all"):
            better = botsearch.search_move(state, index, None, random.Random(1), deep)
            if better is not None and better != move:
                disagreements.append(record["n"])
                print(f"      deep search ({deep:g}s) prefers {describe(state, better)} to {describe(state, move)}")

    print()
    if end and end.get("leaderboard"):
        print("final:", ", ".join(f"{e['name']} {e['blocksPlaced']}" for e in end["leaderboard"]))
    if humans_total:
        mean_gap = sum(gaps) / len(gaps) if gaps else 0.0
        print(f"human moves: {humans_total}; rulebook top choice {humans_top1}, within top 3 {humans_top3}; "
              f"average distance below the best total {mean_gap:.1f}")
    if exact_seconds:
        print(f"moves that lose ground by exact search (only positions small enough to solve): {mistakes}")
    if deep:
        print(f"deep search disagreed on {len(disagreements)} of the examined moves: {disagreements}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("log", nargs="?", help="path to a .jsonl game log")
    parser.add_argument("--latest", action="store_true", help="use the newest log in logs/games")
    parser.add_argument("--deep", type=float, default=0.0, help="seconds of search for the second opinion")
    parser.add_argument("--who", choices=("bot", "human", "all"), default="bot", help="whose moves --deep re-searches")
    parser.add_argument("--exact", type=float, default=5.0, help="seconds per position for the exact endgame check (0 = off)")
    parser.add_argument("--exact-moves", type=int, default=80, help="solve exactly when all players together have at most this many legal moves")
    parser.add_argument("--quiet", action="store_true", help="only print the summary and disagreements")
    args = parser.parse_args()
    if args.latest or not args.log:
        files = sorted(LOG_DIR.glob("*.jsonl"))
        if not files:
            raise SystemExit(f"no logs in {LOG_DIR}")
        path = files[-1]
    else:
        path = Path(args.log)
    analyze(path, args.deep, args.who, not args.quiet, args.exact, args.exact_moves)


if __name__ == "__main__":
    main()
