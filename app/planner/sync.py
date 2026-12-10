"""
ClickUp sync (spec Step 1): pulls every workspace member, time entry and
task (in the active spaces), keeps the raw entries, and creates people and
client records for anything new. Never touches anything the admin typed
(roles, projects, settings). Every admin tab reads this one copy.

Runs by itself, so nobody has to press a button:
  - when the backend starts, then every `sync_interval_minutes` (default 15);
  - when an admin opens the admin pages and the last sync is older than that;
  - when ClickUp's webhook reports tracked time or task changes.
After each sync, every applied forecast is re-run (spec 5.6) and the
archived clients summary is rebuilt, with a log line of what changed.

On a serverless host (Vercel) background threads stop between requests,
so there's no schedule there: a stale page-open syncs inside the request.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import logging
import os
import threading
import time

from app import clickup
from app.planner import db

logger = logging.getLogger(__name__)

HIDDEN_FOLDER_NAME = "hidden"
DEFAULT_SYNC_INTERVAL_MINUTES = 15

# Functions run after every sync (registered by the forecast module,
# which imports this one)
after_sync_hooks = []

_sync_lock = threading.Lock()
_rerun_requested = threading.Event()

# ClickUp webhook events that can change hours, projects or people
SYNC_EVENTS = {
    "taskTimeTrackedUpdated",
    "taskCreated",
    "taskUpdated",
    "taskDeleted",
    "taskMoved",
    "taskAssigneeUpdated",
    "taskStatusUpdated",
    "taskDueDateUpdated",
    "listCreated",
    "listUpdated",
    "listDeleted",
    "folderCreated",
    "folderUpdated",
    "folderDeleted",
}


def auto_sync_enabled():
    flag = os.getenv("ADMIN_AUTO_SYNC", os.getenv("PLANNER_AUTO_SYNC", "1"))
    return flag != "0" and bool(clickup.token)


def log(message):
    db.execute(
        "INSERT INTO sync_log (at, message) VALUES (?, ?)",
        (datetime.now().isoformat(timespec="seconds"), message),
    )
    # Keep the log short
    db.execute("DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 50)")


# --------------------------------------------------
# Where hours belong in ClickUp terms: a client, a project, a department
# --------------------------------------------------

# Two ways the workspace has been organised. Each Space follows one:
#   old: the Space is the client, its Folders are departments, and each
#        List sorts that department's work.
#   new: each Folder is a client and each List a project; lists with no
#        folder (or in the "hidden" folder) belong to the Space.
LAYOUTS = ("old", "new")
DEFAULT_LAYOUT = "new"
_layout_cache = {"at": 0.0, "version": None, "value": None}
LAYOUT_CACHE_SECONDS = 30


def layout_settings():
    """{"default": "old"|"new", "spaces": {space_id: "old"|"new"}}"""
    now = time.monotonic()
    cached = _layout_cache["value"]
    if cached is not None and _layout_cache["version"] == db._version and now - _layout_cache["at"] < LAYOUT_CACHE_SECONDS:
        return cached
    value = {
        "default": db.get_setting("default_layout", DEFAULT_LAYOUT),
        "spaces": db.get_setting("space_layouts", {}) or {},
    }
    _layout_cache.update(at=now, version=db._version, value=value)
    return value


def save_layout_settings(default=None, spaces=None):
    if default is not None:
        if default not in LAYOUTS:
            raise ValueError("Layout must be 'old' or 'new'.")
        db.set_setting("default_layout", default)
    if spaces is not None:
        if any(value not in LAYOUTS for value in spaces.values()):
            raise ValueError("Layout must be 'old' or 'new'.")
        db.set_setting("space_layouts", {str(k): v for k, v in spaces.items()})
    _layout_cache["value"] = None
    # Clients for the new reading of the workspace
    with db.transaction() as connection:
        rows = [
            (None,) * 7 + (r["folder_id"], r["folder_name"], r["space_id"], r["space_name"])
            for r in connection.execute(
                "SELECT DISTINCT folder_id, folder_name, space_id, space_name FROM entries"
            ).fetchall()
        ]
        _ensure_clients(connection, rows)
    return layout_settings()


def layout_of(row):
    settings = layout_settings()
    return settings["spaces"].get(str(row.get("space_id") or ""), settings["default"])


def _real_folder(row):
    name = (row.get("folder_name") or "").strip()
    return bool(row.get("folder_id")) and name.lower() != HIDDEN_FOLDER_NAME


def client_of(row):
    """Old layout: the Space. New: the Folder, or the Space for folderless lists."""
    if layout_of(row) == "new" and _real_folder(row):
        return f"folder:{row['folder_id']}", row["folder_name"].strip()
    if row.get("space_id"):
        return f"space:{row['space_id']}", row.get("space_name") or "Unknown space"
    return "none", "No client"


def department_of(row):
    """Old layout only: the Folder is a department."""
    if layout_of(row) == "old" and _real_folder(row):
        return row["folder_name"].strip()
    return None


def project_of(row):
    """A project is the ClickUp List; in the old layout it's shown with its
    department, since each department sorts its work its own way."""
    if not row.get("list_id"):
        return "none", "No project"
    name = row.get("list_name") or "Unnamed list"
    department = department_of(row)
    return row["list_id"], f"{department} › {name}" if department else name


def _ms_date(value):
    if value in (None, ""):
        return None
    try:
        return datetime.fromtimestamp(int(value) / 1000).date().isoformat()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def task_row(task, space_names):
    folder = task.get("folder") or {}
    space_id = str((task.get("space") or {}).get("id") or "") or None
    status = task.get("status") if isinstance(task.get("status"), dict) else {"status": task.get("status")}
    parent = task.get("parent")
    if isinstance(parent, dict):
        parent = parent.get("id")
    try:
        estimate = int(task.get("time_estimate") or 0)
    except (TypeError, ValueError):
        estimate = 0

    return {
        "id": str(task["id"]),
        "name": task.get("name") or "Untitled task",
        "parent_id": str(parent) if parent else None,
        "status": status.get("status"),
        "closed": 1 if status.get("type") == "closed" or task.get("date_done") or task.get("date_closed") else 0,
        "due_date": _ms_date(task.get("due_date")),
        "estimate_hours": round(estimate / clickup.MS_PER_HOUR, 2) if estimate > 0 else None,
        "assignees": json.dumps([str(a.get("id")) for a in task.get("assignees") or [] if isinstance(a, dict) and a.get("id")]),
        "url": task.get("url"),
        "list_id": str((task.get("list") or {}).get("id") or "") or None,
        "list_name": (task.get("list") or {}).get("name"),
        "folder_id": None if folder.get("hidden") else (str(folder.get("id") or "") or None),
        "folder_name": None if folder.get("hidden") else folder.get("name"),
        "space_id": space_id,
        "space_name": space_names.get(space_id),
    }


def fetch_tasks():
    """
    Every task (open and closed, subtasks included) in the workspace's
    active spaces, with or without assignees, due dates or hours. One List
    or task ClickUp can't give us doesn't stop the rest: they're counted in
    `fetch_tasks.problems` and logged.
    """
    spaces = clickup.get_spaces().get("spaces", [])
    space_names = {str(space["id"]): space.get("name") for space in spaces}
    problems = []

    def lists_in(space):
        try:
            return clickup.get_all_lists_in_space(space["id"])
        except Exception as error:
            problems.append(f"space {space.get('name') or space['id']}: {error}")
            return []

    def tasks_in(lst):
        try:
            return clickup.get_all_tasks(lst["id"])
        except Exception as error:
            problems.append(f"list {lst.get('name') or lst['id']}: {error}")
            return []

    with ThreadPoolExecutor(clickup.MAX_PARALLEL_REQUESTS) as pool:
        lists = [lst for batch in pool.map(lists_in, spaces) for lst in batch]
    with ThreadPoolExecutor(clickup.MAX_PARALLEL_REQUESTS) as pool:
        tasks = [task for batch in pool.map(tasks_in, lists) for task in batch]

    rows = {}
    for task in tasks:
        try:
            row = task_row(task, space_names)
        except Exception as error:
            problems.append(f"task {task.get('id')}: {error}")
            continue
        rows[row["id"]] = row
    fetch_tasks.problems = problems
    if problems:
        logger.warning("Task sync skipped %d item(s): %s", len(problems), "; ".join(problems[:5]))
    return list(rows.values())


fetch_tasks.problems = []


def is_new_layout(entry):
    """In a new-layout Space, a List in a Folder belongs to that Folder's
    client. Everything else (old-layout Spaces, folderless lists) is legacy:
    its client is the Space."""
    return layout_of(entry) == "new" and _real_folder(entry)


def _entry_row(entry):
    duration = int(entry.get("duration") or 0)
    if duration <= 0:  # a timer still running
        return None

    location = entry.get("task_location") or {}
    task = entry.get("task") or {}
    started = datetime.fromtimestamp(int(entry.get("start") or 0) / 1000)

    return (
        str(entry["id"]),
        str((entry.get("user") or {}).get("id") or "") or None,
        started.date().isoformat(),
        round(duration / clickup.MS_PER_HOUR, 4),
        1 if entry.get("billable") else 0,
        str(location.get("list_id") or "") or None,
        location.get("list_name"),
        str(location.get("folder_id") or "") or None,
        location.get("folder_name"),
        str(location.get("space_id") or "") or None,
        location.get("space_name"),
        str(task.get("id") or "") or None if isinstance(task, dict) else None,
        task.get("name") if isinstance(task, dict) else None,
    )


def store_sync(members, raw_entries, task_rows=None, complete_tasks=True):
    """Write one sync's results; task_rows None keeps the stored tasks.
    With complete_tasks False (some Lists couldn't be read) the tasks are
    updated and added, but none are removed.
    Split out so tests can feed it fake data."""
    rows = [row for row in (_entry_row(entry) for entry in raw_entries) if row]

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

        # Someone with hours who has left the workspace still needs a record
        for row in rows:
            person_id = row[1]
            if person_id and person_id not in seen and person_id not in known:
                # They don't count toward capacity
                connection.execute(
                    "INSERT INTO people (id, name, in_clickup, counts_toward_capacity) VALUES (?, ?, 0, 0) ON CONFLICT DO NOTHING",
                    (person_id, f"Former member {person_id}"),
                )
                seen.add(person_id)
        connection.execute(
            f"UPDATE people SET in_clickup = 0 WHERE id NOT IN ({','.join('?' * len(seen)) or 'NULL'})",
            tuple(seen),
        )

        connection.execute("DELETE FROM entries")
        connection.executemany(
            "INSERT INTO entries (id, person_id, date, hours, billable, list_id, list_name, "
            "folder_id, folder_name, space_id, space_name, task_id, task_name) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            rows,
        )

        _ensure_clients(connection, rows)

        if task_rows is not None:
            if complete_tasks:
                connection.execute("DELETE FROM tasks")
            if task_rows:
                columns = list(task_rows[0])
                updates = ", ".join(f"{column} = excluded.{column}" for column in columns if column != "id")
                connection.executemany(
                    f"INSERT INTO tasks ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))}) "
                    f"ON CONFLICT (id) DO UPDATE SET {updates}",
                    [tuple(row[column] for column in columns) for row in task_rows],
                )

    return {"entries": len(rows), "people": len(seen), "tasks": None if task_rows is None else len(task_rows)}


def _ensure_clients(connection, rows):
    """A client record per new-layout Folder and per legacy Space."""
    for row in rows:
        entry = {"folder_id": row[7], "folder_name": row[8], "space_id": row[9]}
        if is_new_layout(entry):
            connection.execute(
                "INSERT INTO clients (id, name, folder_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
                (f"folder:{row[7]}", row[8] or row[7], row[7]),
            )
        elif row[9]:
            linked = connection.execute(
                "SELECT 1 FROM clients WHERE legacy_space_id = ?", (row[9],)
            ).fetchone()
            if not linked:
                connection.execute(
                    "INSERT INTO clients (id, name, legacy_space_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
                    (f"space:{row[9]}", row[10] or row[9], row[9]),
                )


def run_sync():
    """Pull everything from ClickUp, then re-forecast and re-allocate."""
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

        skipped = list(fetch_tasks.problems) if task_rows is not None else []
        counts = store_sync(members, raw_entries, task_rows, complete_tasks=not skipped)
        db.set_setting("last_sync_at", datetime.now().isoformat(timespec="seconds"))

        message = f"Synced {counts['entries']} time entries for {counts['people']} people"
        message += f" and {counts['tasks']} tasks." if task_error is None else f"; tasks failed ({task_error})."
        if skipped:
            message += f" {len(skipped)} ClickUp List(s) or task(s) couldn't be read, so their last synced copy was kept ({skipped[0]})."
        messages = [message]
        for hook in after_sync_hooks:
            try:
                message = hook()
                if message:
                    messages.append(message)
            except Exception as error:
                logger.exception("After-sync step failed")
                messages.append(f"{hook.__name__} failed: {error}")

        log(" ".join(messages))
        # Keep the archived clients summary current too
        if not clickup.SERVERLESS:
            clickup.archive_dashboard_cache.refresh_in_background()
        return {**counts, "log": messages}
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
    """Start a sync without waiting. If one is running, run once more after it.
    On a serverless host it runs in the request, since threads are stopped."""
    if clickup.SERVERLESS:
        try:
            run_sync()
        except Exception:
            logger.exception("ClickUp sync failed")
        return True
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
    """A ClickUp webhook event: sync if it could change the planner's data."""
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
    """Background sync while the backend runs. ADMIN_AUTO_SYNC=0 turns it off.
    Not on a serverless host, which stops threads between requests."""
    if not auto_sync_enabled() or clickup.SERVERLESS:
        return None

    stop = threading.Event()
    threading.Thread(target=_schedule_loop, args=(stop,), daemon=True).start()
    return stop
