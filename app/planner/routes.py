"""API for the admin planner pages (spec Steps 1–6), under /planner."""

from contextlib import contextmanager
import json
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.planner import actuals, baseline, budget, db, forecast, reports, sync
from app.planner.weeks import today, week_of

router = APIRouter(prefix="/planner")

PROJECT_STATUSES = ("existing", "prospective", "completed")
PERSON_STATUSES = ("", "Active", "On leave", "Inactive")


@contextmanager
def user_errors():
    """Turn validation problems into 400s with a readable message."""
    try:
        yield
    except (ValueError, baseline.BaselineError, forecast.ForecastError, reports.ReportError) as error:
        raise HTTPException(status_code=400, detail=str(error))
    except db.IntegrityErrors as error:
        message = str(error)
        if "UNIQUE" in message.upper():
            message = "That name or number is already used."
        raise HTTPException(status_code=400, detail=message)


def _project_or_404(project_id):
    project = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if not project:
        raise HTTPException(status_code=404, detail="Unknown project.")
    return project


# --------------------------------------------------
# Home: sync, settings, needs attention
# --------------------------------------------------

@router.get("/overview")
def overview():
    # Opening the admin pages syncs by itself when the data is stale
    sync.sync_if_stale()
    return {
        "last_sync_at": db.get_setting("last_sync_at"),
        "sync_running": sync.is_running(),
        "sync_interval_minutes": sync.interval_minutes(),
        "sync_log": db.query("SELECT * FROM sync_log ORDER BY id DESC LIMIT 20"),
        "checks": actuals.data_checks(),
        "role_suggestions": actuals.role_suggestions(),
        "counts": {
            "entries": db.query_one("SELECT COUNT(*) AS n FROM entries")["n"],
            "people": db.query_one("SELECT COUNT(*) AS n FROM people")["n"],
            "projects": db.query_one("SELECT COUNT(*) AS n FROM projects")["n"],
            "roles": db.query_one("SELECT COUNT(*) AS n FROM roles")["n"],
        },
    }


@router.post("/sync")
def run_sync():
    try:
        return sync.run_sync()
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"ClickUp sync failed: {error}")


class SettingsBody(BaseModel):
    sync_interval_minutes: int


@router.put("/settings")
def update_settings(body: SettingsBody):
    db.set_setting("sync_interval_minutes", max(body.sync_interval_minutes, 0))
    return {"sync_interval_minutes": max(body.sync_interval_minutes, 0)}


# --------------------------------------------------
# Roles (1.1)
# --------------------------------------------------

class RoleBody(BaseModel):
    name: str
    code: str = ""
    group1: str = ""
    group2: str = ""
    group3: str = ""


def _role_values(body):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="A role needs a name.")
    return (name, body.code.strip(), body.group1.strip(), body.group2.strip(), body.group3.strip())


@router.get("/roles")
def list_roles():
    return db.query("SELECT * FROM roles ORDER BY CASE WHEN code = '' THEN 1 ELSE 0 END, code, name")


@router.post("/roles")
def create_role(body: RoleBody):
    with user_errors():
        role_id = db.execute(
            "INSERT INTO roles (name, code, group1, group2, group3) VALUES (?, ?, ?, ?, ?)", _role_values(body)
        )
    return db.query_one("SELECT * FROM roles WHERE id = ?", (role_id,))


@router.put("/roles/{role_id}")
def update_role(role_id: int, body: RoleBody):
    # Everything refers to roles by id, so a rename shows everywhere at once
    with user_errors():
        db.execute(
            "UPDATE roles SET name = ?, code = ?, group1 = ?, group2 = ?, group3 = ? WHERE id = ?",
            (*_role_values(body), role_id),
        )
    return db.query_one("SELECT * FROM roles WHERE id = ?", (role_id,))


@router.delete("/roles/{role_id}")
def delete_role(role_id: int):
    db.execute("DELETE FROM roles WHERE id = ?", (role_id,))
    return {"deleted": role_id}


