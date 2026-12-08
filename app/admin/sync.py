"""
Automatic ClickUp sync for the admin pages.

Pulls every workspace member, every time entry and every task in the active
spaces into SQLite, so the admin pages are quick and always match ClickUp.
Nobody has to press a button; the backend syncs:
  - when it starts, then every `sync_interval_minutes` (default 15);
  - when an admin opens the admin pages and the data is older than that;
  - right away when ClickUp's webhook reports tracked time or task changes.
Open admin pages reload themselves when a sync finishes. Each sync also
rebuilds the archived clients summary in the background.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import logging
import os
import threading

from app import clickup
from app.admin import db

logger = logging.getLogger(__name__)

DEFAULT_SYNC_INTERVAL_MINUTES = 15
HIDDEN_FOLDER_NAME = "hidden"

_sync_lock = threading.Lock()
_rerun_requested = threading.Event()

# ClickUp webhook events that can change hours, tasks or people
SYNC_EVENTS = {
    "taskTimeTrackedUpdated",
    "taskCreated",
    "taskUpdated",
    "taskDeleted",
    "taskMoved",
    "taskStatusUpdated",
    "taskDueDateUpdated",
    "taskAssigneeUpdated",
    "listCreated",
    "listUpdated",
    "listDeleted",
    "folderCreated",
    "folderUpdated",
    "folderDeleted",
}


def auto_sync_enabled():
    return os.getenv("ADMIN_AUTO_SYNC", os.getenv("PLANNER_AUTO_SYNC", "1")) != "0" and bool(clickup.token)


def log(message):
    db.execute(
        "INSERT INTO sync_log (at, message) VALUES (?, ?)",
        (datetime.now().isoformat(timespec="seconds"), message),
    )
    # Keep the log short
    db.execute("DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 50)")


# --------------------------------------------------
# Where hours belong: a client and a project
# --------------------------------------------------

def client_of(row):
    """A client is the ClickUp Folder, or the Space for folderless lists."""
    folder_name = (row.get("folder_name") or "").strip()
    if row.get("folder_id") and folder_name.lower() != HIDDEN_FOLDER_NAME:
        return f"folder:{row['folder_id']}", folder_name
    if row.get("space_id"):
        return f"space:{row['space_id']}", row.get("space_name") or "Unknown space"
    return "none", "No client"


def project_of(row):
    """A project is the ClickUp List the time or task is in."""
    if row.get("list_id"):
        return row["list_id"], row.get("list_name") or "Unnamed list"
    return "none", "No project"


# --------------------------------------------------
# Turning ClickUp data into rows
# --------------------------------------------------

def _ms_date(value):
    if value in (None, ""):
        return None
    return datetime.fromtimestamp(int(value) / 1000).date().isoformat()


def entry_row(entry):
    duration = int(entry.get("duration") or 0)
    if duration <= 0:  # a timer still running
        return None

    location = entry.get("task_location") or {}
    task = entry.get("task") if isinstance(entry.get("task"), dict) else {}

    return {
        "id": str(entry["id"]),
        "person_id": str((entry.get("user") or {}).get("id") or "") or None,
        "date": _ms_date(entry.get("start") or 0),
        "hours": round(duration / clickup.MS_PER_HOUR, 4),
        "billable": 1 if entry.get("billable") else 0,
        "task_id": str(task.get("id") or "") or None,
        "task_name": task.get("name"),
        "list_id": str(location.get("list_id") or "") or None,
        "list_name": location.get("list_name"),
        "folder_id": str(location.get("folder_id") or "") or None,
        "folder_name": location.get("folder_name"),
        "space_id": str(location.get("space_id") or "") or None,
        "space_name": location.get("space_name"),
    }


def task_row(task, space_names):
    folder = task.get("folder") or {}
    space_id = str((task.get("space") or {}).get("id") or "") or None
    status = task.get("status") or {}
    parent = task.get("parent")
    estimate = task.get("time_estimate")

    return {
        "id": str(task["id"]),
        "name": task.get("name") or "Untitled task",
        "parent_id": str(parent) if parent else None,
        "status": status.get("status"),
        "closed": 1 if status.get("type") == "closed" or task.get("date_done") or task.get("date_closed") else 0,
        "due_date": _ms_date(task.get("due_date")),
        "estimate_hours": round(int(estimate) / clickup.MS_PER_HOUR, 2) if estimate else None,
        "assignees": json.dumps([str(a.get("id")) for a in task.get("assignees") or [] if a.get("id")]),
        "url": task.get("url"),
        "list_id": str((task.get("list") or {}).get("id") or "") or None,
        "list_name": (task.get("list") or {}).get("name"),
        "folder_id": None if folder.get("hidden") else (str(folder.get("id") or "") or None),
        "folder_name": None if folder.get("hidden") else folder.get("name"),
        "space_id": space_id,
        "space_name": space_names.get(space_id),
    }


def fetch_tasks():
    """Every task (open and closed) in the workspace's active spaces."""
    spaces = clickup.get_spaces().get("spaces", [])
    space_names = {str(space["id"]): space.get("name") for space in spaces}

    with ThreadPoolExecutor(clickup.MAX_PARALLEL_REQUESTS) as pool:
        lists = [lst for batch in pool.map(lambda s: clickup.get_all_lists_in_space(s["id"]), spaces) for lst in batch]
    with ThreadPoolExecutor(clickup.MAX_PARALLEL_REQUESTS) as pool:
        tasks = [task for batch in pool.map(lambda lst: clickup.get_all_tasks(lst["id"]), lists) for task in batch]

    return [task_row(task, space_names) for task in tasks]


