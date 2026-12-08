"""
End-to-end tests for the admin planner, with fake ClickUp data.

Run from the repository root:  python -m pytest
"""

from datetime import date, datetime, timedelta
import importlib
import os

import pytest

os.environ.setdefault("CLICKUP_API_TOKEN", "test-token")
os.environ.setdefault("CLICKUP_WORKSPACE_ID", "1")
os.environ["PLANNER_AUTO_SYNC"] = "0"

HOUR = 3_600_000


def ms(day, hour=9):
    return int(datetime(day.year, day.month, day.day, hour).timestamp() * 1000)


def monday(offset_weeks=0):
    today = date.today()
    return today - timedelta(days=today.weekday()) + timedelta(weeks=offset_weeks)


def entry(entry_id, user, day, hours, list_id, folder=("F1", "Acme"), space=("S1", "Acme space"), billable=True, list_name=None):
    return {
        "id": entry_id,
        "user": {"id": user},
        "start": ms(day),
        "duration": int(hours * HOUR),
        "billable": billable,
        "task": {"id": f"t-{list_id}", "name": "Task"},
        "task_location": {
            "list_id": list_id, "list_name": list_name or f"List {list_id}",
            "folder_id": folder[0], "folder_name": folder[1],
            "space_id": space[0], "space_name": space[1],
        },
    }


MEMBERS = [
    {"clickup_user_id": "1", "clickup_username": "Ana", "clickup_email": "ana@x.com"},
    {"clickup_user_id": "2", "clickup_username": "Ben", "clickup_email": "ben@x.com"},
    {"clickup_user_id": "3", "clickup_username": "Cy", "clickup_email": "cy@x.com"},
    {"clickup_user_id": "4", "clickup_username": "Dee", "clickup_email": "dee@x.com"},
]


def fake_entries():
    entries = []
    # A finished history project (L-OLD): 4 weeks, front-loaded civil, late design
    start = monday(-30)
    for i, (civil, design) in enumerate([(30, 0), (20, 5), (10, 10), (0, 15)]):
        day = start + timedelta(weeks=i)
        if civil:
            entries.append(entry(f"o{i}a", "1", day, civil, "L-OLD"))
        if design:
            entries.append(entry(f"o{i}b", "2", day, design, "L-OLD", billable=False))
    # A second history project of the same type (L-OLD2), 2 weeks
    start = monday(-20)
    entries += [
        entry("p1", "1", start, 20, "L-OLD2"),
        entry("p2", "2", start + timedelta(weeks=1), 20, "L-OLD2"),
    ]
    # The live project (L-NEW): hours in the last two weeks
    entries += [
        entry("n1", "1", monday(-2), 30, "L-NEW"),
        entry("n2", "1", monday(-1), 32, "L-NEW"),
        entry("n3", "2", monday(-1), 10, "L-NEW", billable=False),
    ]
    # A ClickUp list nobody has set up as a project
    entries.append(entry("x1", "3", monday(-1), 4, "L-ORPHAN"))
    # Legacy data: a folderless list in a Space (a team list, not a campaign)
    entries.append(entry("g1", "4", monday(-40), 12, "L-TEAM", folder=("H1", "hidden"), space=("S9", "Old Acme"), list_name="Civil team"))
    # A running timer is ignored
    running = entry("r1", "1", monday(0), 1, "L-NEW")
    running["duration"] = -5
    entries.append(running)
    return entries


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("PLANNER_DB_PATH", str(tmp_path / "planner.db"))
    from app.planner import db
    importlib.reload(db)
    db._initialized.clear()
    # Reload every module that imported db's constants
    from app.planner import sync, actuals, baseline, budget, forecast, reports, staffing, routes
    for module in (sync, actuals, baseline, budget, forecast, reports, staffing, routes):
        importlib.reload(module)
    from app.planner import sync as fresh_sync
    import app.main
    importlib.reload(app.main)

    fresh_sync.store_sync(MEMBERS, fake_entries())

    from fastapi.testclient import TestClient
    with TestClient(app.main.app) as test_client:
        yield test_client


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def setup_basics(c):
    civil = ok(c.post("/planner/roles", json={"name": "Civil Engineer", "code": "21", "group1": "Engineering"}))
    design = ok(c.post("/planner/roles", json={"name": "Designer", "code": "31", "group1": "Design"}))
    for person, role in (("1", civil), ("2", design), ("3", civil)):
        ok(c.post(f"/planner/people/{person}/roles", json={"role_id": role["id"]}))
    type_id = ok(c.post("/planner/types", json={"name": "Site works"}))["id"]
    return civil["id"], design["id"], type_id