# --------------------------------------------------
# People (1.2)
# --------------------------------------------------

@router.get("/people")
def list_people():
    look = actuals.lookups()
    hours = {}
    for row in actuals.actual_rows():
        hours[row["person_id"]] = hours.get(row["person_id"], 0) + row["total_hours"]
    result = []
    for person in sorted(look["people"].values(), key=lambda p: p["name"].lower()):
        result.append({**person, "hours": round(hours.get(person["id"], 0), 2)})
    return result


class PersonBody(BaseModel):
    status: str = ""
    hours_per_week: float = 40


@router.put("/people/{person_id}")
def update_person(person_id: str, body: PersonBody):
    if body.status not in PERSON_STATUSES:
        raise HTTPException(status_code=400, detail="Status must be blank, Active, On leave or Inactive.")
    if body.hours_per_week <= 0:
        raise HTTPException(status_code=400, detail="Hours per week must be more than 0.")
    db.execute(
        "UPDATE people SET status = ?, hours_per_week = ? WHERE id = ?",
        (body.status, body.hours_per_week, person_id),
    )
    return {"updated": person_id}


class PersonRoleBody(BaseModel):
    role_id: int
    effective_from: str | None = None


@router.post("/people/{person_id}/roles")
def add_person_role(person_id: str, body: PersonRoleBody):
    """Set the person's main role, from a date on (blank = since the start)."""
    effective = body.effective_from or None
    with user_errors():
        with db.transaction() as connection:
            connection.execute(
                "DELETE FROM person_roles WHERE person_id = ? AND effective_from IS ?", (person_id, effective)
            )
            connection.execute(
                "INSERT INTO person_roles (person_id, role_id, effective_from) VALUES (?, ?, ?)",
                (person_id, body.role_id, effective),
            )
    return {"updated": person_id}


@router.delete("/people/{person_id}/roles/{row_id}")
def delete_person_role(person_id: str, row_id: int):
    db.execute("DELETE FROM person_roles WHERE id = ? AND person_id = ?", (row_id, person_id))
    return {"deleted": row_id}


# --------------------------------------------------
# Types (2.0)
# --------------------------------------------------

class TypeBody(BaseModel):
    name: str
    description: str = ""


@router.get("/types")
def list_types():
    return baseline.type_summaries()


@router.post("/types")
def create_type(body: TypeBody):
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="A type needs a name.")
    with user_errors():
        type_id = db.execute("INSERT INTO types (name, description) VALUES (?, ?)", (body.name.strip(), body.description))
    return {"id": type_id}


@router.put("/types/{type_id}")
def update_type(type_id: int, body: TypeBody):
    with user_errors():
        db.execute("UPDATE types SET name = ?, description = ? WHERE id = ?", (body.name.strip(), body.description, type_id))
    return {"id": type_id}


class MergeBody(BaseModel):
    into_id: Any


@router.post("/types/{type_id}/merge")
def merge_type(type_id: int, body: MergeBody):
    into = int(body.into_id)
    if into == type_id:
        raise HTTPException(status_code=400, detail="Pick a different type to merge into.")
    with db.transaction() as connection:
        connection.execute("UPDATE projects SET type_id = ? WHERE type_id = ?", (into, type_id))
        connection.execute("DELETE FROM types WHERE id = ?", (type_id,))
    return {"merged": type_id, "into": into}


@router.delete("/types/{type_id}")
def delete_type(type_id: int):
    if db.query_one("SELECT 1 FROM projects WHERE type_id = ?", (type_id,)):
        raise HTTPException(status_code=400, detail="Projects use this type; merge it into another type instead.")
    db.execute("DELETE FROM types WHERE id = ?", (type_id,))
    return {"deleted": type_id}


# --------------------------------------------------
# Clients and legacy data (1.3, 1.6)
# --------------------------------------------------

@router.get("/clients")
def list_clients():
    return db.query("SELECT * FROM clients ORDER BY name")


class ClientBody(BaseModel):
    name: str
    cutover_date: str | None = None


