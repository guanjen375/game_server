"""Run the manual pool job against a tiny copy, never the published pool."""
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
    def test_missing_and_stale_pools_wait_for_a_manual_start(self):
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
        benchmark = Path("tests/fengsheng-benchmark.cjs")
        shutil.copy(open_server.BASE_DIR / benchmark, root / benchmark)
        engine = assets / "fengsheng.js"
        rules = engine.read_text()
        version = int(re.search(r"const currentRulesVersion = (\d+);", rules)[1]) + 1
        engine.write_text(re.sub(r"const currentRulesVersion = \d+;", f"const currentRulesVersion = {version};", rules))
        pool = assets / f"fengsheng-openings-v{version}.js"
        # Keep the monitor test small. With the v105 BOT both of these
        # consecutive seeds pass the normal hand limits in two games.
        sample = ["2", "2", "50", "100033"]
        spawn = subprocess.Popen

        def check_idle(server, expected):
            server.next_reap = 0
            server.service_actions()
            code, status = server.fengsheng_jobs.request()
            self.assertEqual(code, 200)
            self.assertEqual(status['pool']['state'], expected)
            self.assertEqual(status['benchmark']['state'], 'idle')
            self.assertFalse(server.fengsheng_jobs.workers)
            return dict(job='pool', key=status['key'], goal=status['pool']['goal'])

        def update(server, request):
            def small_pool(command, **kwargs):
                self.assertEqual(command, ["node", str(root / generator), "--ensure"])
                return spawn(command + sample, **kwargs)
            with patch.object(subprocess, "Popen", small_pool):
                code, status = server.fengsheng_jobs.request(request)
                self.assertEqual(code, 202)
                self.assertEqual(status['pool']['state'], 'running')
                self.assertEqual(set(server.fengsheng_jobs.workers), {'pool'})
                self.assertEqual(server.fengsheng_jobs.workers['pool'].wait(timeout=30), 0)
            self.assertIn(open_server.fengsheng_source_hash(), pool.read_text())
            check_idle(server, 'complete')
            self.assertEqual(server.fengsheng_jobs.request(request)[0], 409)

        with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets), \
                open_server.GameServer(("127.0.0.1", 0), open_server.GameHandler) as server:
            first = check_idle(server, "idle")
            self.assertFalse(pool.exists())
            update(server, first)
            initial = pool.stat().st_mtime_ns
            with (assets / "fengsheng-policy.js").open("a") as policy:
                policy.write("\n// changed without a version bump\n")
            check = ["node", str(generator), "--check", *sample]
            self.assertNotEqual(subprocess.run(check, cwd=root, capture_output=True).returncode, 0)
            self.assertEqual(initial, pool.stat().st_mtime_ns)
            self.assertEqual(server.fengsheng_jobs.request(first)[0], 409)
            update(server, check_idle(server, "stale"))
            subprocess.run(check, cwd=root, check=True)
            pool.unlink()
            update(server, check_idle(server, "idle"))
