"""Manual controls for the two independent Fengsheng simulations."""
import hashlib
import json
import os
import re
import subprocess
import threading
from http import HTTPStatus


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

        # Check the metadata of the atomically published file without starting Node.
        pool = self.assets / f"fengsheng-openings-v{version}.js"
        try:
            with pool.open() as stream:
                header = stream.read(512)
        except FileNotFoundError:
            header = ""
        if "pool" in self.workers:
            state = "running"
        elif f"sourceHash: '{source}'" in header and f"rulesVersion: {version}," in header:
            state = "complete"
        elif "pool" in self.failed:
            state = "failed"
        else:
            state = "stale" if header else "idle"
        return dict(version=version, key=key, benchmark=benchmark, pool=dict(state=state, goal=1000))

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
            if (self.closed or start.get("key") != status["key"] or start["goal"] != current["goal"]
                    or current["state"] in ("running", "complete")):
                return HTTPStatus.CONFLICT, {"error": "進度已變更，請確認目前狀態。"}
            args = ["--continue", str(current["goal"])] if current["state"] == "paused" else ["--ensure"]
            self.workers[job] = subprocess.Popen(["node", str(self.scripts[job]), *args], cwd=self.root,
                                                 stdin=subprocess.DEVNULL)
            self.failed.discard(job)
            current["state"] = "running"
            return HTTPStatus.ACCEPTED, status