@router.put("/clients/{client_id}")
def update_client(client_id: str, body: ClientBody):
    db.execute(
        "UPDATE clients SET name = ?, cutover_date = ? WHERE id = ?",
        (body.name.strip(), body.cutover_date or None, client_id),
    )
    return {"updated": client_id}


class LinkBody(BaseModel):
    legacy_client_id: str


@router.post("/clients/{client_id}/link-legacy")
def link_legacy(client_id: str, body: LinkBody):
    """Treat a legacy Space as the same client as a new-layout Folder."""
    legacy = db.query_one("SELECT * FROM clients WHERE id = ?", (body.legacy_client_id,))
    target = db.query_one("SELECT * FROM clients WHERE id = ?", (client_id,))
    if not legacy or not target or not legacy["legacy_space_id"] or target["legacy_space_id"]:
        raise HTTPException(status_code=400, detail="Pick a legacy Space client to link to a Folder client without one.")
    with db.transaction() as connection:
        connection.execute("UPDATE projects SET client_id = ? WHERE client_id = ?", (client_id, legacy["id"]))
        connection.execute("DELETE FROM clients WHERE id = ?", (legacy["id"],))
        connection.execute("UPDATE clients SET legacy_space_id = ? WHERE id = ?", (legacy["legacy_space_id"], client_id))
    return {"linked": legacy["id"], "into": client_id}


@router.get("/legacy-teams")
def legacy_teams():
    return actuals.legacy_team_lists()


class TeamRoleBody(BaseModel):
    list_name: str = ""
    role_id: int | None = None


@router.put("/legacy-teams/{list_id}")
def map_legacy_team(list_id: str, body: TeamRoleBody):
    db.execute(
        "INSERT INTO legacy_team_roles (list_id, list_name, role_id) VALUES (?, ?, ?) "
        "ON CONFLICT (list_id) DO UPDATE SET list_name = excluded.list_name, role_id = excluded.role_id",
        (list_id, body.list_name, body.role_id),
    )
    return {"updated": list_id}


class HistoryRangeBody(BaseModel):
    client_id: str
    start: str
    end: str
    type_id: int
    name: str


@router.post("/projects/history-from-dates")
def history_from_dates(body: HistoryRangeBody):
    """Copy a legacy date range into a completed 'Use as history' project (1.6)."""
    if body.end < body.start:
        raise HTTPException(status_code=400, detail="The range ends before it starts.")
    project_id = f"H-{body.client_id.split(':')[-1]}-{body.start}"
    with user_errors():
        db.execute(
            "INSERT INTO projects (id, client_id, name, type_id, status, use_as_history, start_date, finish_date, "
            "source, range_start, range_end) VALUES (?, ?, ?, ?, 'completed', 1, ?, ?, 'history_range', ?, ?)",
            (project_id, body.client_id, body.name.strip() or project_id, body.type_id, body.start, body.end,
             body.start, body.end),
        )
    return db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))


# --------------------------------------------------
# Projects (1.3, 5.7)
# --------------------------------------------------

class ProjectBody(BaseModel):
    id: str | None = None
    clickup_list_id: str | None = None
    client_id: str | None = None
    name: str
    description: str = ""
    type_id: int | None = None
    status: str = "existing"
    use_as_history: bool = False
    start_date: str | None = None
    finish_date: str | None = None
    budget_hours: float | None = None


def _validate_project(body):
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="A project needs a name.")
    if body.type_id is None:
        raise HTTPException(status_code=400, detail="Pick the project's type (add one on the Types page first).")
    if body.status not in PROJECT_STATUSES:
        raise HTTPException(status_code=400, detail="Status must be existing, prospective or completed.")
    if not body.client_id:
        raise HTTPException(status_code=400, detail="Pick the project's client.")
    if not body.start_date or not body.finish_date:
        raise HTTPException(status_code=400, detail="Set the start and planned finish.")
    if body.finish_date < body.start_date:
        raise HTTPException(status_code=400, detail="The planned finish is before the start.")