# --------------------------------------------------
# Storing a sync
# --------------------------------------------------

def _insert(connection, table, rows):
    if not rows:
        return
    columns = list(rows[0])
    connection.executemany(
        f"INSERT OR REPLACE INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})",
        [tuple(row[column] for column in columns) for row in rows],
    )


def store_sync(members, raw_entries, task_rows=None):
    """Write one sync's results. task_rows None keeps the stored tasks.
    Split out so tests can feed it fake data."""
    rows = [row for row in (entry_row(entry) for entry in raw_entries) if row]

    with db.transaction() as connection:
        known = {row["id"] for row in connection.execute("SELECT id FROM people")}
        seen = set()

        for member in members:
            person_id = member["clickup_user_id"]
            seen.add(person_id)
            name = member.get("clickup_username") or member.get("clickup_email") or person_id
            if person_id in known:
                connection.execute(
                    "UPDATE people SET name = ?, email = ?, in_clickup = 1 WHERE id = ?",
                    (name, member.get("clickup_email"), person_id),
                )
            else:
                connection.execute(
                    "INSERT INTO people (id, name, email) VALUES (?, ?, ?)",
                    (person_id, name, member.get("clickup_email")),
                )

        # Someone with hours who has left the workspace still needs a name;
        # they don't count toward capacity
        for row in rows:
            person_id = row["person_id"]
            if person_id and person_id not in seen:
                connection.execute(
                    "INSERT OR IGNORE INTO people (id, name, in_clickup, counts_toward_capacity) VALUES (?, ?, 0, 0)",
                    (person_id, f"Former member {person_id}"),
                )
        connection.execute(
            f"UPDATE people SET in_clickup = 0 WHERE id NOT IN ({','.join('?' * len(seen)) or 'NULL'})",
            tuple(seen),
        )

        connection.execute("DELETE FROM entries")
        _insert(connection, "entries", rows)

        if task_rows is not None:
            connection.execute("DELETE FROM tasks")
            _insert(connection, "tasks", task_rows)

    return {"entries": len(rows), "people": len(seen), "tasks": None if task_rows is None else len(task_rows)}


def run_sync():
    """Pull everything from ClickUp into the admin store."""
    if not _sync_lock.acquire(blocking=False):
        return {"skipped": "A sync is already running."}

    try:
        db.set_setting("last_sync_attempt_at", datetime.now().isoformat(timespec="seconds"))
        members = clickup.normalize_workspace_members(clickup.get_workspace_members())
        raw_entries = clickup.get_time_entries().get("data", [])

        # Hours matter most: keep them even if the task pull fails
        task_error = None
        try:
            task_rows = fetch_tasks()
        except Exception as error:
            logger.exception("Could not sync ClickUp tasks")
            task_rows, task_error = None, error

        counts = store_sync(members, raw_entries, task_rows)
        db.set_setting("last_sync_at", datetime.now().isoformat(timespec="seconds"))

        message = f"Synced {counts['entries']} time entries for {counts['people']} people"
        message += f" and {counts['tasks']} tasks." if task_error is None else f"; tasks failed ({task_error})."
        log(message)

        # Keep the archived clients summary current too
        clickup.archive_dashboard_cache.refresh_in_background()
        return counts
    except Exception as error:
        log(f"Sync failed: {error}")
        raise
    finally:
        _sync_lock.release()


def interval_minutes():
    return db.get_setting("sync_interval_minutes", DEFAULT_SYNC_INTERVAL_MINUTES) or 0


def is_running():
    return _sync_lock.locked()


def _background_sync():
    # Keep going while syncs were asked for during the last one
    while True:
        _rerun_requested.clear()
        try:
            result = run_sync()
        except Exception:
            logger.exception("Background ClickUp sync failed")
            return
        if "skipped" in result or not _rerun_requested.is_set():
            return


def sync_in_background():
    """Start a sync without waiting. If one is running, run once more after it."""
    if is_running():
        _rerun_requested.set()
        return False
    threading.Thread(target=_background_sync, daemon=True).start()
    return True


def sync_if_stale():
    """Sync in the background when the data is older than the sync interval."""
    minutes = interval_minutes()
    if minutes <= 0 or is_running() or not auto_sync_enabled():
        return False
    # Wait a full interval after any attempt, so a failing sync isn't retried every minute
    last = max(filter(None, [db.get_setting("last_sync_at"), db.get_setting("last_sync_attempt_at")]), default=None)
    if last and datetime.now() - datetime.fromisoformat(last) < timedelta(minutes=minutes):
        return False
    return sync_in_background()


def handle_webhook(payload):
    """A ClickUp webhook event: sync if it could change the admin data."""
    if payload.get("event") not in SYNC_EVENTS or not auto_sync_enabled():
        return False
    sync_in_background()
    return True


def _schedule_loop(stop):
    # First sync right after startup, then every interval
    while not stop.is_set():
        minutes = interval_minutes()
        if minutes > 0:
            try:
                run_sync()
            except Exception:
                logger.exception("Scheduled ClickUp sync failed")
        stop.wait(max(minutes, 1) * 60)


def start_schedule():
    """Background sync while the backend runs. ADMIN_AUTO_SYNC=0 turns it off."""
    if not auto_sync_enabled():
        return None
    stop = threading.Event()
    threading.Thread(target=_schedule_loop, args=(stop,), daemon=True).start()
    return stop
