#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""A very small AnyDart scorer. Type what the board sees, one word per line:

  T20, D16, S5, 25, BULL   a dart landed       MISS   a dart missed the board       OUT   the darts were pulled
  1.8 103.2                a dart landed there: mm from the bull, x to the right, y up

    python3 scorer.py [port] [address of a web app that may connect ...]        (8777 unless you give a port)

Your own detection: call board.dart_seen() and board.board_empty(). Both work from any thread. See main() at the end.
"""
import asyncio
import json
import math
import re
import sys
import threading
import uuid
from datetime import datetime, timezone

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

SECTORS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
# True when your scorer knows where a dart landed: then every dart carries its place, in mm from the bull.
POSITIONS = False
# The rings of a steel-tip board, in mm from the bull.
SIZES = {"bull_inner_mm": 6.35, "bull_outer_mm": 15.9, "triple_inner_mm": 99, "triple_outer_mm": 107,
         "double_inner_mm": 162, "double_outer_mm": 170}
RINGS = {"single": 1, "inner_single": 1, "outer_single": 1, "double": 2, "triple": 3}
HELLO = {
    "role": "scorer", "protocol": "anydart", "protocol_versions": [2], "setup_url": None,
    "scorer": {"kind": "electronic_board", "vendor": "exp", "model": "python-example", "version": "1.0.0",
               "device_id": "python-example-1"},
    "capabilities": {"positions": False, "removal_detection": True, "miss_detection": False, "confidence": False,
                     "edit_dart": True, "reject_dart": True, "add_dart": True, "takeout": True, "hints": []},
    "profiles": {}, "extensions": [],
    "board": {"type": "steel_tip_standard", "radius_mm": 170, "sectors": SECTORS},
}
# Web pages that may connect, such as "https://app.example". None: no website can add darts.
ALLOWED_ORIGINS = []
# Commands of the standard that this scorer does not do. Any other unknown command gets unknown_command.
NOT_DONE = {"get_evidence", "simulate_throw", "simulate_remove", "highlight", "play_effect", "set_light", "restart"}


def hello():
    """The first message of every connection: what this scorer is and what it can do."""
    if not POSITIONS:
        return HELLO
    return {**HELLO, "capabilities": {**HELLO["capabilities"], "positions": True}, "board": {**HELLO["board"], **SIZES},
            "coordinate_frame": {"origin": "bull_centre", "x": "right", "y": "up", "units": "mm", "theta_zero": "+x",
                                 "theta_dir": "ccw"}}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def score(segment, ring):
    """The score object of a bed, or ValueError when there is no such bed."""
    if ring in ("inner_bull", "outer_bull"):
        m = 2 if ring == "inner_bull" else 1
        return {"segment": 25, "ring": ring, "multiplier": m, "total": 25 * m, "label": "BULL" if m == 2 else "25"}
    if ring == "miss":
        beside = segment if segment in SECTORS else 0
        return {"segment": beside, "ring": "miss", "multiplier": 0, "total": 0, "label": f"M{beside}" if beside else "MISS"}
    if ring not in RINGS or type(segment) is not int or segment not in SECTORS:
        raise ValueError("no such bed")
    m = RINGS[ring]
    return {"segment": segment, "ring": ring, "multiplier": m, "total": segment * m, "label": f"{' SDT'[m]}{segment}"}


def score_at(x, y):
    """The score of a dart at (x, y): mm from the bull, x to the right, y up."""
    r = math.hypot(x, y)
    segment = SECTORS[int(((90 - math.degrees(math.atan2(y, x))) % 360 + 9) // 18) % 20]
    if r <= SIZES["bull_inner_mm"]:
        return score(25, "inner_bull")
    if r <= SIZES["bull_outer_mm"]:
        return score(25, "outer_bull")
    if r > SIZES["double_outer_mm"]:
        return score(segment, "miss")
    if SIZES["triple_inner_mm"] <= r <= SIZES["triple_outer_mm"]:
        return score(segment, "triple")
    if r >= SIZES["double_inner_mm"]:
        return score(segment, "double")
    return score(segment, "inner_single" if r < SIZES["triple_inner_mm"] else "outer_single")


def asked_dart(data):
    """What add_dart or the `set` of edit_dart asks for: {position}, {score: {segment, ring}} or {missed, segment?}.
    Gives the score and the place; the place is None when the host named only the score."""
    data = data if isinstance(data, dict) else {}
    place = data.get("position")
    if POSITIONS and isinstance(place, dict):
        x, y = place.get("x_mm"), place.get("y_mm")
        if not all(type(v) in (int, float) and math.isfinite(v) for v in (x, y)):
            raise ValueError("position is {x_mm, y_mm}")
        return score_at(x, y), (x, y)
    if data.get("missed") is True:
        return score(data.get("segment"), "miss"), None
    wanted = data.get("score")
    if not isinstance(wanted, dict):
        raise ValueError("send score or missed" + (", or position" if POSITIONS else " (this scorer has no positions)"))
    return score(wanted.get("segment"), wanted.get("ring")), None


def placed(position):
    """The `position` of a dart: only a scorer with positions sends it."""
    if not POSITIONS:
        return {}
    return {"position": position and {"x_mm": round(float(position[0]), 2), "y_mm": round(float(position[1]), 2)}}


class Board:
    """The darts in the board. One for every connection, so a host that reconnects finds the same darts."""

    def __init__(self):
        self.loop = asyncio.get_running_loop()
        self.hosts = set()
        self.previous = []
        self.new_cycle()

    def dart_seen(self, what=None, position=None):
        """Your detection saw a dart. Call it from any thread, with its place or its score:
        dart_seen(position=(1.8, 103.2)) or dart_seen(score(20, "triple")). A bounce-out: dart_seen(score(0, "miss"))."""
        asyncio.run_coroutine_threadsafe(self.dart(what or score_at(*position), position=position), self.loop)

    def board_empty(self):
        """Your detection saw that the darts were pulled. Call it from any thread."""
        asyncio.run_coroutine_threadsafe(self.takeout(), self.loop)

    def new_cycle(self):
        self.cycle = {"id": uuid.uuid4().hex, "rev": 0, "darts": []}

    def status(self):
        darts = self.cycle["darts"]
        return {"state": "throwing" if darts else "ready", "not_ready_reason": None, "cycle": self.cycle,
                "darts_in_board": sum(d["state"] == "in_board" for d in darts), "health": {"ok": True, "warnings": []}}

    async def tell(self, kind, data):
        for host in [h for h in self.hosts if h.ready]:
            await host.send(kind, data)

    async def dart(self, what, source="auto", position=None):
        dart = {"id": uuid.uuid4().hex, "cycle_id": self.cycle["id"], "n": len(self.cycle["darts"]) + 1, "rev": 0,
                "ts": now(), "state": "missed" if what["ring"] == "miss" else "in_board", "score": what,
                "source": source, "corrected_from": None, **placed(position)}
        self.cycle["darts"].append(dart)
        self.cycle["rev"] += 1
        await self.tell("dart", dart)
        await self.tell("status", self.status())
        return dart

    async def change(self, dart, **new):
        dart.update(new, rev=dart["rev"] + 1)
        self.cycle["rev"] += 1
        await self.tell("dart_updated", dart)
        await self.tell("status", self.status())

    async def takeout(self, trigger="detected"):
        ended, removed = self.cycle, 0
        if not ended["darts"] and trigger == "detected":
            return
        for dart in ended["darts"]:
            if dart["state"] == "in_board":
                dart.update(state="removed", rev=dart["rev"] + 1)
                removed += 1
        self.previous = ended["darts"] or self.previous
        self.new_cycle()
        await self.tell("takeout_completed", {"cycle_id": ended["id"], "removed_count": removed, "darts_in_board": 0,
                                              "trigger": trigger})
        await self.tell("status", self.status())


class Host:
    """One connection: a game app."""

    def __init__(self, socket, board):
        self.socket, self.board, self.seq, self.ready = socket, board, 0, False

    async def send(self, kind, data, reply_to=None):
        self.seq += 1
        try:
            await self.socket.send(json.dumps({"type": kind, "v": 2, "ts": now(), "seq": self.seq, "id": uuid.uuid4().hex,
                                               "in_reply_to": reply_to, "data": data}))
        except ConnectionClosed:
            self.ready = False

    async def command(self, message):
        kind, ask = message.get("type"), message.get("id")
        data = message.get("data") if isinstance(message.get("data"), dict) else {}
        board = self.board

        async def ack(**applied):
            await self.send("ack", {"ok": True, "command": kind, "applied": applied,
                                    "resulting_state": board.status()["state"]}, ask)

        async def error(code, text):
            await self.send("error", {"code": code, "message": text, "fatal": False, "field": None, "context": None}, ask)

        if kind == "handshake":
            self.ready = 2 in data.get("accept_protocol_versions", [2])
            await self.send("handshake_ack", {"accepted": self.ready, "negotiated_version": 2 if self.ready else None,
                                              "profiles": {}, "extensions": [],
                                              "reason": None if self.ready else "this scorer speaks version 2"}, ask)
            if self.ready:
                await self.send("status", board.status())
        elif kind == "get_status":
            await self.send("status", board.status(), ask)
        elif kind == "ping":
            await self.send("pong", {"echo": data.get("nonce"), "server_time": now()}, ask)
        elif kind == "set_hints":
            await ack(hints={})
        elif kind == "takeout":
            await ack()
            await board.takeout("command")
        elif kind == "add_dart":
            try:
                what, place = asked_dart(data)
                dart = await board.dart(what, "entered", place)
            except ValueError as why:
                return await error("invalid_args", str(why))
            await ack(dart_id=dart["id"])
        elif kind in ("edit_dart", "reject_dart"):
            dart = next((d for d in board.cycle["darts"] + board.previous if d["id"] == data.get("dart_id")), None)
            if dart is None:
                return await error("unknown_dart", "no dart with that id in this cycle or the one before")
            if kind == "reject_dart":
                await board.change(dart, state="rejected")
            else:
                try:
                    new, place = asked_dart(data.get("set"))
                except ValueError as why:
                    return await error("invalid_args", str(why))
                state = dart["state"] if dart["state"] == "removed" else "missed" if new["ring"] == "miss" else "in_board"
                await board.change(dart, score=new, source="corrected", state=state,
                                   corrected_from=dart["score"], **placed(place))
            await ack(dart_id=dart["id"], rev=dart["rev"])
        elif kind in NOT_DONE:
            await error("not_supported", f"this scorer has no {kind}")
        else:
            await error("unknown_command", "this scorer does not know that command")


async def keyboard(board):
    """Stands in for your detection. A thread reads the lines, so the connections never wait for the keyboard."""
    lines, loop = asyncio.Queue(), asyncio.get_running_loop()

    def read():
        for line in sys.stdin:
            loop.call_soon_threadsafe(lines.put_nowait, line)
        loop.call_soon_threadsafe(lines.put_nowait, None)

    threading.Thread(target=read, daemon=True).start()
    while (line := await lines.get()) is not None:
        word = line.strip().upper()
        bed = re.fullmatch(r"([SDT])(\d{1,2})", word)
        place = re.fullmatch(r"(-?\d+(?:\.\d+)?)[ ,]+(-?\d+(?:\.\d+)?)", word)
        try:
            if word == "OUT":
                await board.takeout()
            elif word in ("MISS", "25", "BULL"):
                await board.dart(score(0, {"MISS": "miss", "25": "outer_bull", "BULL": "inner_bull"}[word]))
            elif bed:
                await board.dart(score(int(bed[2]), {"S": "single", "D": "double", "T": "triple"}[bed[1]]))
            elif place:
                x, y = float(place[1]), float(place[2])
                await board.dart(score_at(x, y), position=(x, y))
            elif word:
                raise ValueError("no such bed")
        except ValueError as why:
            print(f"{word}: {why}", flush=True)


async def main(port, allowed_origins):
    board = Board()

    async def connected(socket):
        if socket.request.path != "/anydart":
            return await socket.close(1008, "the path is /anydart")
        host = Host(socket, board)
        board.hosts.add(host)
        try:
            await host.send("hello", hello())
            async for raw in socket:
                try:
                    message = json.loads(raw)
                except ValueError:
                    message = None
                if isinstance(message, dict):
                    await host.command(message)
                else:
                    await host.send("error", {"code": "bad_command", "message": "send one JSON object", "fatal": False,
                                              "field": None, "context": None})
        except ConnectionClosed:
            pass
        finally:
            board.hosts.discard(host)

    # This computer only. A browser always sends an Origin, an app sends none (None).
    async with serve(connected, "127.0.0.1", port, origins=[None, *allowed_origins]) as server:
        print(f"ready at ws://127.0.0.1:{server.sockets[0].getsockname()[1]}/anydart", flush=True)
        await keyboard(board)    # your own detection instead: await asyncio.to_thread(detect, board)


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 8777, ALLOWED_ORIGINS + sys.argv[2:]))
