"""
SQLite storage for the admin planner (roles, people, projects, baselines,
budgets, change orders, forecasts, staffing plans and synced ClickUp hours).

SQLite ships with Python, so there's nothing extra to install. The file
lives at data/planner.db (gitignored); set PLANNER_DB_PATH to move it. On a
serverless host it lives in /tmp (see DATA_DIR in clickup.py).
"""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import threading

from app.clickup import DATA_DIR

DB_PATH = Path(os.getenv("PLANNER_DB_PATH") or DATA_DIR / "planner.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    code TEXT NOT NULL DEFAULT '',
    group1 TEXT NOT NULL DEFAULT '',
    group2 TEXT NOT NULL DEFAULT '',
    group3 TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,                 -- ClickUp user id
    name TEXT NOT NULL,
    email TEXT,
    in_clickup INTEGER NOT NULL DEFAULT 1,
    also_roles TEXT NOT NULL DEFAULT '[]',   -- JSON list of role ids
    status TEXT NOT NULL DEFAULT '',          -- '', Active, On leave, Inactive
    core INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT '',            -- '', Employee, Contractor
    hours_per_week REAL NOT NULL DEFAULT 40,
    home_project_id TEXT,
    counts_toward_capacity INTEGER NOT NULL DEFAULT 1
);

-- A person's main role over time. effective_from NULL = since the start.
CREATE TABLE IF NOT EXISTS person_roles (
    id INTEGER PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    effective_from TEXT
);

CREATE TABLE IF NOT EXISTS types (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT ''
);

-- A client is a ClickUp Folder (new layout) and/or a legacy Space.
CREATE TABLE IF NOT EXISTS clients (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    folder_id TEXT UNIQUE,
    legacy_space_id TEXT UNIQUE,
    cutover_date TEXT
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,                 -- default: ClickUp List id
    clickup_list_id TEXT UNIQUE,
    client_id TEXT REFERENCES clients(id),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type_id INTEGER REFERENCES types(id),
    status TEXT NOT NULL DEFAULT 'existing',  -- existing, prospective, completed
    use_as_history INTEGER NOT NULL DEFAULT 0,
    start_date TEXT,
    finish_date TEXT,
    budget_hours REAL,
    source TEXT NOT NULL DEFAULT 'clickup',   -- clickup, manual, history_range
    range_start TEXT,
    range_end TEXT
);

CREATE TABLE IF NOT EXISTS baselines (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    week TEXT NOT NULL,
    hours REAL NOT NULL,
    PRIMARY KEY (project_id, role_id, week)
);

CREATE TABLE IF NOT EXISTS budgets (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    original_hours REAL NOT NULL,
    PRIMARY KEY (project_id, role_id)
);

CREATE TABLE IF NOT EXISTS change_orders (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number TEXT NOT NULL,
    date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Pending',   -- Pending, Approved, Rejected
    include_in_forecast INTEGER NOT NULL DEFAULT 0,
    UNIQUE (project_id, number)
);

CREATE TABLE IF NOT EXISTS change_lines (
    id INTEGER PRIMARY KEY,
    change_id INTEGER NOT NULL REFERENCES change_orders(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    hours REAL NOT NULL
);

-- Raw ClickUp time entries, kept so totals can always be rebuilt.
CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    person_id TEXT,
    date TEXT NOT NULL,
    hours REAL NOT NULL,
    billable INTEGER NOT NULL DEFAULT 0,
    list_id TEXT,
    list_name TEXT,
    folder_id TEXT,
    folder_name TEXT,
    space_id TEXT,
    space_name TEXT,
    task_id TEXT,
    task_name TEXT
);

-- Admin corrections, kept apart from synced hours (ClickUp stays the source).
CREATE TABLE IF NOT EXISTS adjustments (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL,
    week TEXT NOT NULL,
    hours REAL NOT NULL,
    billable INTEGER NOT NULL DEFAULT 1,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS forecasts (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    settings TEXT NOT NULL,      -- JSON: method, status_week, finish_week, typed, left_out
    weekly TEXT NOT NULL,        -- JSON: {role_id: {week: hours}}
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS legacy_team_roles (
    list_id TEXT PRIMARY KEY,
    list_name TEXT NOT NULL DEFAULT '',
    role_id INTEGER REFERENCES roles(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS staffing_plans (
    kind TEXT PRIMARY KEY,       -- working, saved
    saved_at TEXT,
    payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS takeovers (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    from_person TEXT NOT NULL,
    to_person TEXT NOT NULL,
    week_from TEXT NOT NULL,
    approved_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_favorites (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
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

-- Forecast overview: an admin's override of a current ClickUp List's
-- hours still to do or end date (NULL = worked out from past projects)
CREATE TABLE IF NOT EXISTS project_plans (
    list_id TEXT PRIMARY KEY,
    hours_to_go REAL,
    end_date TEXT
);

-- Forecast overview: quick "what if we take this on?" projects
CREATE TABLE IF NOT EXISTS prospects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type_id INTEGER REFERENCES types(id) ON DELETE SET NULL,
    total_hours REAL NOT NULL,
    start_date TEXT NOT NULL,
    weeks INTEGER NOT NULL,
    included INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    message TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS entries_person ON entries(person_id);
CREATE INDEX IF NOT EXISTS entries_date ON entries(date);
CREATE INDEX IF NOT EXISTS tasks_list ON tasks(list_id);
CREATE INDEX IF NOT EXISTS entries_list ON entries(list_id);
CREATE INDEX IF NOT EXISTS person_roles_person ON person_roles(person_id);
"""

_write_lock = threading.RLock()
_initialized = set()

# Bumped on every write, so cached calculations know when to rebuild
_version = 0


def version():
    return _version


# Columns added after a table was first created: (table, column, definition)
MIGRATIONS = [
    ("people", "counts_toward_capacity", "INTEGER NOT NULL DEFAULT 1"),
]


def _migrate(connection):
    for table, column, definition in MIGRATIONS:
        columns = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
        if column not in columns:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    connection.commit()


def _connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    if str(DB_PATH) not in _initialized:
        connection.executescript(SCHEMA)
        _migrate(connection)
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
    global _version
    with _write_lock:
        connection = _connect()
        try:
            yield connection
            connection.commit()
            _version += 1
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()


def execute(sql, params=()):
    with transaction() as connection:
        cursor = connection.execute(sql, params)
        return cursor.lastrowid


def get_setting(key, default=None):
    row = query_one("SELECT value FROM settings WHERE key = ?", (key,))
    return json.loads(row["value"]) if row else default


def set_setting(key, value):
    execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value)),
    )
