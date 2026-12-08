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
os.environ["PLANNER_AUTO_SYNC"] = "0"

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
SHAPE = [10, 30, 30, 10]
INTERNAL = {"folder": ("H", "hidden"), "space": ("S2", "Internal")}


def fake_entries():
    return [
        # Two finished projects with the same shape: 80 h over 4 weeks
        *[entry(f"h1-{i}", "1", monday(-30 + i), h, "L-OLD1") for i, h in enumerate(SHAPE)],
        *[entry(f"h2-{i}", "2", monday(-20 + i), h, "L-OLD2") for i, h in enumerate(SHAPE)],
        # A current project two weeks in: 40 h so far
        entry("n1", "1", monday(-2), 10, "L1"),
        entry("n2", "1", monday(-1), 30, "L1"),
        # Ongoing internal work, 5 h a week for 12 weeks, plus 4 h this week
        *[entry(f"i{i}", "2", monday(-i), 5, "L2", billable=False, task=("t3", "Setup"), **INTERNAL) for i in range(1, 13)],
        entry("i0", "2", monday(0), 4, "L2", billable=False, task=("t3", "Setup"), **INTERNAL),
        # Someone who left the workspace
        entry("x1", "9", monday(-1), 2, "L2", billable=False, **INTERNAL),
        # A running timer is ignored
        {**entry("r1", "1", monday(0), 1, "L1"), "duration": -1},
    ]


def fake_tasks():
    return [
        {"id": "t1", "name": "Design", "parent_id": None, "status": "in progress", "closed": 0, "due_date": None,
         "estimate_hours": 50, "assignees": '["1"]', "url": None, "list_id": "L1", "list_name": "List L1",
         "folder_id": "F1", "folder_name": "Acme", "space_id": "S1", "space_name": "Clients"},
        {"id": "t9", "name": "Not started", "parent_id": None, "status": "to do", "closed": 0, "due_date": None,
         "estimate_hours": None, "assignees": "[]", "url": None, "list_id": "L1", "list_name": "List L1",
         "folder_id": "F1", "folder_name": "Acme", "space_id": "S1", "space_name": "Clients"},
    ]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("PLANNER_DB_PATH", str(tmp_path / "planner.db"))
    from app.planner import db
    importlib.reload(db)
    db._initialized.clear()
    from app.planner import sync, actuals, baseline, budget, forecast as pf, reports, staffing, routes as planner_routes
    for module in (sync, actuals, baseline, budget, pf, reports, staffing, planner_routes):
        importlib.reload(module)
    from app.admin import hours, capacity, forecast, routes
    for module in (hours, capacity, forecast, routes):
        importlib.reload(module)
    from app import team_routes
    monkeypatch.setattr(team_routes, "AVAILABILITY_LOG_PATH", tmp_path / "availability.jsonl")

    from app.planner import sync as fresh_sync
    fresh_sync.store_sync(MEMBERS, fake_entries(), fake_tasks())

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(routes.router)
    app.include_router(planner_routes.router)
    return TestClient(app)


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def near(actual, expected, tolerance=0.5):
    """Curves are interpolated, so weekly hours can be a fraction off."""
    return len(actual) == len(expected) and all(abs(a - b) <= tolerance for a, b in zip(actual, expected))


def week_range(offset):
    return {"start": monday(offset).isoformat(), "end": (monday(offset) + timedelta(days=6)).isoformat()}


def test_sync_stores_people_entries_and_tasks(client):
    from app.planner import db
    assert db.query_one("SELECT COUNT(*) AS n FROM entries")["n"] == 24  # the running timer is dropped
    assert db.query_one("SELECT COUNT(*) AS n FROM tasks")["n"] == 2
    former = db.query_one("SELECT * FROM people WHERE id = '9'")
    assert former["in_clickup"] == 0 and former["counts_toward_capacity"] == 0


def test_hours_breakdown_by_range(client):
    data = ok(client.get("/admin/hours"))
    assert round(sum(r["hours"] for r in data["rows"]), 2) == 266
    assert {t["id"] for t in data["tasks"]} == {"t1", "t9"}
    assert data["people"]["1"]["name"] == "Ana"

    week = ok(client.get("/admin/hours", params=week_range(-1)))
    assert sum(r["hours"] for r in week["rows"]) == 37
    assert sum(r["billable_hours"] for r in week["rows"]) == 30
    # Folderless lists belong to their Space; lists in folders to the Folder
    clients = {r["project_id"]: r["client"] for r in week["rows"]}
    assert clients == {"L1": "Acme", "L2": "Internal"}

    assert client.get("/admin/hours", params={"start": "nope"}).status_code == 400


