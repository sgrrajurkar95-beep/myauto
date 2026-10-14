"""SQLite storage. One small file under the data directory holds everything."""
import json
import sqlite3
import threading
from contextlib import contextmanager

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name  TEXT NOT NULL DEFAULT '',
    added TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaigns (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    subject  TEXT NOT NULL,
    design   TEXT NOT NULL,
    created  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaign_recipients (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    email       TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending',  -- pending | sent | failed
    error       TEXT NOT NULL DEFAULT '',
    sent_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_recipients_sent_at ON campaign_recipients(sent_at);
"""


class Database:
    def __init__(self, path):
        self.path = path
        self._lock = threading.Lock()
        with self.connect() as conn:
            conn.executescript(SCHEMA)

    @contextmanager
    def connect(self):
        # Serialise writers; the app is single-user so contention is negligible.
        with self._lock:
            conn = sqlite3.connect(self.path)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    # --- settings -------------------------------------------------------
    def get_setting(self, key, default=None):
        with self.connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else default

    def set_setting(self, key, value):
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO settings(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps(value)),
            )

    # --- contacts -------------------------------------------------------
    def list_contacts(self):
        with self.connect() as conn:
            rows = conn.execute("SELECT id, email, name FROM contacts ORDER BY id DESC").fetchall()
        return [dict(r) for r in rows]

    def add_contacts(self, contacts):
        """Insert (email, name) pairs; existing emails are skipped. Returns count added."""
        added = 0
        with self.connect() as conn:
            for email, name in contacts:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO contacts(email, name) VALUES(?, ?)", (email, name)
                )
                added += cur.rowcount
        return added

    def delete_contacts(self, ids):
        with self.connect() as conn:
            conn.executemany("DELETE FROM contacts WHERE id = ?", [(i,) for i in ids])

    def delete_all_contacts(self):
        with self.connect() as conn:
            conn.execute("DELETE FROM contacts")

    # --- campaigns ------------------------------------------------------
    def create_campaign(self, subject, design, recipients):
        with self.connect() as conn:
            cur = conn.execute(
                "INSERT INTO campaigns(subject, design) VALUES(?, ?)",
                (subject, json.dumps(design)),
            )
            cid = cur.lastrowid
            conn.executemany(
                "INSERT INTO campaign_recipients(campaign_id, email, name) VALUES(?, ?, ?)",
                [(cid, r["email"], r.get("name", "")) for r in recipients],
            )
        return cid

    def get_campaign(self, cid):
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM campaigns WHERE id = ?", (cid,)).fetchone()
        if not row:
            return None
        c = dict(row)
        c["design"] = json.loads(c["design"])
        return c

    def list_campaigns(self, limit=20):
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT c.id, c.subject, c.created,
                       COUNT(r.id) AS total,
                       SUM(r.status = 'sent') AS sent,
                       SUM(r.status = 'failed') AS failed,
                       SUM(r.status = 'pending') AS pending
                FROM campaigns c LEFT JOIN campaign_recipients r ON r.campaign_id = c.id
                GROUP BY c.id ORDER BY c.id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def pending_recipients(self, cid):
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT id, email, name FROM campaign_recipients "
                "WHERE campaign_id = ? AND status = 'pending' ORDER BY id",
                (cid,),
            ).fetchall()
        return [dict(r) for r in rows]

    def failed_recipients(self, cid):
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT email, error FROM campaign_recipients "
                "WHERE campaign_id = ? AND status = 'failed' ORDER BY id",
                (cid,),
            ).fetchall()
        return [dict(r) for r in rows]

    def retry_failed(self, cid):
        with self.connect() as conn:
            conn.execute(
                "UPDATE campaign_recipients SET status = 'pending', error = '' "
                "WHERE campaign_id = ? AND status = 'failed'",
                (cid,),
            )

    def mark_recipient(self, rid, status, error=""):
        with self.connect() as conn:
            conn.execute(
                "UPDATE campaign_recipients SET status = ?, error = ?, sent_at = datetime('now') "
                "WHERE id = ?",
                (status, error[:500], rid),
            )

    def sent_since(self, sqlite_modifier):
        """Count emails sent (successfully or not, both use quota) since now+modifier."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM campaign_recipients "
                "WHERE status IN ('sent', 'failed') AND sent_at >= datetime('now', ?)",
                (sqlite_modifier,),
            ).fetchone()
        return row["n"]