@router.get("/projects")
def list_projects():
    types = {t["id"]: t["name"] for t in db.query("SELECT id, name FROM types")}
    clients = {c["id"]: c["name"] for c in db.query("SELECT id, name FROM clients")}
    totals = {}
    for row in actuals.actual_rows():
        if row["project_id"]:
            totals[row["project_id"]] = totals.get(row["project_id"], 0) + row["total_hours"]
    baselined = {r["project_id"] for r in db.query("SELECT DISTINCT project_id FROM baselines")}

    result = []
    for project in db.query("SELECT * FROM projects ORDER BY status, id"):
        result.append({
            **project,
            "use_as_history": bool(project["use_as_history"]),
            "label": actuals.project_label(project),
            "type": types.get(project["type_id"]),
            "client": clients.get(project["client_id"]),
            "actual_hours": round(totals.get(project["id"], 0), 2),
            "has_baseline": project["id"] in baselined,
            **(forecast.project_list_columns(project["id"]) if project["id"] in baselined else {}),
        })
    return result


@router.get("/projects/unrecorded")
def unrecorded_projects():
    """ClickUp Lists with hours but no project record, with suggested defaults."""
    return [c for c in actuals.data_checks() if c["kind"] == "unrecorded_project"]


@router.post("/projects")
def create_project(body: ProjectBody):
    _validate_project(body)
    project_id = (body.id or body.clickup_list_id or "").strip()
    if not project_id:
        raise HTTPException(status_code=400, detail="A project needs an ID.")
    with user_errors():
        db.execute(
            "INSERT INTO projects (id, clickup_list_id, client_id, name, description, type_id, status, use_as_history, "
            "start_date, finish_date, budget_hours, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (project_id, body.clickup_list_id or None, body.client_id, body.name.strip(), body.description,
             body.type_id, body.status, int(body.use_as_history), body.start_date, body.finish_date,
             body.budget_hours, "clickup" if body.clickup_list_id else "manual"),
        )
    return db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))


@router.put("/projects/{project_id}")
def update_project(project_id: str, body: ProjectBody):
    """Saves the record. Says when the budget changed on a baselined project (2.6)."""
    before = _project_or_404(project_id)
    _validate_project(body)
    with user_errors():
        db.execute(
            "UPDATE projects SET client_id = ?, name = ?, description = ?, type_id = ?, status = ?, use_as_history = ?, "
            "start_date = ?, finish_date = ?, budget_hours = ? WHERE id = ?",
            (body.client_id, body.name.strip(), body.description, body.type_id, body.status,
             int(body.use_as_history), body.start_date, body.finish_date, body.budget_hours, project_id),
        )
    has_baseline = bool(baseline.get_baseline(project_id))
    return {
        "project": db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,)),
        "ask_scale_baseline": has_baseline and body.budget_hours is not None and body.budget_hours != before["budget_hours"],
    }


@router.delete("/projects/{project_id}")
def delete_project(project_id: str):
    db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    return {"deleted": project_id}


# --------------------------------------------------
# Baselines (Step 2)
# --------------------------------------------------

def _plan_from_body(plan):
    return {int(role): {week: float(h) for week, h in weeks.items()} for role, weeks in plan.items()}


@router.get("/projects/{project_id}/baseline")
def get_baseline(project_id: str):
    project = _project_or_404(project_id)
    plan = baseline.get_baseline(project_id)
    return {
        "plan": {str(r): w for r, w in plan.items()},
        "role_totals": {str(r): t for r, t in baseline.role_totals(plan).items()},
        "weekly": baseline.weekly_totals(plan),
        "sources": baseline.sources_for(project),
    }


class PreviewBody(BaseModel):
    source: dict


@router.post("/projects/{project_id}/baseline/preview")
def preview_baseline(project_id: str, body: PreviewBody):
    project = _project_or_404(project_id)
    with user_errors():
        plan, info = baseline.build(project, body.source)
    return {**baseline.preview(project_id, plan), "info": info}


