"""Small, isolated manual benchmark run. Never touch the server's actual sample."""
import json
import threading
from http.client import HTTPConnection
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
    def install(self, root, target, batch=10000):
        assets = root / 'games/assets'
        assets.mkdir(parents=True)
        for path in open_server.fengsheng_sources():
            shutil.copy(path, assets)
        script = root / 'tests/fengsheng-benchmark.cjs'
        script.parent.mkdir()
        original = (open_server.BASE_DIR / 'tests' / script.name).read_text()
        self.assertIn('const TARGET = 50000;', original)
        script.write_text(original.replace('const TARGET = 50000;', f'const TARGET = {target};')
                          .replace('const BATCH = 10000;', f'const BATCH = {batch};'))
        return script, assets, root / 'reports/fengsheng/benchmark'

    def test_parallel_batches_wait_for_one_explicit_confirmation_each(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script, assets, reports = self.install(root, 7, batch=3)
            fixture = root / 'parallel.cjs'
            fixture.write_text("""
const os = require('node:os');
os.availableParallelism = () => 12;
let idle = 0;
os.cpus = () => [{ times: { idle: ++idle, user: 0 } }];
const { Match } = require('./games/assets/fengsheng.js');
const bot = Match.prototype.bot;
Match.prototype.bot = function (...args) {
    if (this.seed === 3316924980) throw Error('skip first');
    return bot.apply(this, args);
};
""")

            def run(*args, success=True):
                result = subprocess.run(['node', '-r', fixture, script, *args], cwd=root,
                                        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
                self.assertEqual(result.returncode == 0, success, result.stderr)
                self.assertFalse((reports / 'worker.pid').exists())
                return result.stdout

            def latest():
                return json.loads((reports / 'latest.json').read_text())

            log = run('--ensure')
            self.assertIn('3 條評測執行緒', log)
            self.assertIn('是否繼續評測到 6 局', log)
            first = latest()
            self.assertEqual((first['status'], first['completed'], first['workers']), ('paused', 3, 0))
            self.assertEqual(first['skipped'], [1])
            self.assertEqual((first['batchTarget'], first['nextTarget']), (3, 6))
            folder = reports / first['key']
            ledger = folder / 'matches.ndjson'
            public = assets / 'fengsheng-benchmark.txt'
            snapshot = (folder / 'checkpoint-3.txt').read_text()
            self.assertEqual(public.read_text(), snapshot)
            self.assertIn('已暫停', snapshot)
            self.assertIn('--continue 6', snapshot)
            self.assertEqual(json.loads((folder / 'checkpoint-3.json').read_text()), first)
            self.assertEqual(len(ledger.read_text().splitlines()), 4)
            # Server recovery and a stale or premature approval must never start another batch.
            public.unlink()
            run('--ensure')
            self.assertEqual(public.read_text(), snapshot)
            self.assertEqual(latest(), first)
            run('--continue', '7', success=False)
            self.assertEqual(len(ledger.read_text().splitlines()), 4)
            run('--continue', '6')
            second = latest()
            self.assertEqual((second['status'], second['completed'], second['nextTarget']), ('paused', 6, 7))
            self.assertGreater(second['elapsedMs'], first['elapsedMs'])
            self.assertEqual((folder / 'checkpoint-3.txt').read_text(), snapshot)
            run('--continue', '6', success=False)
            run('--ensure')
            self.assertEqual(latest(), second)
            run('--continue', '7')
            self.assertEqual((latest()['status'], latest()['completed']), ('complete', 7))
            self.assertNotIn('是否繼續', public.read_text())
            self.assertEqual((folder / 'checkpoint-7.txt').read_text(), public.read_text())
            run('--check')
            rows = [json.loads(line) for line in ledger.read_text().splitlines()]
            self.assertEqual([r['number'] for r in rows], list(range(1, 9)))
            # Parallel scheduling preserves the fixed single-game replay for every successful row.
            subprocess.run(['node', '-e', """
const { simulate } = require('./tests/fengsheng-benchmark.cjs');
const rows = require('node:fs').readFileSync(process.argv[1], 'utf8').trim().split('\\n').map(JSON.parse);
const hash = require('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex');
require('node:assert/strict').equal(hash, require('./reports/fengsheng/benchmark/latest.json').resultsHash);
for (const row of rows.slice(1)) require('node:assert/strict').deepEqual(simulate(row.number), row);
""", ledger], cwd=root, check=True, timeout=60)

    def test_engine_error_skips_only_that_game(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script, assets, reports = self.install(root, 1)
            fault = root / 'fault.cjs'
            fault.write_text("""
const { Match } = require('./games/assets/fengsheng.js');
const bot = Match.prototype.bot;
Match.prototype.bot = function (...args) {
    if (this.seed === 3316924980) throw Error('injected engine failure');
    return bot.apply(this, args);
};
""")
            command = ['node', '-r', fault, script]
            subprocess.run([*command, '--ensure'], cwd=root, check=True, capture_output=True, timeout=60)
            report = json.loads((reports / 'latest.json').read_text())
            self.assertEqual((report['completed'], report['attempts'], report['skipped']), (1, 2, [1]))
            self.assertEqual(report['errors'], [
                {'number': 1, 'seed': 3316924980, 'message': 'Error: injected engine failure'}])
            self.assertEqual(sum(h['games'] for h in report['rankings']), 6)
            self.assertEqual(sum(h['independent']['games'] for h in report['rankings']), 2)
            public = (assets / 'fengsheng-benchmark.txt').read_text()
            self.assertIn('執行出錯 1 局', public)
            self.assertNotIn('injected engine failure', public)
            ledger = reports / report['key'] / 'matches.ndjson'
            rows = ledger.read_text().splitlines(keepends=True)
            self.assertEqual(json.loads(rows[1])['number'], 2)
            # Explicit replay exposes the original error without changing the saved attempt.
            replay = subprocess.run([*command, '--game', '1'], cwd=root, capture_output=True, timeout=60)
            self.assertNotEqual(replay.returncode, 0)
            self.assertIn(b'injected engine failure', replay.stderr)
            self.assertEqual(ledger.read_text(), ''.join(rows))

    def test_consecutive_errors_pause_then_resume_after_last_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script, _, reports = self.install(root, 1)
            fault = root / 'fault.cjs'
            fault.write_text("""
const { Match } = require('./games/assets/fengsheng.js');
Match.prototype.bot = function () { throw Error('all games fail'); };
""")
            failed = subprocess.run(['node', '-r', fault, script, '--ensure'], cwd=root,
                                    capture_output=True, timeout=60)
            self.assertNotEqual(failed.returncode, 0)
            partial = json.loads((reports / 'latest.json').read_text())
            self.assertEqual(partial['completed'], 0)
            self.assertIsNone(partial['remainingMs'])
            self.assertGreater(partial['elapsedMs'], 0)
            self.assertEqual(partial['skipped'], [1, 2, 3, 4, 5])
            self.assertFalse((reports / 'worker.pid').exists())
            subprocess.run(['node', script, '--ensure'], cwd=root, check=True, capture_output=True, timeout=60)
            final = json.loads((reports / 'latest.json').read_text())
            self.assertEqual((final['completed'], final['attempts']), (1, 6))
            self.assertEqual(final['errors'], partial['errors'])
            self.assertEqual(final['skipped'], partial['skipped'])
            self.assertGreater(final['elapsedMs'], partial['elapsedMs'])
            self.assertEqual(final['remainingMs'], 0)

    def test_dashboard_only_starts_the_requested_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _, assets, reports = self.install(root, 4, batch=2)
            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets), \
                    open_server.GameServer(('127.0.0.1', 0), open_server.GameHandler) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()

                def request(data=None, path='/api/fengsheng-benchmark', origin=None):
                    conn = HTTPConnection(*server.server_address, timeout=10)
                    headers = {'Content-Type': 'application/json'}
                    if origin:
                        headers['Origin'] = origin
                    conn.request('POST' if data else 'GET', path, json.dumps(data) if data else None, headers)
                    response = conn.getresponse()
                    body = response.read().decode()
                    conn.close()
                    return response.status, json.loads(body) if response.getheader('Content-Type').startswith('application/json') else body

                try:
                    _, page = request(path='/fengsheng-benchmark')
                    self.assertIn('開始角色評測', page)
                    self.assertIn('建立開局池', page)
                    code, status = request()
                    self.assertEqual(code, 200)
                    self.assertEqual([status[j]['state'] for j in ('benchmark', 'pool')], ['idle', 'idle'])
                    first = dict(key=status['key'], job='benchmark', goal=status['benchmark']['goal'])
                    self.assertEqual(request(first, origin='https://example.org')[0], 403)
                    self.assertEqual(request(dict(first, job='anything'))[0], 400)
                    self.assertEqual(request(dict(first, goal=50000))[0], 409)
                    self.assertEqual(request(dict(first, args=['--continue', '4']))[0], 400)
                    self.assertFalse(server.fengsheng_jobs.workers)
                    self.assertFalse(reports.exists())
                    self.assertEqual(request(first)[0], 202)
                    self.assertEqual(request(first)[0], 409)
                    self.assertEqual(set(server.fengsheng_jobs.workers), {'benchmark'})
                    self.assertEqual(server.fengsheng_jobs.workers['benchmark'].wait(timeout=60), 0)
                    _, status = request()
                    self.assertEqual(status['benchmark']['state'], 'paused')
                    self.assertEqual(status['benchmark']['completed'], 2)
                    self.assertEqual(status['pool']['state'], 'idle')
                    self.assertEqual(request(first)[0], 409)
                    self.assertFalse(server.fengsheng_jobs.workers)
                    second = dict(first, goal=status['benchmark']['goal'])
                    self.assertEqual(request(second)[0], 202)
                    self.assertEqual(server.fengsheng_jobs.workers['benchmark'].wait(timeout=60), 0)
                    _, final = request()
                    self.assertEqual(final['benchmark']['state'], 'complete')
                    self.assertEqual(final['benchmark']['completed'], 4)
                    self.assertEqual(request(second)[0], 409)
                    self.assertFalse(server.fengsheng_jobs.workers)
                finally:
                    server.shutdown()
                    thread.join()

    def test_restart_and_same_version_bot_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script, assets, reports = self.install(root, 2)
            latest = reports / 'latest.json'
            public = assets / 'fengsheng-benchmark.txt'

            def tick(server):
                server.next_reap = 0
                server.service_actions()

            def start(server):
                code, status = server.fengsheng_jobs.request()
                self.assertEqual(code, 200)
                code, _ = server.fengsheng_jobs.request(dict(job="benchmark", key=status["key"],
                                                             goal=status["benchmark"]["goal"]))
                self.assertEqual(code, 202)

            def finish(server):
                self.assertEqual(server.fengsheng_jobs.workers['benchmark'].wait(timeout=90), 0)
                tick(server)
                self.assertFalse(server.fengsheng_jobs.workers)
                result = json.loads(latest.read_text())
                self.assertEqual(result['sourceHash'], open_server.fengsheng_source_hash())
                self.assertEqual(result['status'], 'complete')
                self.assertEqual(result['completed'], 2)
                self.assertEqual(sum(h['games'] for h in result['rankings']), 12)
                self.assertEqual(sum(h['wins'] for h in result['rankings']), 6)
                text = public.read_text()
                self.assertIn('正式結果', text)
                self.assertIn('已進行', text)
                self.assertIn('預估剩餘 0 秒', text)
                deck = result['deckComposition']
                self.assertEqual(sum(deck['totals']), result['deckSize'])
                self.assertIn('／'.join(map(str, deck['totals'])), text)
                for group in deck['types']:
                    self.assertIn(group['name'], text)
                return result

            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets), \
                    open_server.GameServer(('127.0.0.1', 0), open_server.GameHandler) as server:
                # A server created by tests or a player request never launches a simulation.
                tick(server)
                self.assertFalse(latest.exists())
                self.assertFalse(server.fengsheng_jobs.workers)
                start(server)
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
                self.assertFalse(server.fengsheng_jobs.workers)
                self.assertFalse(public.exists())
                start(server)
                again = finish(server)
                self.assertEqual(first['resultsHash'], again['resultsHash'])
                self.assertEqual(ledger.read_text(), ''.join(rows))
                subprocess.run(['node', script, '--check'], cwd=root, check=True)
                # Opening-pool publication must not invalidate the independent sample.
                (assets / 'fengsheng-openings-v999.js').write_text('// different pool')
                tick(server)
                self.assertFalse(server.fengsheng_jobs.workers)
                with (assets / 'fengsheng-policy.js').open('a') as policy:
                    policy.write('\n// same version, new source\n')
                stale = subprocess.run(['node', script, '--check'], cwd=root, capture_output=True)
                self.assertNotEqual(stale.returncode, 0)
                tick(server)
                self.assertFalse(server.fengsheng_jobs.workers)
                _, status = server.fengsheng_jobs.request()
                self.assertEqual(status['benchmark']['completed'], 0)
                self.assertFalse(status['benchmark']['current'])
                start(server)
                new = finish(server)
                self.assertEqual(new['version'], first['version'])
                self.assertNotEqual(new['key'], first['key'])
                self.assertEqual(new['resultsHash'], first['resultsHash'])
                self.assertEqual(ledger.read_text(), ''.join(rows))


if __name__ == '__main__':
    unittest.main()
