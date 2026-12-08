"""
SQLite storage for the admin pages: what was synced from ClickUp (people,
time entries, tasks) plus the few things an admin types in (each person's
weekly hours, forecast overrides and what-if projects).

SQLite ships with Python, so there's nothing extra to install. The file
lives at data/admin.db (gitignored); set ADMIN_DB_PATH to move it.
"""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import threading

from app.clickup import BASE_DIR

DB_PATH = Path(os.getenv("ADMIN_DB_PATH") or BASE_DIR / "data" / "admin.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,                       -- ClickUp user id
    name TEXT NOT NULL,
    email TEXT,
    in_clickup INTEGER NOT NULL DEFAULT 1,     -- 0 once they leave the workspace
    hours_per_week REAL NOT NULL DEFAULT 40,   -- typed by an admin
    counts_toward_capacity INTEGER NOT NULL DEFAULT 1
);

-- Raw ClickUp time entries, replaced on every sync
CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    person_id TEXT,
    date TEXT NOT NULL,
    hours REAL NOT NULL,
    billable INTEGER NOT NULL DEFAULT 0,
    task_id TEXT,
    task_name TEXT,
    list_id TEXT,
    list_name TEXT,
    folder_id TEXT,
    folder_name TEXT,
    space_id TEXT,
    space_name TEXT
);

-- ClickUp tasks in the active spaces, replaced on every sync
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT,
    status TEXT,
    closed INTEGER NOT NULL DEFAULT 0,
    due_date TEXT,
    estimate_hours REAL,
    assignees TEXT NOT NULL DEFAULT '[]',      -- JSON list of person ids
    url TEXT,
    list_id TEXT,
    list_name TEXT,
    folder_id TEXT,
    folder_name TEXT,
    space_id TEXT,
    space_name TEXT
);

-- Forecast: an admin's override of a current project's hours or end date
CREATE TABLE IF NOT EXISTS project_plans (
    project_id TEXT PRIMARY KEY,               -- ClickUp List id
    weekly_hours REAL,
    end_date TEXT
);

-- Forecast: possible new projects ("what if we take this on?")
CREATE TABLE IF NOT EXISTS prospects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    weekly_hours REAL NOT NULL,
    start_date TEXT NOT NULL,
    weeks INTEGER NOT NULL,
    included INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    message TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS entries_date ON entries(date);
CREATE INDEX IF NOT EXISTS tasks_list ON tasks(list_id);
"""

_write_lock = threading.RLock()
_initialized = set()


def _connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30)
    connection.row_factory = sqlite3.Row
    if str(DB_PATH) not in _initialized:
        connection.executescript(SCHEMA)
        _initialized.add(str(DB_PATH))
    return connection


def query(sql, params=()):
    connection = _connect()
    try:
        return [dict(row) for row in connection.execute(sql, params).fetchall()]
    finally:
        connection.close()


def query_one(sql, params=()):
    rows = query(sql, params)
    return rows[0] if rows else None


@contextmanager
def transaction():
    """A write transaction. Writes are serialized across threads."""
    with _write_lock:
        connection = _connect()
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()


def execute(sql, params=()):
    with transaction() as connection:
        return connection.execute(sql, params).lastrowid


def get_setting(key, default=None):
    row = query_one("SELECT value FROM settings WHERE key = ?", (key,))
    return json.loads(row["value"]) if row else default


def set_setting(key, value):
    execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value)),
    )