def make_project(c, list_id, type_id, status, start, finish, history=False):
    return ok(c.post("/planner/projects", json={
        "clickup_list_id": list_id, "client_id": "folder:F1", "name": f"Project {list_id}",
        "type_id": type_id, "status": status, "use_as_history": history,
        "start_date": start, "finish_date": finish,
    }))


def test_sync_people_clients_and_checks(client):
    overview = ok(client.get("/planner/overview"))
    assert overview["counts"]["people"] == 4
    assert overview["counts"]["entries"] == 13  # running timer skipped
    clients = {c["id"] for c in ok(client.get("/planner/clients"))}
    assert clients == {"folder:F1", "space:S9"}
    kinds = {c["kind"] for c in overview["checks"]}
    assert {"no_role", "unrecorded_project"} <= kinds


def test_roles_people_and_effective_dates(client):
    civil, design, _ = setup_basics(client)
    # Ana became a designer two weeks ago: older hours stay civil
    ok(client.post("/planner/people/1/roles", json={"role_id": design, "effective_from": monday(-1).isoformat()}))
    rows = ok(client.get("/planner/actuals"))["rows"]
    ana_new = {r["week"]: r["role"] for r in rows if r["person_id"] == "1" and r["project"].startswith("Not set up · List L-NEW")}
    assert ana_new[monday(-2).isoformat()] == "Civil Engineer"
    assert ana_new[monday(-1).isoformat()] == "Designer"
    # Unique role names
    assert client.post("/planner/roles", json={"name": "civil engineer"}).status_code == 400


def test_project_requires_type_and_dates(client):
    response = client.post("/planner/projects", json={"clickup_list_id": "L-NEW", "client_id": "folder:F1", "name": "X"})
    assert response.status_code == 400


