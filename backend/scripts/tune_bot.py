"""Hill-climb the bot's criterion weights with self-play.

    python -m scripts.tune_bot --games 60 --sweeps 2

Each candidate weight set plays 3-seat games against two copies of the current bot, on all board
layouts. The objective is its average score margin over those two seats. The script only prints
what it finds; copy a result into ``bots.DEFAULT_WEIGHTS`` (and the rulebook) by hand.
"""

import argparse
import copy
import json

from app.game import bots, botsim
from scripts.bot_tournament import run_matchup


def objective(weights, games, seed):
    # Pool workers are forked after this registration, so they see the candidate weights.
    botsim.POLICIES["cand"] = lambda state, index, rng: bots.choose_move(state, index, weights, rng)
    totals, played = run_matchup(["cand", "bot", "bot"], games, seed)
    mean = {kind: value["score"] / max(value["seats"], 1) for kind, value in totals.items()}
    return mean["cand"] - mean["bot"], totals["cand"]["wins"] / played


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--games", type=int, default=60, help="games per layout per trial")
    parser.add_argument("--sweeps", type=int, default=2)
    parser.add_argument("--step", type=float, default=1.3)
    parser.add_argument("--accept", type=float, default=0.3, help="margin gain needed to keep a change")
    args = parser.parse_args()

    current = copy.deepcopy(bots.DEFAULT_WEIGHTS)
    seed = 11
    for sweep in range(args.sweeps):
        seed += 1
        best, wins = objective(current, args.games, seed)
        print(f"-- sweep {sweep + 1}: margin {best:+.2f}, win {wins:.1%}", flush=True)
        for name in list(current):
            options = []
            for factor in (args.step, 1 / args.step):
                trial = copy.deepcopy(current)
                trial[name] = round(trial[name] * factor, 2)
                margin, win = objective(trial, args.games, seed)
                options.append((margin, win, trial))
                print(f"   {name:20s} {current[name]:>6} -> {trial[name]:>6}: margin {margin:+.2f} win {win:.1%}", flush=True)
            margin, win, trial = max(options, key=lambda item: item[0])
            if margin > best + args.accept:
                current, best = trial, margin
                print(f"   ** kept {name} = {current[name]}", flush=True)
        print(json.dumps(current), flush=True)
    print("FINAL", json.dumps(current), flush=True)


if __name__ == "__main__":
    main()