class SaveBaselineBody(BaseModel):
    plan: dict
    mode: str = "all"


@router.post("/projects/{project_id}/baseline/save")
def save_baseline(project_id: str, body: SaveBaselineBody):
    _project_or_404(project_id)
    with user_errors():
        baseline.save(project_id, _plan_from_body(body.plan), "roles" if body.mode == "roles" else "all")
    return get_baseline(project_id)


class WeekBody(BaseModel):
    role_id: int
    week: str
    hours: float | None = None


@router.put("/projects/{project_id}/baseline/week")
def set_baseline_week(project_id: str, body: WeekBody):
    _project_or_404(project_id)
    baseline.set_week(project_id, body.role_id, body.week, body.hours)
    return get_baseline(project_id)


class RoleTotalBody(BaseModel):
    role_id: int
    total: float


@router.put("/projects/{project_id}/baseline/role-total")
def set_baseline_role_total(project_id: str, body: RoleTotalBody):
    with user_errors():
        baseline.set_role_total(project_id, body.role_id, body.total)
    return get_baseline(project_id)


class ScaleBody(BaseModel):
    total: float


@router.post("/projects/{project_id}/baseline/scale")
def scale_baseline(project_id: str, body: ScaleBody):
    with user_errors():
        baseline.scale_to_total(project_id, body.total)
    return get_baseline(project_id)


@router.delete("/projects/{project_id}/baseline")
def delete_baseline(project_id: str):
    db.execute("DELETE FROM baselines WHERE project_id = ?", (project_id,))
    return {"deleted": project_id}


# --------------------------------------------------
# Budget and change orders (Step 3)
# --------------------------------------------------

@router.get("/projects/{project_id}/budget")
def get_budget(project_id: str):
    _project_or_404(project_id)
    rows = budget.summary(project_id)
    return {"rows": list(rows.values()), "changes": budget.change_orders(project_id), "next_number": budget.next_number(project_id)}


class OriginalBody(BaseModel):
    original_hours: float | None = None


@router.put("/projects/{project_id}/budget/{role_id}")
def set_original_budget(project_id: str, role_id: int, body: OriginalBody):
    budget.set_original(project_id, role_id, body.original_hours)
    return get_budget(project_id)


class ChangeBody(BaseModel):
    number: str = ""
    date: str | None = None
    description: str = ""
    status: str = "Pending"
    include_in_forecast: bool = False
    lines: list[dict] = []


@router.post("/projects/{project_id}/changes")
def add_change(project_id: str, body: ChangeBody):
    _project_or_404(project_id)
    with user_errors():
        budget.save_change(project_id, body.model_dump())
    return get_budget(project_id)


@router.put("/projects/{project_id}/changes/{change_id}")
def update_change(project_id: str, change_id: int, body: ChangeBody):
    with user_errors():
        budget.save_change(project_id, body.model_dump(), change_id)
    return get_budget(project_id)


@router.delete("/projects/{project_id}/changes/{change_id}")
def delete_change(project_id: str, change_id: int):
    budget.delete_change(project_id, change_id)
    return get_budget(project_id)


class RowsBody(BaseModel):
    rows: list[dict]


@router.post("/projects/{project_id}/changes/import")
def import_changes(project_id: str, body: RowsBody):
    _project_or_404(project_id)
    with user_errors():
        count = budget.import_changes(project_id, body.rows)
    return {**get_budget(project_id), "imported": count}


class NoticeBody(BaseModel):
    old_finish: str
    new_finish: str


@router.post("/projects/{project_id}/change-notice")
def change_notice(project_id: str, body: NoticeBody):
    _project_or_404(project_id)
    budget.finish_change_notice(project_id, body.old_finish, body.new_finish)
    return get_budget(project_id)


# --------------------------------------------------
# Hours: actuals, adjustments, report, chart (Step 4)
# --------------------------------------------------