def test_baseline_from_history_budget_changes_and_forecast(client):
    civil, design, type_id = setup_basics(client)
    make_project(client, "L-OLD", type_id, "completed", monday(-30).isoformat(), monday(-27).isoformat(), history=True)
    make_project(client, "L-OLD2", type_id, "completed", monday(-20).isoformat(), monday(-19).isoformat(), history=True)
    make_project(client, "L-NEW", type_id, "existing", monday(-2).isoformat(), monday(5).isoformat())

    types = ok(client.get("/planner/types"))
    assert types[0]["history_count"] == 2

    preview = ok(client.post("/planner/projects/L-NEW/baseline/preview", json={"source": {"kind": "type", "total_hours": 400}}))
    new_total = sum(r["new"] for r in preview["roles"])
    assert abs(new_total - 400) < 0.5
    ok(client.post("/planner/projects/L-NEW/baseline/save", json={"plan": preview["plan"], "mode": "all"}))

    budget = ok(client.get("/planner/projects/L-NEW/budget"))
    original = {r["role_id"]: r["original"] for r in budget["rows"]}
    assert abs(sum(original.values()) - 400) < 0.5

    # An approved +50 h civil change raises the current budget; pending ones don't
    ok(client.post("/planner/projects/L-NEW/changes", json={
        "description": "Extra survey", "status": "Approved", "lines": [{"role_id": civil, "hours": 50}]}))
    ok(client.post("/planner/projects/L-NEW/changes", json={
        "description": "Maybe", "status": "Pending", "include_in_forecast": True, "lines": [{"role_id": design, "hours": 20}]}))
    budget = ok(client.get("/planner/projects/L-NEW/budget"))
    civil_row = next(r for r in budget["rows"] if r["role_id"] == civil)
    assert civil_row["current"] == round(original[civil] + 50, 2)
    assert [c["number"] for c in budget["changes"]] == ["CO-001", "CO-002"]

    fc = ok(client.get("/planner/projects/L-NEW/forecast"))
    civil_fc = next(r for r in fc["rows"] if r["role_id"] == civil)
    assert civil_fc["actual"] == 62
    assert civil_fc["still_needed"] == pytest.approx(max(0, civil_row["current"] - 62), abs=0.05)
    assert fc["status_week"] == monday(0).isoformat()
    # The pending change included in the forecast adds to FAC only
    assert fc["totals"]["at_completion"] == pytest.approx(
        sum(r["at_completion"] for r in fc["rows"]) + 20, abs=0.05)

    # Method 2: typed hours; a role left blank falls back to method 1
    fc2 = ok(client.post("/planner/projects/L-NEW/forecast/preview", json={"settings": {"method": 2, "typed": {str(civil): 100}}}))
    assert next(r for r in fc2["rows"] if r["role_id"] == civil)["still_needed"] == pytest.approx(100, abs=0.05)

    applied = ok(client.post("/planner/projects/L-NEW/forecast/apply", json={"settings": {"method": 1}}))
    assert applied["applied"]
    projects = {p["id"]: p for p in ok(client.get("/planner/projects"))}
    assert projects["L-NEW"]["forecast_applied"]
    assert projects["L-NEW"]["peak_fte"] > 0

    report = ok(client.get("/planner/projects/L-NEW/report"))
    assert {r["role_id"] for r in report["rows"]} >= {civil, design}
    chart = ok(client.get("/planner/projects/L-NEW/chart"))
    assert len(chart["weeks"]) == len(chart["baseline"]) == len(chart["forecast"])


def test_staffing_plan(client):
    civil, design, type_id = setup_basics(client)
    ok(client.put("/planner/people/3", json={"core": True, "hours_per_week": 40}))
    make_project(client, "L-NEW", type_id, "existing", monday(-2).isoformat(), monday(5).isoformat())
    ok(client.post("/planner/projects/L-NEW/baseline/preview", json={"source": {
        "kind": "roles", "rows": [{"role_id": civil, "start": monday(0).isoformat(), "end": monday(5).isoformat(), "hours": 300, "shape": "flat"}]}}))
    preview = ok(client.post("/planner/projects/L-NEW/baseline/preview", json={"source": {
        "kind": "roles", "rows": [{"role_id": civil, "start": monday(-2).isoformat(), "end": monday(5).isoformat(), "hours": 400, "shape": "flat"}]}}))
    ok(client.post("/planner/projects/L-NEW/baseline/save", json={"plan": preview["plan"]}))

    plan = ok(client.post("/planner/staffing/run", json={}))["working"]
    assert plan["cells"], "nobody was assigned"
    # Ana (existing team, civil) is used before Cy
    first_week = plan["weeks"][0]
    week_people = {c["person_id"] for c in plan["cells"] if c["week"] == first_week}
    assert "1" in week_people
    for c in plan["cells"]:
        assert c["hours"] <= 40
    # Deterministic: running again gives the same plan
    again = ok(client.post("/planner/staffing/run", json={}))["working"]
    assert again["cells"] == plan["cells"]

    ok(client.post("/planner/staffing/save"))
    # A hand-typed cell stays fixed through a minimum-change re-run
    ok(client.put("/planner/staffing/cell", json={"person_id": "3", "project_id": "L-NEW", "role_id": civil, "week": first_week, "hours": 8}))
    rerun = ok(client.post("/planner/staffing/run", json={"minimum_changes": True}))["working"]
    typed = [c for c in rerun["cells"] if c["manual"]]
    assert typed and typed[0]["hours"] == 8
    assert "changes" in rerun

    # Method 3 reads hours to go back from the saved plan
    fc = ok(client.post("/planner/projects/L-NEW/forecast/preview", json={"settings": {"method": 3}}))
    assert fc["totals"]["still_needed"] > 0


