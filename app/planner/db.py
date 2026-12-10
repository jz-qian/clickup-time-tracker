"""
Storage for the admin pages and planner (roles, people, projects,
baselines, budgets, change orders, forecasts, synced ClickUp hours and
tasks).

Two engines, the same SQL:
  - Postgres, when DATABASE_URL (or POSTGRES_URL) is set, the same database
    member accounts use. Needed on Vercel: each request can land on a
    different serverless instance, each with its own /tmp, so a SQLite file
    there makes saved roles vanish and synced tasks come and go.
  - SQLite otherwise, at data/planner.db (gitignored; PLANNER_DB_PATH moves
    it). Fine on a normal server or a laptop.

Write SQL in SQLite's dialect with ? placeholders and portable upserts
(INSERT ... ON CONFLICT ...); the Postgres connection translates the
placeholders and types.
"""

from contextlib import contextmanager
from decimal import Decimal
import json
import os
from pathlib import Path
import re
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

# Columns added after a table was first created: (table, column, definition)
MIGRATIONS = [
    ("people", "counts_toward_capacity", "INTEGER NOT NULL DEFAULT 1"),
]

# Names that must be unique regardless of case (SQLite: COLLATE NOCASE)
NOCASE_UNIQUE = [("roles", "name"), ("types", "name")]

# Tables whose integer id is assigned by the database (lastrowid)
ID_TABLES = {
    "roles", "person_roles", "types", "change_orders", "change_lines", "adjustments",
    "takeovers", "report_favorites", "prospects", "sync_log",
}


def _integrity_errors():
    errors = [sqlite3.IntegrityError]
    try:
        import psycopg

        errors.append(psycopg.IntegrityError)
    except ImportError:
        pass
    return tuple(errors)


# A duplicate name, a missing record it points to...: catch these
IntegrityErrors = _integrity_errors()


def database_url():
    """The Postgres URL, or None to use the SQLite file."""
    return os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL") or None


def engine():
    return "postgres" if database_url() else "sqlite"


# --------------------------------------------------
# SQLite
# --------------------------------------------------

def _sqlite_migrate(connection):
    for table, column, definition in MIGRATIONS:
        columns = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
        if column not in columns:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    connection.commit()


def _sqlite_connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    if str(DB_PATH) not in _initialized:
        connection.executescript(SCHEMA)
        _sqlite_migrate(connection)
        _initialized.add(str(DB_PATH))
    return connection


# --------------------------------------------------
# Postgres
# --------------------------------------------------

def _pg_sql(sql):
    """SQLite-dialect SQL with ? placeholders -> psycopg's %s. SQLite's
    null-safe `a IS ?` becomes `a IS NOT DISTINCT FROM %s`."""
    sql = re.sub(r"\bIS\s+NOT\s+\?", "IS DISTINCT FROM ?", sql, flags=re.IGNORECASE)
    sql = re.sub(r"\bIS\s+\?", "IS NOT DISTINCT FROM ?", sql, flags=re.IGNORECASE)
    return sql.replace("%", "%%").replace("?", "%s")


def _pg_schema():
    schema = SCHEMA.replace("INTEGER PRIMARY KEY", "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY")
    schema = re.sub(r"\bINTEGER\b", "BIGINT", schema)
    schema = re.sub(r"\bREAL\b", "DOUBLE PRECISION", schema)
    schema = schema.replace(" COLLATE NOCASE", "")
    # Comments may contain semicolons; drop them before splitting
    schema = re.sub(r"--[^\n]*", "", schema)
    return [statement.strip() for statement in schema.split(";") if statement.strip()]


def _plain(value):
    # SUM() and AVG() come back as Decimal; everything here wants floats
    return float(value) if isinstance(value, Decimal) else value


class _PgCursor:
    def __init__(self, cursor, lastrowid=None):
        self._cursor = cursor
        self.lastrowid = lastrowid
        self.rowcount = cursor.rowcount

    def _rows(self, rows):
        return [{key: _plain(value) for key, value in row.items()} for row in rows]

    def fetchall(self):
        return self._rows(self._cursor.fetchall()) if self._cursor.description else []

    def fetchone(self):
        if not self._cursor.description:
            return None
        row = self._cursor.fetchone()
        return self._rows([row])[0] if row else None

    def __iter__(self):
        return iter(self.fetchall())


