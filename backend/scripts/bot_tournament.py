"""Run bot-vs-bot tournaments headlessly.

Usage (from the backend folder):
    python -m scripts.bot_tournament                      # default matchups
    python -m scripts.bot_tournament --games 40
    python -m scripts.bot_tournament --matchup bot random random

Seat kinds are the keys of ``botsim.POLICIES``: "random", "bot" (the one-move rulebook) and
"search" (the rulebook plus lookahead; it thinks for ``botsim.SEARCH_SECONDS`` per move, 0.3 s by default,
so games with "search" seats are much slower).
"""

import argparse
import itertools
import random
import time
from multiprocessing import Pool

from app.game import botsim

LAYOUTS = ("square", "irregular", "rooms")


def _play(args):
    kinds, layout, seed = args
    rng = random.Random(seed)
    result = botsim.play_game(list(kinds), layout, rng)
    return kinds, result["scores"]


def run_matchup(kinds, games, seed=0, layouts=LAYOUTS, workers=2):
    """Play ``games`` games per layout, rotating seat order. Returns per-kind stats."""
    jobs = []
    seats = list(kinds)
    count = 0
    for layout in layouts:
        for game_number in range(games):
            order = seats[game_number % len(seats):] + seats[:game_number % len(seats)]
            jobs.append((tuple(order), layout, seed * 100003 + count))
            count += 1
    totals = {}
    for kind in set(seats):
        totals[kind] = {"wins": 0.0, "score": 0.0, "seats": 0}
    with Pool(workers) as pool:
        for order, scores in pool.imap_unordered(_play, jobs, chunksize=2):
            best = max(scores)
            winners = [i for i, s in enumerate(scores) if s == best]
            for position, kind in enumerate(order):
                totals[kind]["score"] += scores[position]
                totals[kind]["seats"] += 1
                if position in winners:
                    totals[kind]["wins"] += 1.0 / len(winners)
    return totals, len(jobs)


def report(kinds, totals, total_games):
    line = []
    for kind in dict.fromkeys(kinds):
        t = totals[kind]
        seats = max(t["seats"], 1)
        line.append(f"{kind}: win {100 * t['wins'] / (total_games * kinds.count(kind) / 1):5.1f}%  avg {t['score'] / seats:5.1f}")
    print(" | ".join(line))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--games", type=int, default=20, help="games per layout")
    parser.add_argument("--matchup", nargs="+", help="seat kinds, e.g. bot random random")
    parser.add_argument("--layout", choices=LAYOUTS)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    layouts = (args.layout,) if args.layout else LAYOUTS

    matchups = [args.matchup] if args.matchup else [
        ["bot", "random"], ["bot", "random", "random"], ["bot", "bot"], ["bot", "bot", "random"], ["search", "bot"],
    ]
    for kinds in matchups:
        started = time.time()
        totals, games = run_matchup(kinds, args.games, args.seed, layouts, args.workers)
        print(f"{' vs '.join(kinds):40s}", end=" ")
        report(kinds, totals, games)
        print(f"    ({games} games, {time.time() - started:.0f}s)")


if __name__ == "__main__":
    main()
