"""Per-move game logs, for finding weaknesses in the bot.

One file per game, one JSON object per line, under ``backend/logs/games``
(change the folder with the ``TIPTO_GAME_LOG_DIR`` environment variable; set it
to an empty string to turn logging off).  Lines are:

``{"type": "game", ...}``   written once, before the first move: layout, players, settings
``{"type": "move", ...}``   one per move: the position *before* the move, the move, who made it
                            and, for bots, what the bot looked at
``{"type": "end", ...}``    the final scores

A position is stored compactly and can be rebuilt into a bot ``State`` with
``scripts/analyze_log.py``.  Logging never raises: a failure is swallowed so a
disk problem can never stop a game.

Board rows use one character per cell: ``#`` not on the board, ``.`` empty,
``0``-``9`` a piece of that player (index into ``players``), ``a``-``j`` a piece
of that player that has the Connector ability.
"""

import json
import os
import time
from pathlib import Path

_DEFAULT_DIR = Path(__file__).resolve().parent.parent / "logs" / "games"


def log_dir():
    configured = os.environ.get("TIPTO_GAME_LOG_DIR")
    if configured is None:
        return _DEFAULT_DIR
    return Path(configured) if configured else None


# set by tests to switch logging off or point it somewhere else; None = use the environment
OVERRIDE = None
_DISABLED = object()


def _target_dir():
    if OVERRIDE is _DISABLED:
        return None
    if OVERRIDE is not None:
        return Path(OVERRIDE)
    return log_dir()


def disable():
    global OVERRIDE
    OVERRIDE = _DISABLED


def enable(directory=None):
    global OVERRIDE
    OVERRIDE = directory


def _path(game):
    directory = _target_dir()
    if directory is None:
        return None
    name = game.get("_logFile")
    if name is None:
        stamp = time.strftime("%Y%m%d-%H%M%S")
        name = f'{stamp}_{game["gameId"]}.jsonl'
        game["_logFile"] = name
    directory.mkdir(parents=True, exist_ok=True)
    return directory / name


def _append(game, record):
    path = _path(game)
    if path is None:
        return
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, separators=(",", ":")) + "\n")


def _connector_ids(player, connector_ids_of):
    return connector_ids_of(player)


def snapshot(game, connector_ids_of):
    """The position as plain data (no live objects)."""
    players = game["players"]
    index_of = {player["id"]: i for i, player in enumerate(players)}
    connectors = {player["id"]: connector_ids_of(player) for player in players}
    rows = []
    for row in game["board"].get_grid():
        chars = []
        for cell in row:
            if not cell.get("playable"):
                chars.append("#")
            elif not cell.get("occupied"):
                chars.append(".")
            else:
                owner = index_of.get(cell.get("player"))
                if owner is None:
                    chars.append(".")
                elif cell.get("pieceId") in connectors.get(cell.get("player"), ()):
                    chars.append(chr(ord("a") + owner))
                else:
                    chars.append(str(owner))
        rows.append("".join(chars))

    def start(player):
        position = player.get("startPosition")
        return [position["row"], position["col"]] if position else None

    return {
        "board": rows,
        "players": [
            {
                "id": player["id"],
                "name": player["name"],
                "isBot": bool(player.get("isBot")),
                "start": start(player),
                "score": player.get("completedBlocks", 0)
                + sum(len(piece["cells"]) for piece in player["pieces"] if piece["placed"]),
                "sets": player.get("completedSets", 0),
                "out": bool(player.get("isOutOfMoves")),
                "pieces": [[piece["name"], piece.get("ability"), bool(piece["placed"])] for piece in player["pieces"]],
            }
            for player in players
        ],
    }


def log_move(game, player, piece_name, cells, source, info, connector_ids_of):
    """Record one move together with the position it was played from."""
    try:
        if not game.get("_logStarted"):
            game["_logStarted"] = True
            config = game["boardConfig"]
            _append(game, {
                "type": "game",
                "gameId": game["gameId"],
                "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "layout": config["layout"],
                "layoutId": config["id"],
                "playerCount": len(game["players"]),
                "width": config["width"],
                "height": config["height"],
                "settings": {
                    key: value for key, value in game["settings"].items()
                    if key in ("moveTimeLimitSeconds", "boardLayout", "playerCount")
                },
                "players": [
                    {"id": p["id"], "name": p["name"], "isBot": bool(p.get("isBot"))}
                    for p in game["players"]
                ],
            })
        position = snapshot(game, connector_ids_of)
        record = {
            "type": "move",
            "n": len(game["moveHistory"]) + 1,
            "turn": game.get("turnNumber"),
            "mover": next((i for i, p in enumerate(game["players"]) if p["id"] == player["id"]), None),
            "playerId": player["id"],
            "source": source,
            "piece": piece_name,
            "cells": [[cell["row"], cell["col"]] for cell in cells],
            "position": position,
        }
        if info:
            record["bot"] = info
        _append(game, record)
    except Exception:
        pass


def log_end(game):
    try:
        if not game.get("_logStarted"):
            return
        _append(game, {
            "type": "end",
            "time": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "leaderboard": game.get("leaderboard"),
            "winnerIds": game.get("winnerIds"),
        })
    except Exception:
        pass