def test_capacity_and_billable_target(client):
    data = ok(client.get("/admin/capacity", params={"week": monday(-1).isoformat()}))
    totals = data["totals"]
    assert totals["capacity"] == 80          # two people at 40 h
    assert totals["billable_target"] == 64   # 80 %
    assert totals["hours"] == 37 and totals["billable_hours"] == 30
    assert len(data["trend"]) == 12 and data["trend"][-1]["hours"] == 37
    assert ok(client.get("/admin/capacity"))["totals"]["hours"] == 4

    ok(client.put("/admin/people/2", json={"hours_per_week": 20, "counts_toward_capacity": True}))
    assert ok(client.get("/admin/capacity"))["totals"]["capacity"] == 60
    ok(client.put("/admin/people/2", json={"hours_per_week": 20, "counts_toward_capacity": False}))
    assert ok(client.get("/admin/capacity"))["totals"]["capacity"] == 40
    # Someone marked Inactive in the Resource Library doesn't count either
    ok(client.put("/planner/people/1", json={"status": "Inactive", "hours_per_week": 40}))
    assert ok(client.get("/admin/capacity"))["totals"]["capacity"] == 0


def test_forecast_learns_from_past_projects(client):
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    history = data["history"]
    assert history["count"] == 2 and history["avg_weeks"] == 4 and history["avg_hours"] == 80
    assert round(sum(history["shape"]), 3) == 1

    projects = {p["id"]: p for p in data["projects"]}
    assert set(projects) == {"L1", "L2"}  # the finished ones aren't current work
    # Halfway through a typical 4-week project, past projects had done half
    # their hours: 40 h so far means 40 h to go, in their shape (30 then 10)
    l1 = projects["L1"]
    assert l1["method"] == "pattern" and abs(l1["share_done"] - 0.5) < 0.02 and abs(l1["hours_to_go"] - 40) < 1
    assert near(l1["by_week"], [30, 10, 0, 0, 0, 0, 0, 0])
    # Running for 12 weeks, past the typical 4, with nothing due: it keeps
    # going at its last four weeks' average (5 h a week plus 2 h once)
    assert projects["L2"]["method"] == "ongoing" and projects["L2"]["by_week"] == [5.5] * 8
    assert near(data["before"], [35.5, 15.5, 5.5, 5.5, 5.5, 5.5, 5.5, 5.5])
    assert data["after"] == data["before"]

    # A new project gets the typical shape too
    start = monday(2).isoformat()
    prospect_id = ok(client.post("/admin/forecast/prospects", json={
        "name": "New client", "total_hours": 80, "start_date": start, "weeks": 4,
    }))["id"]
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert near(data["prospects"][0]["by_week"], [0, 0, 10, 30, 30, 10, 0, 0])
    assert near(data["after"], [35.5, 15.5, 15.5, 35.5, 35.5, 15.5, 5.5, 5.5])
    assert abs(data["summary"]["before"]["peak_ratio"] - 35.5 / 80) < 0.01

    # Leaving it out puts "after" back to "before"
    prospect = data["prospects"][0]
    ok(client.put(f"/admin/forecast/prospects/{prospect_id}", json={**prospect, "included": False}))
    assert ok(client.get("/admin/forecast", params={"weeks": 8}))["after"] == data["before"]

    # Typing over hours to go keeps the shape
    ok(client.put("/admin/forecast/projects/L1", json={"hours_to_go": 20}))
    l1 = next(p for p in ok(client.get("/admin/forecast", params={"weeks": 8}))["projects"] if p["id"] == "L1")
    assert near(l1["by_week"][:3], [15, 5, 0]) and l1["hours_to_go_changed"]
    # A later end date: a third of the way through, so more to go
    end = (monday(3) + timedelta(days=2)).isoformat()
    ok(client.put("/admin/forecast/projects/L1", json={"end_date": end}))
    l1 = next(p for p in ok(client.get("/admin/forecast", params={"weeks": 8}))["projects"] if p["id"] == "L1")
    assert l1["end_date"] == end and abs(l1["share_done"] - 0.25) < 0.05 and abs(l1["hours_to_go"] - 120) < 10
    ok(client.put("/admin/forecast/projects/L1", json={}))

    assert client.post("/admin/forecast/prospects", json={"name": "", "total_hours": 1, "start_date": start, "weeks": 1}).status_code == 400
    ok(client.delete(f"/admin/forecast/prospects/{prospect_id}"))
    assert ok(client.get("/admin/forecast"))["prospects"] == []


