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

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server
from rooms import SEAT_GRACE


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
