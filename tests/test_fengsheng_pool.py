"""Run the production pool monitor against a tiny copy, never the published pool."""
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server


class OpeningPoolTest(unittest.TestCase):
    def test_missing_version_and_changed_bot_refresh_automatically(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        assets = root / "games/assets"
        assets.mkdir(parents=True)
        for path in open_server.fengsheng_sources():
            shutil.copy(path, assets)
        generator = Path("tests/fengsheng-opening-pool.cjs")
        (root / generator.parent).mkdir()
        shutil.copy(open_server.BASE_DIR / generator, root / generator)
        engine = assets / "fengsheng.js"
        rules = engine.read_text()
        version = int(re.search(r"const currentRulesVersion = (\d+);", rules)[1]) + 1
        engine.write_text(re.sub(r"const currentRulesVersion = \d+;", f"const currentRulesVersion = {version};", rules))
        pool = assets / f"fengsheng-openings-v{version}.js"
        # Keep the monitor test small. With the v105 BOT both of these
        # consecutive seeds pass the normal hand limits in two games.
        sample = ["2", "2", "50", "100033"]
        spawn = subprocess.Popen

        def update(server):
            def small_pool(command, **kwargs):
                self.assertEqual(command, ["node", str(root / generator), "--ensure"])
                return spawn(command + sample, **kwargs)
            with patch.object(subprocess, "Popen", small_pool):
                server.next_reap = 0
                if server.opening_files is None:
                    server.check_opening_pool()
                else:
                    server.service_actions()
                self.assertEqual(server.opening_worker.wait(timeout=30), 0)
            self.assertIn(open_server.fengsheng_source_hash(), pool.read_text())

        with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets), \
                open_server.GameServer(("127.0.0.1", 0), open_server.GameHandler) as server:
            update(server)
            initial = pool.stat().st_mtime_ns
            update(server)  # Detect the new file, check freshness and skip simulation.
            self.assertEqual(initial, pool.stat().st_mtime_ns)
            server.check_opening_pool()
            self.assertIsNone(server.opening_worker)
            with (assets / "fengsheng-policy.js").open("a") as policy:
                policy.write("\n// changed without a version bump\n")
            check = ["node", str(generator), "--check", *sample]
            self.assertNotEqual(subprocess.run(check, cwd=root, capture_output=True).returncode, 0)
            self.assertEqual(initial, pool.stat().st_mtime_ns)
            update(server)
            subprocess.run(check, cwd=root, check=True)
            pool.unlink()
            update(server)
