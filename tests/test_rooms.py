"""Room ownership, capacity and simultaneous requests through the real HTTP server."""
import http.client
import json
import secrets
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server
from rooms import OFFLINE_AFTER, SEAT_GRACE
from train_gpu import GongZhu


class RoomHTTPTest(unittest.TestCase):
    def setUp(self):
        class Handler(open_server.GameHandler):
            def log_message(self, *args):
                pass
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = open_server.GameServer(("127.0.0.1", 0), Handler)
        self.server.data_dir = Path(folder.name)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.host = secrets.token_hex(24)
        self.guest = secrets.token_hex(24)

    def api(self, path, token=None, data=None):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=10)
        headers = {"Authorization": "Bearer " + token} if token else {}
        try:
            conn.request("GET" if data is None else "POST", "/api/rooms" + path,
                         body=json.dumps(data).encode() if data is not None else None, headers=headers)
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def create(self, game="paipaizhan", count=4, humans=2):
        status, r = self.api("", self.host, dict(game=game, count=count, humans=humans))
        self.assertEqual(status, 200)
        return "/" + r["code"]

    def test_start_only_after_all_seats_are_filled(self):
        path = self.create()
        self.assertEqual(self.create(), path)
        self.assertEqual(self.api(path + "/start", self.host, {})[0], 409)
        self.assertEqual(self.api(path + "/seat", self.host, {"target": 1, "kind": "bot"})[0], 200)
        self.assertEqual(self.api(path + "/join", self.guest, {})[0], 409)
        started = self.api(path + "/start", self.host, {})[1]
        self.assertEqual((started["phase"], started["seats"]), ("solo", ["human", "bot", "bot", "bot"]))
        self.assertEqual(self.api(path + "/seat", self.host, {"target": 1, "kind": "open"})[0], 409)
        self.assertEqual(self.api("", self.guest, dict(game="splendor", count=5, humans=2))[0], 400)
        self.assertEqual(self.api("", self.guest, dict(game="balatro", count=2, humans=2))[0], 400)

    def test_racing_for_the_last_seat_and_reloading(self):
        path = self.create("reversi", 2, 2)
        candidates = [self.guest, secrets.token_hex(24)]
        with ThreadPoolExecutor() as executor:
            results = list(executor.map(lambda t: self.api(path + "/join", t, {}), candidates))
        self.assertEqual(sorted(code for code, _ in results), [200, 409])
        winner = candidates[next(i for i, (status, _) in enumerate(results) if status == 200)]
        self.assertEqual(self.api(path + "/join", winner, {})[1]["seat"], 1)
        self.assertEqual(self.api(path + "/seat", self.host, {"target": 1, "kind": "bot"})[0], 409)
        self.assertEqual(self.api(path + "/start", winner, {})[0], 403)
        table = self.api(path + "/start", self.host, {})[1]["table"]
        cmd = dict(decision=table["decision"], move=table["board"]["legal"][0])
        self.assertEqual(self.api(path + "/move", winner, cmd)[0], 409)
        update = self.api(path + "/move", self.host, cmd)[1]
        self.assertEqual(self.api(path + "/move", self.host, cmd)[0], 409)
        self.assertEqual(self.api(path + "/join", self.host, {})[1]["table"], update["table"])
        self.assertEqual(self.api(path, winner)[1]["table"]["turn"], [1])
        self.assertNotIn("table", self.api(path)[1])
        saved, = self.server.data_dir.rglob("*.json")
        self.assertEqual(json.loads(saved.read_text())["status"], "unfinished")

    def test_fengsheng_fills_eight_seats_with_at_least_two_bots(self):
        for count, humans in [(6, 1), (8, 7), (8, 8)]:
            self.assertEqual(self.api("", self.host, dict(game="fengsheng", count=count, humans=humans))[0], 400)
        for humans in range(1, 7):
            with self.subTest(humans=humans):
                path = self.create("fengsheng", 8, humans)
                if humans == 6:
                    self.assertEqual(self.api(path + "/seat", self.host, {"target": 7, "kind": "open"})[0], 409)
                    self.assertEqual(self.api(path + "/seat", self.host, {"target": 5, "kind": "bot"})[0], 200)
                    self.assertEqual(self.api(path + "/seat", self.host, {"target": 7, "kind": "open"})[0], 200)
                guests = [secrets.token_hex(24) for _ in range(1, humans)]
                for token in guests:
                    self.assertEqual(self.api(path + "/join", token, {})[0], 200)
                status, room = self.api(path + "/start", self.host, {})
                self.assertEqual(status, 200)
                self.assertEqual(room["phase"], "solo" if humans == 1 else "playing")
                self.assertEqual((room["seats"].count("human"), room["seats"].count("bot")), (humans, 8 - humans))
                if humans > 1:
                    table = room["table"]
                    self.assertEqual(table["turn"], [0])
                    self.assertEqual(len(table["players"]), 8)
                    self.assertIn(table["players"][0]["role"], ("潛伏戰線", "軍情處"))
                    self.assertIs(table.get("showAllFactions"), True)
                    self.assertIsNone(table["active"])
                    human_roles = [p["role"] for p in table["players"] if not p["ai"]]
                    self.assertTrue(all(role in ("潛伏戰線", "軍情處") for role in human_roles))
                    self.assertTrue(all(p["role"] is None for p in table["players"] if p["ai"]))
                    status, opted_out = self.api(path + "/move", self.host,
                                                 {"decision": table["decision"], "move": {"showAllFactions": False}})
                    self.assertEqual(status, 200)
                    self.assertTrue(all(p["role"] is None for p in opted_out["table"]["players"][1:]))
                    for token in [self.host, *guests]:
                        view = self.api(path, token)[1]["table"]
                        status, updated = self.api(path + "/move", token,
                                                   {"decision": view["decision"], "move": {"hero": view["draft"]["heroes"][0]}})
                        self.assertEqual(status, 200)
                    players = updated["table"]["players"]
                    self.assertEqual([p["role"] for p in players if not p["ai"]], human_roles)
                    roles = [p["role"] for p in players]
                    self.assertEqual((roles.count("潛伏戰線"), roles.count("軍情處"), roles.count("打醬油")), (3, 3, 2))
                self.assertEqual(self.api(path + "/leave", self.host, {})[0], 200)

    def test_auto_fill_only_when_the_host_starts(self):
        for game in ("criminal-dance", "love-letter"):
            with self.subTest(game=game):
                self.check_auto_fill(game)

    def check_auto_fill(self, game):
        self.assertEqual(self.api("", self.host, dict(game=game, count=3, humans=1))[0], 400)
        for humans in range(1, 5):
            with self.subTest(humans=humans):
                path = self.create(game, count=4, humans=4)
                guests = [secrets.token_hex(24) for _ in range(humans - 1)]
                for seat, token in enumerate(guests, start=1):
                    self.assertEqual(self.api(path + "/join", token, {})[1]["seat"], seat)
                self.assertEqual(self.api(path)[1]["seats"].count("open"), 4 - humans)
                if guests:
                    self.assertEqual(self.api(path + "/start", guests[0], {})[0], 403)
                status, room = self.api(path + "/start", self.host, {})
                self.assertEqual(status, 200)
                self.assertEqual(room["seats"], ["human"] * humans + ["bot"] * (4 - humans))
                self.assertEqual(room["phase"], "solo" if humans == 1 else "playing")
                self.assertEqual(self.api(path + "/join", secrets.token_hex(24), {})[0], 409)
                if guests:
                    self.assertTrue(room["table"]["native"])
                    self.assertNotIn("table", self.api(path)[1])
                    self.assertEqual(self.api(path, guests[0])[1]["table"]["seat"], 1)
                self.api(path + "/leave", self.host, {})

    def test_leaving_or_expiring_releases_only_waiting_seats(self):
        path = self.create()
        self.api(path + "/join", self.guest, {})
        self.assertEqual(self.api(path + "/leave", self.guest, {})[1]["seats"][1], "open")
        self.api(path + "/join", self.guest, {})
        room = self.server.rooms.get(path[1:])
        with room.changed:
            room.last_seen[1] -= SEAT_GRACE + 1
        self.assertEqual(self.api(path + "/start", self.host, {})[0], 409)
        self.assertEqual(self.api(path)[1]["seats"][1], "open")
        self.assertEqual(self.api(path + "/leave", self.host, {})[1]["phase"], "closed")

    def test_an_offline_player_keeps_the_same_turn_until_their_browser_returns(self):
        path = self.create("reversi", 2, 2)
        self.api(path + "/join", self.guest, {})
        host = self.api(path + "/start", self.host, {})[1]["table"]
        self.api(path + "/move", self.host, dict(decision=host["decision"], move=host["board"]["legal"][0]))
        guest = self.api(path, self.guest)[1]
        room = self.server.rooms.get(path[1:])
        with room.changed:
            room.last_seen[1] -= OFFLINE_AFTER + 1
        away = self.api(path, self.host)[1]
        self.assertEqual(away["offline"], [1])
        self.assertEqual(away["table"]["turn"], [1])
        self.assertEqual(away["tableVersion"], guest["tableVersion"])
        self.assertGreater(away["version"], guest["version"])
        back = self.api(path, self.guest)[1]
        self.assertEqual((back["seat"], back["table"]), (1, guest["table"]))
        self.assertEqual(self.api(path, self.host)[1]["offline"], [])

    def test_gongzhu_room_uses_the_hosts_model_and_recovers_if_it_is_unavailable(self):
        bots = self.server.bots = Mock()
        bots.info.return_value = {"choices": [{"play": "normal:test", "label": "測試模型"}]}
        def choose(slug, record, seat, mode, model):
            self.assertEqual((slug, mode, model), ("gongzhu", "normal", "test"))
            turn, _, legal, entry = GongZhu().upcoming(dict(record, status="unfinished"))
            self.assertEqual(turn, seat)
            return {"play": entry(legal.index(1)), "model": "test-id", "mode": mode}
        bots.play.side_effect = choose
        path = self.create("gongzhu")
        self.api(path + "/join", self.guest, {})
        self.assertEqual(self.api(path + "/bot", self.guest, {"play": "normal:test"})[0], 403)
        self.assertEqual(self.api(path + "/bot", self.host, {"play": "normal:missing"})[0], 400)
        self.assertEqual(self.api(path + "/bot", self.host, {"play": "normal:test"})[0], 200)
        self.api(path + "/start", self.host, {})
        def play_until(predicate):
            for _ in range(52):
                for token in (self.host, self.guest):
                    state = self.api(path, token)[1]
                    self.assertNotIn("botRequest", state)
                    if predicate(state):
                        return state
                    v = state["table"]
                    if v["decision"] and not v["over"]:
                        card = next(c["id"] for c in v["hand"] if c["enabled"])
                        self.assertEqual(self.api(path + "/move", token, dict(decision=v["decision"], move={"card": card}))[0], 200)
            self.fail("the BOT did not act")
        play_until(lambda state: bots.play.called and any(self.server.data_dir.rglob("*.json")))
        saved, = self.server.data_dir.rglob("*.json")
        record = json.loads(saved.read_text())
        self.assertEqual(record["model"], "test-id")
        self.assertTrue(any(p.get("bot") == "normal" for tr in record["tricks"] for p in tr))
        bots.play.side_effect = None
        bots.play.return_value = None
        state = play_until(lambda state: state["botFallback"])
        self.assertIsNotNone(state["table"])
        self.assertEqual(self.api(path + "/bot", self.host, {"play": "builtin"})[1]["botFallback"], False)

    def test_four_devices_can_fill_a_table_and_submit_at_the_same_time(self):
        path = self.create(humans=4)
        keys = [self.host] + [secrets.token_hex(24) for _ in range(3)]
        with ThreadPoolExecutor() as pool:
            joined = list(pool.map(lambda t: self.api(path + "/join", t, {}), keys[1:]))
            self.assertEqual(sorted(r["seat"] for _, r in joined), [1, 2, 3])
            starts = list(pool.map(lambda _: self.api(path + "/start", self.host, {})[1], range(2)))
            self.assertEqual(starts[0], starts[1])
            views = [self.api(path, t)[1]["table"] for t in keys]
            hands = [{card["id"] for card in v["hand"]} for v in views]
            self.assertEqual(len(set.union(*hands)), 40)
            def choose(pair):
                token, view = pair
                return self.api(path + "/move", token, {"decision": view["decision"],
                                                        "move": {"card": view["hand"][0]["id"]}})
            self.assertTrue(all(status == 200 for status, _ in pool.map(choose, zip(keys, views))))
