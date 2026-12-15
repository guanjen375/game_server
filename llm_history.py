"""LOCAL LLM 對話紀錄。帳號只用來分類，所有讀寫都限制在該編號的資料庫。"""

import json
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager

from local_llm import ChatError


ACCOUNTS = ("001", "002", "003", "004", "005")


class ChatHistory:
    def __init__(self, root):
        self.root = root

    def prepare(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        for account in ACCOUNTS:
            (self.root / account).mkdir(mode=0o700, exist_ok=True)

    @contextmanager
    def database(self, account):
        if account not in ACCOUNTS:
            raise ChatError(400, "請輸入 001 到 005 的帳號。")
        try:
            folder = self.root / account
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            with closing(sqlite3.connect(folder / "history.sqlite3")) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA foreign_keys = ON")
                db.execute("""CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL)""")
                db.execute("""CREATE TABLE IF NOT EXISTS turns (
                    conversation TEXT REFERENCES conversations(id) ON DELETE CASCADE,
                    seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (conversation, seq))""")
                yield db
        except (OSError, sqlite3.Error, ValueError) as error:
            raise ChatError(500, "無法讀寫對話紀錄，請檢查 llm_data 的權限及可用空間。") from error

    @staticmethod
    def find(db, key):
        if not isinstance(key, str):
            raise ChatError(400, "請指定對話。")
        row = db.execute("SELECT * FROM conversations WHERE id = ?", (key,)).fetchone()
        if not row:
            raise ChatError(404, "這個帳號沒有這段對話，請重新整理清單。")
        return dict(row)

    def manage(self, data):
        action, key = data.get("action"), data.get("conversation")
        with self.database(data.get("account")) as db:
            if action == "list":
                return {"conversations": [dict(r) for r in db.execute(
                    "SELECT * FROM conversations ORDER BY updated DESC, rowid DESC")]}
            if action == "open":
                db.execute("BEGIN")
                meta = self.find(db, key)
                rows = db.execute("SELECT data FROM turns WHERE conversation = ? ORDER BY seq", (key,))
                return {"conversation": meta, "turns": [json.loads(r[0]) for r in rows]}
            db.execute("BEGIN IMMEDIATE")
            self.find(db, key)
            if action == "delete":
                db.execute("DELETE FROM conversations WHERE id = ?", (key,))
                return {"deleted": key}
            if action == "rename":
                title = data.get("title")
                if not isinstance(title, str) or not 1 <= len(title.strip()) <= 80:
                    raise ChatError(400, "對話名稱需有 1 到 80 個字。")
                db.execute("UPDATE conversations SET title = ? WHERE id = ?", (title.strip(), key))
                return {"conversation": self.find(db, key)}
            raise ChatError(400, "不支援的對話操作。")

    def check_and_get_query(self, data):
        # 先拒絕過期分頁，推論期間不持有資料庫連線或鎖。
        with self.database(data.get("account")) as db:
            key = data.get("conversation")
            version = data.get("version", 0)
            expected = 0 if key is None else self.find(db, key)["version"]
            if type(version) is not int or version != expected:
                raise ChatError(409, "對話已在其他分頁更新，請重新開啟這段對話。")
            if key and data.get("web_mode", "auto") == "auto":
                last = db.execute("SELECT data FROM turns WHERE conversation = ? AND seq = ?", (key, version)).fetchone()
                return json.loads(last[0])["web_query"] if last else ""
            return ""

    def append(self, data, turn):
        key = data.get("conversation")
        now = time.time_ns() // 1_000_000
        with self.database(data["account"]) as db:
            if key is None:
                key = secrets.token_hex(16)
                title = " ".join(turn["question"].split())[:40]
                db.execute("INSERT INTO conversations VALUES (?, ?, ?, 1)", (key, title, now))
            else:
                changed = db.execute("""UPDATE conversations SET updated = ?, version = version + 1
                    WHERE id = ? AND version = ?""", (now, key, data["version"]))
                if not changed.rowcount:
                    raise ChatError(409, "對話已變更或刪除，這次回答未儲存。請先複製回答。")
            meta = self.find(db, key)
            db.execute("INSERT INTO turns VALUES (?, ?, ?)",
                       (key, meta["version"], json.dumps(turn, ensure_ascii=False)))
            return meta