class _PgConnection:
    """Enough of sqlite3.Connection's interface for this app."""

    def __init__(self, connection):
        self._connection = connection

    def execute(self, sql, params=()):
        statement = sql.strip()
        returning = False
        match = re.match(r"INSERT\s+INTO\s+(\w+)", statement, re.IGNORECASE)
        if match and match.group(1) in ID_TABLES and "RETURNING" not in statement.upper():
            statement += " RETURNING id"
            returning = True
        cursor = self._connection.execute(_pg_sql(statement), tuple(params))
        lastrowid = None
        if returning:
            row = cursor.fetchone()
            lastrowid = row["id"] if row else None
        return _PgCursor(cursor, lastrowid)

    def executemany(self, sql, rows):
        rows = [tuple(row) for row in rows]
        if rows:
            with self._connection.cursor() as cursor:
                cursor.executemany(_pg_sql(sql), rows)
        return None

    def commit(self):
        self._connection.commit()

    def rollback(self):
        self._connection.rollback()

    def close(self):
        # Kept open and reused (see _pg_connect); just end any transaction
        if not self._connection.closed:
            self._connection.rollback()


_pg = {"connection": None, "url": None}


def _pg_connect():
    """One connection per instance, reused: connecting to a hosted database
    takes longer than most queries. Callers hold _write_lock."""
    import psycopg
    from psycopg.rows import dict_row

    url = database_url()
    connection = _pg["connection"]
    if connection is not None and (connection.closed or _pg["url"] != url or connection.broken):
        try:
            connection.close()
        except Exception:
            pass
        connection = None
    if connection is None:
        connection = psycopg.connect(url, row_factory=dict_row, connect_timeout=15, prepare_threshold=None)
        _pg.update(connection=connection, url=url)

    if url not in _initialized:
        with connection.transaction():
            # Several instances may start at once; one creates the tables
            connection.execute("SELECT pg_advisory_xact_lock(7461001)")
            for statement in _pg_schema():
                connection.execute(statement)
            for table, column in NOCASE_UNIQUE:
                connection.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS {table}_{column}_nocase ON {table} (LOWER({column}))")
            for table, column, definition in MIGRATIONS:
                definition = re.sub(r"\bINTEGER\b", "BIGINT", definition)
                connection.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} {definition}")
            connection.execute(
                "INSERT INTO settings (key, value) VALUES ('data_version', '0') ON CONFLICT (key) DO NOTHING"
            )
        _initialized.add(url)
    return _PgConnection(connection)


def reset_postgres_connection():
    """Forget the open connection and schema check (tests)."""
    if _pg["connection"] is not None:
        try:
            _pg["connection"].close()
        except Exception:
            pass
    _pg.update(connection=None, url=None)
    _initialized.discard(database_url())


# --------------------------------------------------
# The interface every module uses
# --------------------------------------------------

def _connect():
    return _pg_connect() if database_url() else _sqlite_connect()


def version():
    """Changes whenever anything is written. With Postgres other instances
    write too, so the counter lives in the database."""
    if database_url():
        row = query_one("SELECT value FROM settings WHERE key = 'data_version'")
        return int(json.loads(row["value"])) if row else 0
    return _version


_local = threading.local()


def query(sql, params=()):
    if database_url():
        with _write_lock:
            open_transaction = getattr(_local, "connection", None)
            if open_transaction is not None:
                # Inside transaction(): read on its connection, uncommitted
                return open_transaction.execute(sql, params).fetchall()
            connection = _connect()
            try:
                rows = connection.execute(sql, params).fetchall()
                connection.commit()
                return rows
            except Exception:
                connection.rollback()
                raise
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
        if database_url() and getattr(_local, "connection", None) is not None:
            # Nested: part of the outer transaction
            yield _local.connection
            return
        connection = _connect()
        _local.connection = connection if database_url() else None
        try:
            yield connection
            if database_url():
                connection.execute(
                    "UPDATE settings SET value = CAST(CAST(value AS BIGINT) + 1 AS TEXT) WHERE key = 'data_version'"
                )
            connection.commit()
            _version += 1
        except Exception:
            connection.rollback()
            raise
        finally:
            _local.connection = None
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
