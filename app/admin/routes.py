"""API for the admin pages, under /admin."""

from datetime import date

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.admin import capacity, db, forecast, hours, sync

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
def capacity_report(week: str | None = None):
    return capacity.capacity_report(_date_or_400(week, "week"))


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
    weekly_hours: float | None = None
    end_date: str | None = None


@router.put("/forecast/projects/{project_id}")
def set_project_plan(project_id: str, body: ProjectPlanBody):
    try:
        forecast.set_project_plan(project_id, body.weekly_hours, _date_or_400(body.end_date, "End date"))
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"updated": project_id}


class ProspectBody(BaseModel):
    name: str
    weekly_hours: float
    start_date: str
    weeks: int
    included: bool = True


@router.post("/forecast/prospects")
def add_prospect(body: ProspectBody):
    try:
        prospect_id = forecast.add_prospect(body.name, body.weekly_hours, body.start_date, body.weeks, body.included)
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"id": prospect_id}


@router.put("/forecast/prospects/{prospect_id}")
def update_prospect(prospect_id: int, body: ProspectBody):
    try:
        forecast.update_prospect(prospect_id, body.name, body.weekly_hours, body.start_date, body.weeks, body.included)
    except forecast.ForecastError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"updated": prospect_id}


@router.delete("/forecast/prospects/{prospect_id}")
def delete_prospect(prospect_id: int):
    forecast.delete_prospect(prospect_id)
    return {"deleted": prospect_id}
