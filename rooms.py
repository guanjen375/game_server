"""In-memory multiplayer rooms. Each active table runs its existing JavaScript rules in Node."""
import json
import re
import secrets
import string
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

CAPACITIES = {
    "banqi": (2,), "xiangqi": (2,), "reversi": (2,),
    "mahjong": (4,), "mahjong-me": (4,), "gongzhu": (4,), "bigtwo": (4,),
    "paipaizhan": (4,), "splendor": (2, 3, 4),
}
CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_RE = re.compile(r"[A-Z2-9]{6}")
TOKEN_RE = re.compile(r"[a-f0-9]{48}")
SEAT_GRACE = 90
IDLE_LIMIT = 6 * 3600
WORKER = Path(__file__).with_name("multiplayer") / "table.cjs"


class RoomError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def require(condition, status, message):
    if not condition:
        raise RoomError(status, message)


class Table:
    def __init__(self):
        try:
            self.process = subprocess.Popen(
                ["node", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1)
        except OSError as error:
            raise RoomError(503, "多人牌桌無法啟動，請確認伺服器已安裝 Node.js。") from error

    def command(self, command):
        try:
            self.process.stdin.write(json.dumps(command, ensure_ascii=False) + "\n")
            self.process.stdin.flush()
            reply = json.loads(self.process.stdout.readline())
        except (OSError, ValueError) as error:
            raise RoomError(503, "牌桌連線中斷，請重新開房。") from error
        if "error" in reply:
            raise RoomError(reply.get("status", 409), reply["error"])
        return reply

    def close(self):
        try:
            self.process.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()


class Room:
    def __init__(self, code, game, count, humans, token, save_record):
        self.code, self.game = code, game
        self.seats = ["human"] + ["open"] * (humans - 1) + ["bot"] * (count - humans)
        self.tokens = [token] + [None] * (count - 1)
        self.last_seen = [time.monotonic()] * count
        self.touched = self.last_seen[0]
        self.phase = "waiting"
        self.version = 1
        self.changed = threading.Condition()
        self.table = None
        self.views = []
        self.save_record = save_record

    def notify(self):
        self.version += 1
        self.changed.notify_all()

    def release_absent(self, now):
        if self.phase == "waiting":
            for i in range(1, len(self.seats)):
                if self.seats[i] == "human" and now - self.last_seen[i] > SEAT_GRACE:
                    self.seats[i], self.tokens[i] = "open", None
                    self.notify()

    def member(self, token):
        return self.tokens.index(token) if token and token in self.tokens else None

    def view(self, seat):
        data = dict(code=self.code, game=self.game, seats=list(self.seats), phase=self.phase,
                    version=self.version, seat=seat)
        if self.phase == "playing" and seat is not None:
            data["table"] = self.views[seat]
        return data

    def read(self, token, since):
        with self.changed:
            now = time.monotonic()
            self.release_absent(now)
            seat = self.member(token)
            if seat is not None:
                self.last_seen[seat] = self.touched = now
                if since == self.version and self.phase not in ("closed", "solo"):
                    self.changed.wait_for(lambda: self.version != since, timeout=18)
            return self.view(self.member(token))

    def close(self):
        with self.changed:
            if self.table:
                self.table.close()
                self.table = None
            self.phase = "closed"
            self.notify()

    def begin_record(self):
        now = datetime.now().astimezone()
        self.started = now.isoformat(timespec="seconds")
        self.record_id = now.strftime("%Y%m%d-%H%M%S-") + "".join(
            secrets.choice(string.ascii_lowercase + string.digits) for _ in range(6))

    def apply_table(self, reply):
        self.views = reply["views"]
        self.notify()
        record = reply.get("record")
        if record:
            finished = record.pop("finished")
            record.update(id=self.record_id, seq=self.version, session=self.code, started=self.started,
                          ended=datetime.now().astimezone().isoformat(timespec="seconds") if finished else None,
                          status="finished" if finished else "unfinished")
            self.save_record(record)

    def update(self, token, action, data):
        with self.changed:
            now = time.monotonic()
            self.release_absent(now)
            seat = self.member(token)
            require(self.phase != "closed", 410, "房間已關閉。")
            if action == "join" and seat is None:
                require(self.phase == "waiting", 409, "這一桌已經開始了。")
                require("open" in self.seats, 409, "目前沒有空位。")
                seat = self.seats.index("open")
                self.seats[seat], self.tokens[seat] = "human", token
                self.notify()
            require(seat is not None, 403, "請先加入房間。")
            self.last_seen[seat] = self.touched = now
            if action == "join":
                return self.view(seat)
            if action == "leave":
                if seat == 0:
                    self.close()
                else:
                    require(self.phase == "waiting", 409, "對局中會保留您的座位，可用原分頁回到房間。")
                    self.seats[seat], self.tokens[seat] = "open", None
                    self.notify()
                return self.view(None)
            if action == "seat":
                require(seat == 0, 403, "只有房主可以安排座位。")
                require(self.phase == "waiting", 409, "這一桌已經開始了。")
                target, kind = data.get("target"), data.get("kind")
                require(type(target) is int and 0 < target < len(self.seats) and kind in ("bot", "open"),
                        400, "座位設定無效。")
                require(self.seats[target] != "human", 409, "這個座位已經有玩家。")
                self.seats[target] = kind
                self.notify()
            elif action == "start":
                require(seat == 0, 403, "只有房主可以開始。")
                if self.phase == "waiting":
                    require("open" not in self.seats, 409, "還有空位，請等待玩家或改由 BOT 補位。")
                    if self.seats.count("human") == 1:
                        self.phase = "solo"
                        self.notify()
                    else:
                        table = Table()
                        try:
                            reply = table.command(dict(action="start", game=self.game, seats=self.seats))
                        except Exception:
                            table.close()
                            raise
                        self.table = table
                        self.phase = "playing"
                        self.begin_record()
                        self.apply_table(reply)
            elif action in ("move", "next"):
                require(self.phase == "playing", 409, "牌桌尚未開始。")
                require(action != "next" or seat == 0, 403, "只有房主可以開始下一局。")
                require(type(data.get("decision")) is str, 400, "缺少回合編號。")
                try:
                    reply = self.table.command(dict(action=action, seat=seat, decision=data["decision"],
                                                    move=data.get("move")))
                except RoomError as error:
                    if error.status >= 500:
                        self.close()
                    raise
                if action == "next":
                    self.begin_record()
                self.apply_table(reply)
            else:
                raise RoomError(404, "找不到這個房間操作。")
            return self.view(seat)


class Rooms:
    def __init__(self):
        self.lock = threading.Lock()
        self.rooms = {}

    def create(self, game, count, humans, token, save_record):
        require(isinstance(game, str) and game in CAPACITIES, 400, "這款遊戲無法開多人房。")
        require(type(count) is int and count in CAPACITIES[game] and type(humans) is int and 1 <= humans <= count,
                400, "請選擇有效的開局人數。")
        with self.lock:
            # The same tab can retry creation after losing the HTTP response.
            for room in self.rooms.values():
                if room.tokens[0] == token and room.phase != "closed":
                    return room.read(token, None)
            code = "".join(secrets.choice(CODE_CHARS) for _ in range(6))
            while code in self.rooms:
                code = "".join(secrets.choice(CODE_CHARS) for _ in range(6))
            room = self.rooms[code] = Room(code, game, count, humans, token, save_record)
            return room.view(0)

    def get(self, code):
        with self.lock:
            room = self.rooms.get(code)
        require(room is not None, 404, "找不到房間，請確認房號或重新開房。")
        return room

    def reap(self, closing=False):
        now = time.monotonic()
        with self.lock:
            stale = [code for code, room in self.rooms.items()
                     if closing or now - room.touched > IDLE_LIMIT or room.phase == "closed"]
            for code in stale:
                self.rooms.pop(code).close()
