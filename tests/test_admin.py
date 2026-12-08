"""
Tests for the admin pages' backend, with fake ClickUp data.

Run from the repository root:  python -m pytest
"""

from datetime import date, datetime, timedelta
import importlib
import os

import pytest

os.environ.setdefault("CLICKUP_API_TOKEN", "test-token")
os.environ.setdefault("CLICKUP_WORKSPACE_ID", "1")
os.environ["ADMIN_AUTO_SYNC"] = "0"

HOUR = 3_600_000


def ms(day, hour=9):
    return int(datetime(day.year, day.month, day.day, hour).timestamp() * 1000)


def monday(offset_weeks=0):
    today = date.today()
    return today - timedelta(days=today.weekday()) + timedelta(weeks=offset_weeks)


def entry(entry_id, user, day, hours, list_id, billable=True, task=("t1", "Design"),
          folder=("F1", "Acme"), space=("S1", "Clients")):
    return {
        "id": entry_id,
        "user": {"id": user},
        "start": ms(day),
        "duration": int(hours * HOUR),
        "billable": billable,
        "task": {"id": task[0], "name": task[1]},
        "task_location": {
            "list_id": list_id, "list_name": f"List {list_id}",
            "folder_id": folder[0], "folder_name": folder[1],
            "space_id": space[0], "space_name": space[1],
        },
    }


MEMBERS = [
    {"clickup_user_id": "1", "clickup_username": "Ana", "clickup_email": "ana@x.com"},
    {"clickup_user_id": "2", "clickup_username": "Ben", "clickup_email": "ben@x.com"},
]


def fake_entries():
    return [
        # L1: 20 h a week for the last 4 weeks, Ana billable, Ben non-billable
        *[entry(f"a{i}", "1", monday(-i), 15, "L1") for i in range(1, 5)],
        *[entry(f"b{i}", "2", monday(-i), 5, "L1", billable=False, task=("t2", "Admin")) for i in range(1, 5)],
        # This week
        entry("w1", "1", monday(0), 30, "L1"),
        entry("w2", "2", monday(0), 10, "L2", billable=False, task=("t3", "Setup"), folder=("H", "hidden"), space=("S2", "Internal")),
        # Old project, no recent hours: not in the forecast
        entry("o1", "2", monday(-20), 40, "L-OLD"),
        # Someone who left the workspace
        entry("x1", "9", monday(-1), 2, "L1"),
        # A running timer is ignored
        {**entry("r1", "1", monday(0), 1, "L1"), "duration": -1},
    ]


def fake_tasks():
    due = (monday(0) + timedelta(weeks=3)).isoformat()
    return [
        {"id": "t1", "name": "Design", "parent_id": None, "status": "in progress", "closed": 0, "due_date": due,
         "estimate_hours": 50, "assignees": '["1"]', "url": None, "list_id": "L1", "list_name": "List L1",
         "folder_id": "F1", "folder_name": "Acme", "space_id": "S1", "space_name": "Clients"},
        {"id": "t9", "name": "Not started", "parent_id": None, "status": "to do", "closed": 0, "due_date": None,
         "estimate_hours": None, "assignees": "[]", "url": None, "list_id": "L1", "list_name": "List L1",
         "folder_id": "F1", "folder_name": "Acme", "space_id": "S1", "space_name": "Clients"},
    ]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_DB_PATH", str(tmp_path / "admin.db"))
    from app.admin import db
    importlib.reload(db)
    from app.admin import sync, hours, capacity, forecast, routes
    for module in (sync, hours, capacity, forecast, routes):
        importlib.reload(module)
    from app import team_routes
    monkeypatch.setattr(team_routes, "AVAILABILITY_LOG_PATH", tmp_path / "availability.jsonl")

    sync.store_sync(MEMBERS, fake_entries(), fake_tasks())

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app)


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def test_sync_stores_people_entries_and_tasks(client):
    from app.admin import db
    assert db.query_one("SELECT COUNT(*) AS n FROM entries")["n"] == 12  # the running timer is dropped
    assert db.query_one("SELECT COUNT(*) AS n FROM tasks")["n"] == 2
    former = db.query_one("SELECT * FROM people WHERE id = '9'")
    assert former["in_clickup"] == 0 and former["counts_toward_capacity"] == 0


def test_hours_breakdown_by_range(client):
    data = ok(client.get("/admin/hours"))
    assert round(sum(r["hours"] for r in data["rows"]), 2) == 162
    assert {t["id"] for t in data["tasks"]} == {"t1", "t9"}
    assert data["people"]["1"]["name"] == "Ana"

    week = ok(client.get("/admin/hours", params={"start": monday(0).isoformat(), "end": (monday(0) + timedelta(days=6)).isoformat()}))
    assert sum(r["hours"] for r in week["rows"]) == 40
    assert sum(r["billable_hours"] for r in week["rows"]) == 30
    # Folderless lists belong to their Space; lists in folders to the Folder
    clients = {r["project_id"]: r["client"] for r in week["rows"]}
    assert clients == {"L1": "Acme", "L2": "Internal"}

    assert client.get("/admin/hours", params={"start": "nope"}).status_code == 400