def test_long_running_work_with_due_dates_stays_ongoing(client):
    from app.planner import db
    due = (monday(2) + timedelta(days=2)).isoformat()
    db.execute(
        "INSERT INTO tasks (id, name, closed, due_date, assignees, list_id, list_name, space_id, space_name) "
        "VALUES ('t5', 'Monthly report', 0, ?, '[]', 'L2', 'List L2', 'S2', 'Internal')",
        (due,),
    )
    # Twelve weeks in, three times the typical length: a retainer, not a
    # project nearly done, so it keeps its recent rate until the due date
    l2 = next(p for p in ok(client.get("/admin/forecast", params={"weeks": 6}))["projects"] if p["id"] == "L2")
    assert l2["method"] == "ongoing" and l2["end_date"] == due
    assert l2["by_week"] == [5.5, 5.5, 5.5, 0, 0, 0]


def test_forecast_uses_planner_baselines(client):
    role = ok(client.post("/planner/roles", json={"name": "Designer", "code": "31"}))["id"]
    ok(client.post("/planner/people/1/roles", json={"role_id": role}))
    type_id = ok(client.post("/planner/types", json={"name": "Website"}))["id"]
    ok(client.post("/planner/projects", json={
        "clickup_list_id": "L1", "client_id": "folder:F1", "name": "Site", "type_id": type_id, "status": "existing",
        "start_date": monday(-2).isoformat(), "finish_date": (monday(1) + timedelta(days=4)).isoformat(),
    }))
    rows = [{"role_id": role, "start": monday(-2).isoformat(), "end": (monday(1) + timedelta(days=4)).isoformat(), "hours": 80, "shape": "flat"}]
    plan = ok(client.post("/planner/projects/L1/baseline/preview", json={"source": {"kind": "roles", "rows": rows}}))["plan"]
    ok(client.post("/planner/projects/L1/baseline/save", json={"plan": plan, "mode": "all"}))

    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    l1 = next(p for p in data["projects"] if p["id"] == "L1")
    assert l1["method"] == "baseline" and l1["planner_project_id"] == "L1"
    assert l1["by_week"][2:] == [0] * 6 and sum(l1["by_week"]) > 0

    # A prospective project with a baseline can be ticked into "after"
    ok(client.post("/planner/projects", json={
        "id": "P1", "client_id": "folder:F1", "name": "Pitch", "type_id": type_id, "status": "prospective",
        "start_date": monday(1).isoformat(), "finish_date": (monday(2) + timedelta(days=4)).isoformat(),
    }))
    rows = [{"role_id": role, "start": monday(1).isoformat(), "end": (monday(2) + timedelta(days=4)).isoformat(), "hours": 20, "shape": "flat"}]
    plan = ok(client.post("/planner/projects/P1/baseline/preview", json={"source": {"kind": "roles", "rows": rows}}))["plan"]
    ok(client.post("/planner/projects/P1/baseline/save", json={"plan": plan, "mode": "all"}))
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    pitch = next(p for p in data["prospects"] if p["id"] == "P1")
    assert pitch["kind"] == "planner" and not pitch["included"] and data["after"] == data["before"]
    ok(client.put("/admin/forecast/planner-prospects/P1", json={"included": True}))
    data = ok(client.get("/admin/forecast", params={"weeks": 8}))
    assert round(sum(data["after"]) - sum(data["before"]), 1) == 20


def test_health(client):
    health = ok(client.get("/admin/health"))
    assert health["data_dir_writable"] and health["clickup_token_set"]


def test_automatic_sync_triggers(client, monkeypatch):
    from app.planner import db, sync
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
    from app.planner.sync import task_row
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