@router.get("/actuals")
def actual_hours():
    people = {p["id"]: p["hours_per_week"] for p in db.query("SELECT id, hours_per_week FROM people")}
    rows = [{**row, "person_hours_per_week": people.get(row["person_id"]) or 40} for row in actuals.actual_rows()]
    return {"rows": rows, "clients": db.query("SELECT id, name FROM clients ORDER BY name")}


class AdjustmentBody(BaseModel):
    project_id: str
    person_id: str
    week: str
    hours: float
    billable: bool = True
    reason: str


@router.get("/adjustments")
def list_adjustments():
    return db.query("SELECT * FROM adjustments ORDER BY week DESC, id DESC")


@router.post("/adjustments")
def add_adjustment(body: AdjustmentBody):
    _project_or_404(body.project_id)
    if not body.reason.strip():
        raise HTTPException(status_code=400, detail="Say why the hours are adjusted.")
    db.execute(
        "INSERT INTO adjustments (project_id, person_id, week, hours, billable, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (body.project_id, body.person_id, week_of(body.week), body.hours, int(body.billable), body.reason.strip(), today()),
    )
    return list_adjustments()


@router.delete("/adjustments/{adjustment_id}")
def delete_adjustment(adjustment_id: int):
    db.execute("DELETE FROM adjustments WHERE id = ?", (adjustment_id,))
    return list_adjustments()


@router.get("/projects/{project_id}/report")
def manhour_report(project_id: str, start: str | None = None, finish: str | None = None, billable: str = "all"):
    with user_errors():
        return reports.manhour_report(
            project_id, start and week_of(start), finish and week_of(finish), billable
        )


@router.get("/projects/{project_id}/chart")
def project_chart(project_id: str):
    _project_or_404(project_id)
    with user_errors():
        return reports.chart(project_id)


class FavoriteBody(BaseModel):
    name: str
    payload: dict


@router.get("/report-favorites")
def list_favorites():
    return [{**row, "payload": json.loads(row["payload"])} for row in db.query("SELECT * FROM report_favorites ORDER BY name")]


@router.post("/report-favorites")
def add_favorite(body: FavoriteBody):
    db.execute("INSERT INTO report_favorites (name, payload) VALUES (?, ?)", (body.name.strip() or "Favorite", json.dumps(body.payload)))
    return list_favorites()


@router.delete("/report-favorites/{favorite_id}")
def delete_favorite(favorite_id: int):
    db.execute("DELETE FROM report_favorites WHERE id = ?", (favorite_id,))
    return list_favorites()


# --------------------------------------------------
# Forecast (Step 5)
# --------------------------------------------------

class ForecastBody(BaseModel):
    settings: dict = {}


def _forecast_response(project_id, result):
    saved = forecast.saved_forecast(project_id)
    return {
        **result,
        "weekly": {str(r): w for r, w in result["weekly"].items()},
        "applied": bool(saved),
        "applied_at": saved and saved["applied_at"],
        "saved_settings": saved and saved["settings"],
    }


@router.get("/projects/{project_id}/forecast")
def get_forecast(project_id: str):
    _project_or_404(project_id)
    saved = forecast.saved_forecast(project_id)
    with user_errors():
        return _forecast_response(project_id, forecast.compute(project_id, saved and saved["settings"]))


@router.post("/projects/{project_id}/forecast/preview")
def preview_forecast(project_id: str, body: ForecastBody):
    _project_or_404(project_id)
    with user_errors():
        return _forecast_response(project_id, forecast.compute(project_id, body.settings))


@router.post("/projects/{project_id}/forecast/apply")
def apply_forecast(project_id: str, body: ForecastBody):
    _project_or_404(project_id)
    with user_errors():
        return _forecast_response(project_id, forecast.apply(project_id, body.settings))


@router.delete("/projects/{project_id}/forecast")
def reset_forecast(project_id: str):
    forecast.reset(project_id)
    return get_forecast(project_id)


@router.post("/forecast/reforecast-all")
def reforecast_all():
    messages = [m for m in (forecast.reforecast_all(),) if m]
    if messages:
        sync.log(" ".join(messages))
    return {"log": messages}
