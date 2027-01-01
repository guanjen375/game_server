"""Run the manual pool job against a tiny copy, never the published pool."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server


class OpeningPoolTest(unittest.TestCase):
    def test_default_generator_fills_200_per_band_and_matches_dashboard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets, scripts = root / 'games/assets', root / 'tests'
            assets.mkdir(parents=True)
            scripts.mkdir()
            for path in open_server.fengsheng_sources():
                shutil.copy(path, assets)
            script = scripts / 'fengsheng-opening-pool.cjs'
            # Use four logical CPUs and predictable outcomes. Keep defaults and publication intact.
            text = (open_server.BASE_DIR / 'tests' / script.name).read_text()
            script.write_text(text.replace('const cpus = os.availableParallelism?.() ?? os.cpus().length;', 'const cpus = 4;')
                              .replace('simulate(request)', '''({
                seed: request.seed, games: 200, redWins: [100, 100, 110, 120][request.seed % 4],
                teamShortages: [0, 0], repeatEmpty: Array(8).fill(0)
            })'''))
            shutil.copy(open_server.BASE_DIR / 'tests/fengsheng-benchmark.cjs', scripts)
            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets):
                jobs = open_server.FengshengJobs(root, assets, open_server.fengsheng_source_hash)
                initial = jobs.request()[1]['pool']
                self.assertEqual((initial['perBand'], initial['goal']), (200, 600))
                env = dict(os.environ, FENGSHENG_POOL_DIR=str(root))
                for flag in ['--ensure', '--check']:
                    result = subprocess.run(['node', script, flag], cwd=root, env=env, check=True, capture_output=True, timeout=30)
                    if flag == '--ensure':
                        self.assertIn(b'3 workers', result.stdout)
                progress = json.loads((root / 'progress.json').read_text())
                self.assertEqual(progress['bands'], {'50': 200, '55': 200, '60': 200})
                self.assertEqual(progress['completed'], initial['goal'])
                self.assertEqual(progress['games'], 100)
                self.assertEqual(progress['tolerance'], 2)
                self.assertEqual(jobs.request()[1]['pool']['completed'], initial['goal'])

                # A larger checkpoint for this exact engine already has enough
                # rows. Publishing the shorter prefix must not simulate again.
                pool, = assets.glob('fengsheng-openings-v*.js')
                original = pool.read_bytes()
                pool.unlink()
                extra = dict(progress['rows'][-1], seed=progress['firstSeed'] + progress['tested'])
                progress['rows'].append(extra)
                progress.update(state='paused', goal=1500, perBand=500, completed=601, tested=progress['tested'] + 1)
                progress['bands']['60'] += 1
                (root / 'progress.json').write_text(json.dumps(progress))
                result = subprocess.run(['node', script, '--ensure'], cwd=root, env=env, check=True, capture_output=True, timeout=30)
                self.assertIn(b'0 workers', result.stdout)
                self.assertEqual(pool.read_bytes(), original)

    def test_changed_bot_stops_before_another_seed_and_keeps_the_old_prefix(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets, scripts = root / 'games/assets', root / 'tests'
            assets.mkdir(parents=True)
            scripts.mkdir()
            for path in open_server.fengsheng_sources():
                shutil.copy(path, assets)
            shutil.copy(open_server.BASE_DIR / 'tests/fengsheng-benchmark.cjs', scripts)
            script = scripts / 'fengsheng-opening-pool.cjs'
            text = (open_server.BASE_DIR / 'tests' / script.name).read_text()
            script.write_text(text.replace('const cpus = os.availableParallelism?.() ?? os.cpus().length;', 'const cpus = 2;')
                              .replace('const sourceCheckMs = 5000;', 'const sourceCheckMs = 0;')
                              .replace('simulate(request)', '''(() => {
                fs.appendFileSync(require.resolve('../games/assets/fengsheng-policy.js'), '\\n// changed BOT\\n');
                return { seed: request.seed, games: 200, redWins: 100,
                    teamShortages: [0, 0], repeatEmpty: Array(8).fill(0) };
            })()'''))
            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets):
                jobs = open_server.FengshengJobs(root, assets, open_server.fengsheng_source_hash)
                status = jobs.request()[1]
                request = dict(job='pool', key=status['key'], goal=status['pool']['goal'])
                self.assertEqual(jobs.request(request)[0], 202)
                old = jobs.pool_folder
                self.assertEqual(jobs.workers['pool'].wait(timeout=15), 0)
                progress = json.loads((old / 'progress.json').read_text())
                self.assertEqual((progress['state'], progress['tested'], progress['completed']), ('outdated', 1, 1))
                self.assertFalse(list(assets.glob('fengsheng-openings-v*.js')))
                current = jobs.request()[1]
                self.assertNotEqual(current['key'], status['key'])
                self.assertEqual(current['pool']['previous'], dict(version=status['version'], completed=1))
                self.assertEqual((current['pool']['state'], current['pool']['completed']), ('stale', 0))
                self.assertEqual(jobs.request(request)[0], 409)
                self.assertFalse(jobs.workers)

    def test_pause_saves_a_prefix_and_manual_resume_reproduces_the_same_pool(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets, scripts = root / 'games/assets', root / 'tests'
            assets.mkdir(parents=True)
            scripts.mkdir()
            for path in open_server.fengsheng_sources():
                shutil.copy(path, assets)
            for name in ['fengsheng-benchmark.cjs', 'fengsheng-opening-pool.cjs']:
                shutil.copy(open_server.BASE_DIR / 'tests' / name, scripts)
            script = scripts / 'fengsheng-opening-pool.cjs'
            # Keep real seats, workers, admission and checkpoints. Script the winners so
            # all three quotas fill quickly and one group shifts after its second pass.
            script.write_text(script.read_text().replace('now - lastWrite < 5000', 'false')
                              .replace('yield* super.run();', '')
                              .replace('if (!lineup) {', """
                const wins = [25, 25, trial < 50 ? 30 : 25, 20][seed % 4];
                m.winner = trial % 50 === 0 && seed % 4 === 3 ? '平手' : trial % 50 < wins ? '潛伏戰線' : '軍情處';
                m.events.push({ kind: 'victory', seat: null, roundLimit: true });
                if (!lineup) {
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
            """))
            version = re.search(r'const currentRulesVersion = (\d+);', (assets / 'fengsheng.js').read_text())[1]
            sample = ['4', '50', '2', '100057', version, '2']
            spawn = subprocess.Popen

            def small_pool(command, **kwargs):
                self.assertEqual(command, ['node', str(script), '--ensure'])
                return spawn(command + sample, **kwargs)

            def action(jobs, name):
                status = jobs.request()[1]
                args = dict(job='pool', action=name, key=status['key'], goal=status['pool']['goal'])
                return jobs.request(args)

            with patch.multiple(open_server, BASE_DIR=root, ASSETS_DIR=assets):
                with patch.object(subprocess, 'Popen', small_pool):
                    with open_server.GameServer(('127.0.0.1', 0), open_server.GameHandler) as server:
                        jobs = server.fengsheng_jobs
                        idle = jobs.request()[1]['pool']
                        self.assertEqual(idle['goal'], 600)
                        self.assertEqual(idle['perBand'], 200)
                        self.assertEqual(idle['bands'], {'50': 0, '55': 0, '60': 0})
                        self.assertEqual(action(jobs, 'resume')[0], 409)
                        self.assertEqual(action(jobs, 'pause')[0], 409)
                        self.assertEqual(action(jobs, 'start')[0], 202)
                        end = time.monotonic() + 20
                        while jobs.request()[1]['pool']['completed'] < 1:
                            self.assertLess(time.monotonic(), end)
                            self.assertIn('pool', jobs.workers)
                            time.sleep(0.02)
                        self.assertEqual(action(jobs, 'pause')[1]['pool']['state'], 'pausing')
                        self.assertEqual(jobs.workers['pool'].wait(timeout=30), 0)
                        paused = jobs.request()[1]['pool']
                        self.assertEqual(paused['state'], 'paused')
                        self.assertEqual(paused['workers'], 0)
                        self.assertLess(paused['completed'], paused['goal'])
                        self.assertEqual(paused['goal'], 12)
                        self.assertEqual(sum(paused['bands'].values()), paused['completed'])
                        self.assertGreaterEqual(paused['tested'], paused['completed'])
                        self.assertNotIn('rows', paused)
                        self.assertFalse(list(assets.glob('fengsheng-openings-*.js')))
                    with open_server.GameServer(('127.0.0.1', 0), open_server.GameHandler) as server:
                        jobs = server.fengsheng_jobs
                        self.assertEqual(jobs.request()[1]['pool'], paused)
                        self.assertFalse(jobs.workers)
                        self.assertEqual(action(jobs, 'start')[0], 409)
                        self.assertEqual(action(jobs, 'resume')[0], 202)
                        self.assertEqual(action(jobs, 'resume')[0], 409)
                        self.assertEqual(jobs.workers['pool'].wait(timeout=30), 0)
                        final = jobs.request()[1]
                        self.assertEqual(final['pool']['state'], 'complete')
                        self.assertEqual(final['pool']['completed'], 12)
                        self.assertEqual(final['pool']['bands'], {'50': 4, '55': 4, '60': 4})
                        self.assertGreater(final['pool']['tested'], 12)
                        self.assertEqual(final['benchmark']['state'], 'idle')
                pool, = assets.glob('fengsheng-openings-*.js')
                actual = pool.read_bytes()
                subprocess.run(['node', script, '--check', *sample], cwd=root, timeout=30, check=True)
                rows = [json.loads(line.strip().rstrip(',')) for line in pool.read_text().splitlines()
                        if line.strip().startswith('{"seed"')]
                self.assertEqual(sorted(row['redWins'] for row in rows), [38] * 4 + [50] * 4 + [55] * 4)
                self.assertEqual(sorted(row['draws'] for row in rows), [0] * 8 + [2] * 4)
                self.assertTrue(all(row['eliminationWins'] == 0 for row in rows))
                self.assertTrue(all(row['games'] == 100 for row in rows))
                pool.write_bytes(actual.replace(b'"redWins":55', b'"redWins":50', 1))
                self.assertNotEqual(subprocess.run(['node', script, '--check', *sample], cwd=root,
                                                   timeout=30, capture_output=True).returncode, 0)
                subprocess.run(['node', script, *sample], cwd=root, timeout=30, check=True)
                self.assertEqual(actual, pool.read_bytes())

    @unittest.skipUnless(hasattr(os, 'pidfd_open'), 'Linux worker handoff')
    def test_in_memory_handoff_only_controls_the_registered_worker(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            scripts = root / 'tests'
            scripts.mkdir()
            script = scripts / 'fengsheng-opening-pool.cjs'
            script.write_text("console.log('40 / 1000'); setInterval(() => {}, 60000);")
            jobs = open_server.FengshengJobs(root, open_server.ASSETS_DIR, open_server.fengsheng_source_hash)
            jobs.pool_folder = root
            log = root / 'log'
            with log.open('wb') as output:
                output.write(b'800 / 1000\n')
                output.flush()
                offset = output.tell()
                worker = subprocess.Popen(['node', str(script), '--ensure'], stdout=output)
                try:
                    end = time.monotonic() + 10
                    while log.stat().st_size == offset:
                        self.assertLess(time.monotonic(), end)
                        time.sleep(0.02)
                    ticks = int(Path(f'/proc/{worker.pid}/stat').read_text().split()[21])
                    handoff = dict(pid=worker.pid, workers=1, startTicks=ticks - 1, offset=offset)
                    path = root / 'handoff.json'
                    path.write_text(json.dumps(handoff))
                    self.assertIsNone(jobs._legacy_pool('pause'))
                    handoff['startTicks'] = ticks
                    path.write_text(json.dumps(handoff))
                    self.assertEqual(jobs._legacy_pool()['completed'], 40)
                    self.assertEqual(jobs._legacy_pool('pause')['state'], 'paused')
                    os.waitpid(worker.pid, os.WUNTRACED)
                    self.assertEqual(jobs._legacy_pool()['state'], 'paused')
                    self.assertEqual(jobs._legacy_pool('resume')['state'], 'running')
                finally:
                    worker.kill()
                    worker.wait()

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
        # Exercise a real, single-band legacy pool with a two-game sample.
        version = 114
        engine.write_text(re.sub(r"const currentRulesVersion = \d+;", f"const currentRulesVersion = {version};", rules))
        pool = assets / f"fengsheng-openings-v{version}.js"
        # These two seeds pass the normal hand limits with the v111 BOT.
        sample = ["2", "2", "50", "100059"]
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
