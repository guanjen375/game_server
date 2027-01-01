"""Manual controls for the two independent Fengsheng simulations."""
import hashlib
import json
import os
import re
import signal
import subprocess
import threading
from datetime import datetime, timezone
from http import HTTPStatus
from pathlib import Path

POOL_BANDS = ("50", "55", "60")
OPENINGS_PER_BAND = 200
POOL_GOAL = len(POOL_BANDS) * OPENINGS_PER_BAND


def read_report(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}


def benchmark_running(folder):
    # The CLI and dashboard share the generator's single-writer lock.
    try:
        pid = int((folder / "worker.pid").read_text())
        if pid > 0:
            os.kill(pid, 0)
            return True
    except (ValueError, OSError, OverflowError):
        pass
    return False


class FengshengJobs:
    def __init__(self, root, assets, source_hash):
        self.root = root
        self.assets = assets
        self.source_hash = source_hash
        self.scripts = {"benchmark": root / "tests/fengsheng-benchmark.cjs",
                        "pool": root / "tests/fengsheng-opening-pool.cjs"}
        self.lock = threading.Lock()
        self.workers = {}
        self.failed = set()
        self.closed = False
        self.pool_folder = None
        self.previous_pool = None

    def _reap(self):
        for job, worker in list(self.workers.items()):
            result = worker.poll()
            if result is not None:
                del self.workers[job]
                if result:
                    self.failed.add(job)
                    print(f"風聲 {job} 結束碼 {result}，等候手動重試", flush=True)

    def reap(self):
        with self.lock:
            self._reap()

    def close(self):
        with self.lock:
            self.closed = True
            for worker in self.workers.values():
                if worker.poll() is None:
                    worker.terminate()
                worker.wait()
            self.workers.clear()

    def _status(self):
        self._reap()
        version = int(re.search(r"const currentRulesVersion = (\d+);", (self.assets / "fengsheng.js").read_text())[1])
        source = self.source_hash()
        # Match the benchmark's run directory even when latest.json belongs to an older BOT.
        method = hashlib.sha256(self.scripts["benchmark"].read_bytes()).hexdigest()
        key = f"v{version}-" + hashlib.sha256((source + method).encode()).hexdigest()[:20]
        folder = self.root / "reports/fengsheng/benchmark"
        report = read_report(folder / key / "report.json")
        latest = read_report(folder / "latest.json") if (self.assets / "fengsheng-benchmark.txt").is_file() else {}
        state = "idle"
        if "benchmark" in self.workers or benchmark_running(folder):
            state = "running"
        elif report.get("status") == "complete" and latest.get("key") == key:
            state = "complete"
        elif report.get("status") == "paused":
            state = "paused"
        elif "benchmark" in self.failed:
            state = "failed"
        elif report:
            state = "stopped"
        benchmark = dict(state=state, completed=report.get("completed", 0), target=report.get("target", 50000),
                         goal=report.get("nextTarget", report.get("batchTarget", 10000)),
                         workers=report.get("workers", 0) if state == "running" else 0,
                         reportVersion=latest.get("version"), current=latest.get("key") == key)

        pool = self._pool_status(version, source)
        return dict(version=version, key=key, benchmark=benchmark, pool=pool)

    def _legacy_pool(self, action=None):
        """An in-flight pre-checkpoint run only has the rows in memory and logs every 20.

        Only a server-local handoff can identify it. Pin the process and check its
        start time and command before ever sending a pause or resume signal.
        """
        handoff = read_report(self.pool_folder / "handoff.json")
        if not handoff or not hasattr(os, "pidfd_open"):
            return None
        pid = handoff["pid"]
        proc = Path("/proc") / str(pid)
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            return None
        try:
            stat = (proc / "stat").read_text().rsplit(")", 1)[1].split()
            expected = [b"node", os.fsencode(self.scripts["pool"]), b"--ensure", b""]
            if (stat[0] == "Z" or int(stat[19]) != handoff["startTicks"] or
                    (proc / "cmdline").read_bytes().split(b"\0") != expected):
                return None
            paused = stat[0] == "T"
            if action:
                if action != ("resume" if paused else "pause"):
                    return None
                signal.pidfd_send_signal(fd, signal.SIGCONT if paused else signal.SIGSTOP)
                paused = not paused
            # Read only numeric milestones from this run. Never serve the log itself.
            with (proc / "fd/1").open("rb") as stream:
                stream.seek(handoff["offset"])
                milestones = re.findall(rb"^(\d+) / 1000$", stream.read(), re.M)
            completed = int(milestones[-1]) if milestones else 0
            if completed != handoff.get("completed") or action:
                handoff.update(completed=completed, updatedAt=datetime.now(timezone.utc).isoformat())
                temp = self.pool_folder / "handoff.tmp"
                temp.write_text(json.dumps(handoff))
                temp.replace(self.pool_folder / "handoff.json")
            return dict(state="paused" if paused else "running", goal=1000, completed=completed,
                        workers=0 if paused else handoff["workers"], updatedAt=handoff["updatedAt"],
                        interval=20, inMemory=True)
        except (FileNotFoundError, ProcessLookupError):
            return None
        finally:
            os.close(fd)

    def _pool_status(self, version, source):
        # Never mix a partial simulation with the pool used to deal a game.
        folder = self.root / "reports/fengsheng/opening-pool" / f"v{version}-{source}"
        if self.pool_folder and self.pool_folder != folder:
            old = read_report(self.pool_folder / "progress.json")
            if old and old.get("state") != "complete":
                self.previous_pool = dict(version=old["version"], completed=old["completed"])
            self.failed.discard("pool")
            if "pool" in self.workers:
                # Older generators also honor this marker. Never attribute
                # their counts to the current version while they drain.
                (self.pool_folder / "pause").touch(exist_ok=True)
        if "pool" not in self.workers:
            self.pool_folder = folder
        progress = read_report(folder / "progress.json")
        pool = self.assets / f"fengsheng-openings-v{version}.js"
        try:
            with pool.open() as stream:
                header = stream.read(512)
        except FileNotFoundError:
            header = ""
        published = f"sourceHash: '{source}'" in header and f"rulesVersion: {version}," in header
        if published:
            state = "complete"
            # Pools built before checkpoints still have final counts in their header.
            counts = re.search(r"Accepted: (\d+)/(\d+)", header)
            if counts and progress.get("state") != "complete":
                progress = dict(goal=int(counts[1]), tested=int(counts[2]),
                                updatedAt=datetime.fromtimestamp(pool.stat().st_mtime, timezone.utc).isoformat())
        elif "pool" in self.workers:
            state = "pausing" if (self.pool_folder / "pause").exists() else "running"
        elif existing := self._legacy_pool():
            return existing
        elif "pool" in self.failed:
            state = "failed"
        elif progress and progress.get("state") != "complete":
            # A previous process stopped before publication. Wait for a manual resume.
            state = "paused"
        else:
            state = "stale" if header or self.previous_pool else "idle"
            progress = {}
        goal = progress.get("goal", POOL_GOAL if version >= 115 else 1000)
        completed = goal if published else progress.get("completed", 0)
        tiers = {}
        if version >= 115:
            per_band = progress.get("perBand", goal // len(POOL_BANDS))
            bands = progress.get("bands", {})
            if state in ("paused", "failed") and per_band > OPENINGS_PER_BAND:
                # The generator keeps the earliest qualifying seeds in each band when shrinking.
                goal, per_band = POOL_GOAL, OPENINGS_PER_BAND
                bands = {rate: min(n, per_band) for rate, n in bands.items()}
                completed = sum(bands.values())
            tiers = dict(perBand=per_band, bands={
                rate: per_band if published else bands.get(rate, 0) for rate in POOL_BANDS
            })
        if self.previous_pool and not published:
            tiers["previous"] = self.previous_pool
        return dict(state=state, goal=goal, completed=completed,
                    tested=progress.get("tested"), elapsedMs=progress.get("elapsedMs", 0),
                    updatedAt=progress.get("updatedAt"), interval=progress.get("interval", 1),
                    workers=progress.get("workers", 0) if state == "running" else 0, **tiers)

    def request(self, start=None):
        # A read never launches a process. Serialize the check and launch so a
        # double click or an old tab cannot start another batch.
        with self.lock:
            status = self._status()
            if start is None:
                return HTTPStatus.OK, status
            job = start.get("job")
            if job not in ("benchmark", "pool") or type(start.get("goal")) is not int:
                return HTTPStatus.BAD_REQUEST, {"error": "請選擇要執行的項目。"}
            current = status[job]
            action = start.get("action", "start")
            if action not in ("start", "pause", "resume") or (job != "pool" and action != "start"):
                return HTTPStatus.BAD_REQUEST, {"error": "不支援這項操作。"}
            conflict = HTTPStatus.CONFLICT, {"error": "進度已變更，請確認目前狀態。"}
            if self.closed or start.get("key") != status["key"] or start["goal"] != current["goal"]:
                return conflict
            state = current["state"]
            if current.get("inMemory"):
                changed = self._legacy_pool(action)
                if not changed:
                    return conflict
                status["pool"] = changed
                return HTTPStatus.ACCEPTED, status
            if action == "pause":
                if state != "running":
                    return conflict
                (self.pool_folder / "pause").touch()
                current["state"] = "pausing"
                return HTTPStatus.ACCEPTED, status
            if state in ("running", "pausing", "complete") or (job == "pool" and (action == "resume") != (state == "paused")):
                return conflict
            env = None
            if job == "pool":
                self.pool_folder.mkdir(parents=True, exist_ok=True)
                (self.pool_folder / "pause").unlink(missing_ok=True)
                env = dict(os.environ, FENGSHENG_POOL_DIR=str(self.pool_folder))
                self.previous_pool = None
                current.pop("previous", None)
            args = ["--continue", str(current["goal"])] if job == "benchmark" and state == "paused" else ["--ensure"]
            self.workers[job] = subprocess.Popen(["node", str(self.scripts[job]), *args], cwd=self.root,
                                                 stdin=subprocess.DEVNULL, env=env)
            self.failed.discard(job)
            current["state"] = "running"
            return HTTPStatus.ACCEPTED, status