def test_capacity_and_billable_target(client):
    data = ok(client.get("/admin/capacity"))
    totals = data["totals"]
    assert totals["capacity"] == 80          # two people at 40 h
    assert totals["billable_target"] == 64   # 80 %
    assert totals["hours"] == 40 and totals["billable_hours"] == 30
    assert len(data["trend"]) == 12 and data["trend"][-1]["hours"] == 40

    ok(client.put("/admin/people/2", json={"hours_per_week": 20, "counts_toward_capacity": True}))
    assert ok(client.get("/admin/capacity"))["totals"]["capacity"] == 60
    ok(client.put("/admin/people/2", json={"hours_per_week": 20, "counts_toward_capacity": False}))
    assert ok(client.get("/admin/capacity"))["totals"]["capacity"] == 40

    last_week = ok(client.get("/admin/capacity", params={"week": monday(-1).isoformat()}))
    assert last_week["totals"]["hours"] == 22


def test_forecast_before_and_after(client):
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert data["capacity"] == 80
    (project,) = data["projects"]  # L-OLD has no recent hours, L2 only this week
    assert project["id"] == "L1"
    assert project["weekly_hours"] == 20.5  # (4 * 20 + 2) / 4
    assert project["end_date"] == (monday(0) + timedelta(weeks=3)).isoformat()
    # Runs to the week of its last due date, then stops
    assert data["before"] == [20.5] * 4 + [0] * 4
    assert data["after"] == data["before"]

    start = (monday(0) + timedelta(weeks=2)).isoformat()
    ok(client.post("/admin/forecast/prospects", json={"name": "New client", "weekly_hours": 70, "start_date": start, "weeks": 3}))
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert data["after"] == [20.5, 20.5, 90.5, 90.5, 70, 0, 0, 0]
    assert data["summary"]["before"]["weeks_over_capacity"] == 0
    assert data["summary"]["after"]["weeks_over_capacity"] == 2
    assert data["summary"]["after"]["first_week_over"] == start

    # Leaving the new project out puts "after" back to "before"
    prospect = data["prospects"][0]
    ok(client.put(f"/admin/forecast/prospects/{prospect['id']}", json={**prospect, "included": False}))
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert data["after"] == data["before"]

    # Changing a project's hours and end date
    ok(client.put("/admin/forecast/projects/L1", json={"weekly_hours": 10, "end_date": None}))
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert data["before"][:4] == [10] * 4 and data["projects"][0]["weekly_hours_changed"]
    ok(client.put("/admin/forecast/projects/L1", json={}))
    assert ok(client.get("/admin/forecast", params={"weeks": 8}))["before"][0] == 20.5

    assert client.post("/admin/forecast/prospects", json={"name": "", "weekly_hours": 1, "start_date": start, "weeks": 1}).status_code == 400
    ok(client.delete(f"/admin/forecast/prospects/{prospect['id']}"))
    assert ok(client.get("/admin/forecast"))["prospects"] == []


def test_automatic_sync_triggers(client, monkeypatch):
    from app.admin import db, sync
    calls = []
    monkeypatch.setattr(sync, "sync_in_background", lambda: calls.append(1) or True)
    monkeypatch.setenv("ADMIN_AUTO_SYNC", "1")

    assert sync.handle_webhook({"event": "taskTimeTrackedUpdated"})
    assert not sync.handle_webhook({"event": "taskCommentPosted"})
    assert sync.sync_if_stale()  # never synced
    db.set_setting("last_sync_at", datetime.now().isoformat(timespec="seconds"))
    assert not sync.sync_if_stale()
    assert len(calls) == 2

    status = ok(client.get("/admin/status"))
    assert status["sync_interval_minutes"] == 15
    ok(client.put("/admin/settings", json={"sync_interval_minutes": 0}))
    assert not sync.sync_if_stale()


def test_task_row_from_clickup():
    from app.admin.sync import task_row
    row = task_row({
        "id": "abc", "name": "Logo", "parent": "p1", "status": {"status": "done", "type": "closed"},
        "due_date": str(ms(date(2026, 3, 2))), "time_estimate": 7_200_000,
        "assignees": [{"id": 5}], "list": {"id": "L", "name": "Brand"},
        "folder": {"id": "F", "name": "hidden", "hidden": True}, "space": {"id": "S"},
    }, {"S": "Acme"})
    assert row["closed"] == 1 and row["due_date"] == "2026-03-02" and row["estimate_hours"] == 2
    assert row["folder_id"] is None and row["space_name"] == "Acme" and row["assignees"] == '["5"]'


def test_archived_client_summary_has_projects_and_deadlines():
    from app.clickup import summarize_archived_client
    original, moved = ms(date(2025, 1, 10)), ms(date(2025, 1, 20))
    tasks = [{
        "id": "t1", "name": "Launch", "list": {"id": "L1", "name": "Website"}, "assignees": [{"id": 1, "username": "Ana"}],
        "status": {"type": "closed"}, "date_done": str(ms(date(2025, 1, 25))), "due_date": str(moved),
        "time_estimate": 3_600_000,
        "custom_fields": [{"name": "Original due date", "value": str(original)}],
    }]
    entries = [{"duration": 2 * HOUR, "billable": True, "user": {"id": 1, "username": "Ana"}, "start": original,
                "task_location": {"list_id": "L1", "list_name": "Website"}}]
    summary = summarize_archived_client({"id": "S", "name": "Acme"}, [{"name": "Website"}], tasks, entries, {}, {})
    assert summary["projects"][0]["name"] == "Website" and summary["projects"][0]["hours"] == 2
    assert summary["estimated_hours"] == 1 and summary["on_time_rate"] == 0
    (change,) = summary["deadline_changes"]
    assert change["original_due_date"] == "2025-01-10" and change["current_due_date"] == "2025-01-20"
    assert change["days_moved"] == 10 and change["finished_late"]
