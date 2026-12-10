"""API for the admin pages, under /admin."""

from datetime import date

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app import member_auth
from app.admin import capacity, forecast, hours
from app.clickup import SERVERLESS, DATA_DIR, token, workspace_id
from app.planner import db, sync

router = APIRouter(prefix="/admin")


def _date_or_400(value, name):
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{name} must be a YYYY-MM-DD date.")


# --------------------------------------------------
# Sync status
# --------------------------------------------------

@router.get("/status")
def status():
    # Opening the admin pages syncs by itself when the data is stale
    sync.sync_if_stale()
    return {
        "last_sync_at": db.get_setting("last_sync_at"),
        "sync_running": sync.is_running(),
        "sync_interval_minutes": sync.interval_minutes(),
        "auto_sync": sync.auto_sync_enabled(),
        "serverless": SERVERLESS,
        "sync_log": db.query("SELECT * FROM sync_log ORDER BY id DESC LIMIT 10"),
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
    minutes = max(body.sync_interval_minutes, 0)
    db.set_setting("sync_interval_minutes", minutes)
    return {"sync_interval_minutes": minutes}


# --------------------------------------------------
# Hours
# --------------------------------------------------

@router.get("/hours")
def hours_breakdown(start: str | None = None, end: str | None = None):
    return hours.hours_breakdown(_date_or_400(start, "start"), _date_or_400(end, "end"))


# --------------------------------------------------
# Capacity
# --------------------------------------------------

@router.get("/capacity")
def capacity_report(week: str | None = None, trend_end: str | None = None):
    return capacity.capacity_report(_date_or_400(week, "week"), _date_or_400(trend_end, "trend_end"))


class PersonBody(BaseModel):
    hours_per_week: float
    counts_toward_capacity: bool


@router.put("/people/{person_id}")
def update_person(person_id: str, body: PersonBody):
    if not 0 <= body.hours_per_week <= 168:
        raise HTTPException(status_code=400, detail="Hours per week must be between 0 and 168.")
    db.execute(
        "UPDATE people SET hours_per_week = ?, counts_toward_capacity = ? WHERE id = ?",
        (body.hours_per_week, int(body.counts_toward_capacity), person_id),
    )
    return {"updated": person_id}


# --------------------------------------------------
# Forecast
# --------------------------------------------------

@router.get("/forecast")
def get_forecast(weeks: int = forecast.DEFAULT_HORIZON_WEEKS):
    try:
        return forecast.forecast(weeks)
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))


class ProjectPlanBody(BaseModel):
    hours_to_go: float | None = None
    end_date: str | None = None


@router.put("/forecast/projects/{list_id}")
def set_project_plan(list_id: str, body: ProjectPlanBody):
    try:
        forecast.set_project_plan(list_id, body.hours_to_go, _date_or_400(body.end_date, "End date"))
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"updated": list_id}


class ProspectBody(BaseModel):
    name: str
    total_hours: float
    start_date: str
    weeks: int
    type_id: int | None = None
    included: bool = True


@router.post("/forecast/prospects")
def add_prospect(body: ProspectBody):
    try:
        prospect_id = forecast.add_prospect(body.name, body.total_hours, body.start_date, body.weeks, body.type_id, body.included)
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"id": prospect_id}


@router.put("/forecast/prospects/{prospect_id}")
def update_prospect(prospect_id: int, body: ProspectBody):
    try:
        forecast.update_prospect(prospect_id, body.name, body.total_hours, body.start_date, body.weeks, body.type_id, body.included)
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"updated": prospect_id}


@router.delete("/forecast/prospects/{prospect_id}")
def delete_prospect(prospect_id: int):
    forecast.delete_prospect(prospect_id)
    return {"deleted": prospect_id}


class IncludeBody(BaseModel):
    included: bool


@router.put("/forecast/planner-prospects/{project_id}")
def include_planner_prospect(project_id: str, body: IncludeBody):
    forecast.include_planner_prospect(project_id, body.included)
    return {"updated": project_id}


# --------------------------------------------------
# Health check, for deployments
# --------------------------------------------------

# --------------------------------------------------
# How the ClickUp workspace is organised (old or new layout, per Space)
# --------------------------------------------------

def _layout_report():
    settings = sync.layout_settings()
    spaces = {}
    for row in db.query(
        "SELECT space_id, MAX(space_name) AS space_name, folder_id, MAX(folder_name) AS folder_name, "
        "COUNT(DISTINCT list_id) AS lists, SUM(hours) AS hours FROM entries WHERE space_id IS NOT NULL "
        "GROUP BY space_id, folder_id"
    ) + db.query(
        "SELECT space_id, MAX(space_name) AS space_name, folder_id, MAX(folder_name) AS folder_name, "
        "COUNT(DISTINCT list_id) AS lists, 0 AS hours FROM tasks WHERE space_id IS NOT NULL "
        "GROUP BY space_id, folder_id"
    ):
        space = spaces.setdefault(row["space_id"], {
            "id": row["space_id"], "name": row["space_name"] or row["space_id"],
            "folders": {}, "hours": 0.0,
        })
        space["name"] = space["name"] if space["name"] != space["id"] else (row["space_name"] or space["id"])
        space["hours"] += row["hours"] or 0
        folder = (row["folder_name"] or "").strip() if row["folder_id"] else ""
        if folder and folder.lower() != sync.HIDDEN_FOLDER_NAME:
            space["folders"][folder] = max(space["folders"].get(folder, 0), row["lists"] or 0)
    result = []
    for space in sorted(spaces.values(), key=lambda s: s["name"].lower()):
        chosen = settings["spaces"].get(space["id"])
        result.append({
            "id": space["id"],
            "name": space["name"],
            "hours": round(space["hours"], 1),
            "folders": sorted(space["folders"]),
            "layout": chosen or settings["default"],
            "set": chosen is not None,
        })
    return {"default": settings["default"], "spaces": result}


@router.get("/layout")
def get_layout():
    return _layout_report()


class LayoutBody(BaseModel):
    default: str | None = None
    spaces: dict[str, str] | None = None


@router.put("/layout")
def put_layout(body: LayoutBody):
    try:
        sync.save_layout_settings(body.default, body.spaces)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return _layout_report()


@router.get("/health")
def health():
    """What the backend can see: settings present and the data folder
    writable. Never returns secret values."""
    writable = True
    problem = None
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        probe = DATA_DIR / ".write-test"
        probe.write_text("ok")
        probe.unlink()
        db.query_one("SELECT COUNT(*) AS n FROM entries")
    except Exception as error:
        writable = False
        problem = str(error)
    return {
        "ok": bool(token and workspace_id and writable and (not SERVERLESS or db.engine() == "postgres")),
        "clickup_token_set": bool(token),
        "clickup_workspace_set": bool(workspace_id),
        "data_dir": str(DATA_DIR),
        "data_dir_writable": writable,
        "data_problem": problem,
        "serverless": SERVERLESS,
        # "database" keeps member passwords for good; "file" on a serverless
        # host loses them now and then (connect a database, see the README)
        "member_accounts": member_auth.storage_kind(),
        # "postgres" is shared by every serverless instance; "sqlite" on a
        # serverless host is one file per instance, so saved roles and
        # synced tasks seem to come and go
        "planner_database": db.engine(),
        "data_kept": not SERVERLESS or db.engine() == "postgres",
        "last_sync_at": db.get_setting("last_sync_at") if writable else None,
    }
