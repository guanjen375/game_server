"""Small, isolated production-monitor run. Never touch the server's actual sample."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server


class BenchmarkTest(unittest.TestCase):
    def test_restart_and_same_version_bot_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets = root / 'games/assets'
            assets.mkdir(parents=True)
            for path in open_server.fengsheng_sources():
                shutil.copy(path, assets)
            script = root / 'tests/fengsheng-benchmark.cjs'
            script.parent.mkdir()
            original = (open_server.BASE_DIR / 'tests' / script.name).read_text()
            self.assertIn('const TARGET = 10000;', original)
            script.write_text(original.replace('const TARGET = 10000;', 'const TARGET = 2;'))
            reports = root / 'reports/fengsheng/benchmark'
            latest = reports / 'latest.json'
            public = assets / 'fengsheng-benchmark.txt'

            def tick(server):
                server.next_reap = 0
                server.service_actions()

            def finish(server):
                self.assertEqual(server.benchmark_worker.wait(timeout=90), 0)
                tick(server)
                self.assertIsNone(server.benchmark_worker)
                result = json.loads(latest.read_text())
                self.assertEqual(result['sourceHash'], open_server.fengsheng_source_hash())
                self.assertEqual(result['status'], 'complete')
                self.assertEqual(result['completed'], 2)
                self.assertEqual(sum(h['games'] for h in result['rankings']), 12)
                self.assertEqual(sum(h['wins'] for h in result['rankings']), 6)
                self.assertIn('正式結果', public.read_text())
                return result

            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets), \
                    open_server.GameServer(('127.0.0.1', 0), open_server.GameHandler) as server:
                # A server created by tests or a player request never launches a simulation.
                tick(server)
                self.assertFalse(latest.exists())
                server.check_fengsheng_benchmark()
                first = finish(server)
                ledger = reports / first['key'] / 'matches.ndjson'
                rows = ledger.read_text().splitlines(keepends=True)
                self.assertEqual(len(rows), 2)
                replay = subprocess.check_output(['node', script, '--game', '1'], cwd=root, timeout=60)
                self.assertEqual(json.loads(replay), json.loads(rows[0]))
                # Reproduce a shutdown between appends. Resume at the next complete opening.
                ledger.write_text(rows[0] + '{"number":')
                public.unlink()
                tick(server)
                again = finish(server)
                self.assertEqual(first['resultsHash'], again['resultsHash'])
                self.assertEqual(ledger.read_text(), ''.join(rows))
                subprocess.run(['node', script, '--check'], cwd=root, check=True)
                # Opening-pool publication must not invalidate the independent sample.
                (assets / 'fengsheng-openings-v999.js').write_text('// different pool')
                tick(server)
                self.assertIsNone(server.benchmark_worker)
                with (assets / 'fengsheng-policy.js').open('a') as policy:
                    policy.write('\n// same version, new source\n')
                stale = subprocess.run(['node', script, '--check'], cwd=root, capture_output=True)
                self.assertNotEqual(stale.returncode, 0)
                tick(server)
                new = finish(server)
                self.assertEqual(new['version'], first['version'])
                self.assertNotEqual(new['key'], first['key'])
                self.assertEqual(new['resultsHash'], first['resultsHash'])
                self.assertEqual(ledger.read_text(), ''.join(rows))


if __name__ == '__main__':
    unittest.main()