def test_history_from_dates_and_legacy_role_suggestion(client):
    civil, _, type_id = setup_basics(client)
    ok(client.put("/planner/legacy-teams/L-TEAM", json={"list_name": "Civil team", "role_id": civil}))
    suggestions = ok(client.get("/planner/overview"))["role_suggestions"]
    dee = next(s for s in suggestions if s["person_id"] == "4")
    assert dee["role_id"] == civil and dee["list_name"] == "Civil team"

    day = monday(-40).isoformat()
    project = ok(client.post("/planner/projects/history-from-dates", json={
        "client_id": "space:S9", "start": day, "end": monday(-39).isoformat(), "type_id": type_id, "name": "Old campaign"}))
    rows = ok(client.get("/planner/actuals"))["rows"]
    assert sum(r["total_hours"] for r in rows if r["project_id"] == project["id"]) == 12


def test_adjustment_lines(client):
    civil, _, type_id = setup_basics(client)
    make_project(client, "L-NEW", type_id, "existing", monday(-2).isoformat(), monday(5).isoformat())
    ok(client.post("/planner/adjustments", json={
        "project_id": "L-NEW", "person_id": "1", "week": monday(-1).isoformat(), "hours": -2, "reason": "Logged twice"}))
    rows = [r for r in ok(client.get("/planner/actuals"))["rows"] if r["project_id"] == "L-NEW" and r["adjustment"]]
    assert rows and rows[0]["total_hours"] == -2


def test_level_keeps_total():
    from app.planner.forecast import level
    series = [10, 30, 50, 50, 30, 10]
    levelled = level(series, 20)
    assert round(sum(levelled), 2) == sum(series)
    assert all(h >= 0 for h in levelled)


def test_spread_follows_curve():
    from app.planner.baseline import shape_curve, spread
    hours = spread(100, shape_curve("front"), 10)
    assert round(sum(hours)) == 100
    assert hours[1] > hours[-2]  # front-loaded


def test_automatic_sync_triggers(client, monkeypatch):
    import threading
    from app.planner import db, sync

    calls = []
    release = threading.Event()

    def fake_run_sync():
        with sync._sync_lock:
            calls.append(1)
            release.wait(2)
            db.set_setting("last_sync_at", datetime.now().isoformat(timespec="seconds"))
        return {"entries": 0}

    monkeypatch.setenv("PLANNER_AUTO_SYNC", "1")
    monkeypatch.delenv("ADMIN_AUTO_SYNC", raising=False)
    monkeypatch.setattr(sync, "run_sync", fake_run_sync)

    # Never synced: opening the admin pages starts a sync by itself
    release.set()
    assert ok(client.get("/planner/overview"))["sync_interval_minutes"] == 15
    for _ in range(200):
        if calls and not sync.is_running():
            break
        threading.Event().wait(0.01)
    assert len(calls) == 1

    # Fresh data: no new sync
    ok(client.get("/planner/overview"))
    threading.Event().wait(0.1)
    assert len(calls) == 1

    # A ClickUp time-tracking webhook syncs; unrelated events don't
    assert sync.handle_webhook({"event": "taskTimeTrackedUpdated"}) is True
    assert sync.handle_webhook({"event": "taskCommentPosted"}) is False
    for _ in range(200):
        if len(calls) == 2 and not sync.is_running():
            break
        threading.Event().wait(0.01)
    assert len(calls) == 2

    # A request during a running sync queues exactly one more pass
    release.clear()
    sync.sync_in_background()
    for _ in range(200):
        if sync.is_running():
            break
        threading.Event().wait(0.01)
    assert sync.sync_in_background() is False
    assert sync.sync_in_background() is False
    release.set()
    for _ in range(300):
        if len(calls) == 4 and not sync.is_running():
            break
        threading.Event().wait(0.01)
    threading.Event().wait(0.1)
    assert len(calls) == 4
