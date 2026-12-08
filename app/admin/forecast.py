"""
Forecast: will the team have room for a new project?

The whole mechanism, in plain words:
  1. Capacity each week = everyone's hours per week (from the Capacity tab).
  2. Every current project keeps using what it used lately: its average
     weekly hours over the last 4 full weeks, until its end date (the latest
     due date of its open ClickUp tasks). An admin can change either number.
  3. A possible new project adds its hours per week from its start date,
     for the number of weeks it runs.
"Before" is the team's workload without the new projects, "After" with them.
"""

from collections import defaultdict
from datetime import date

from app.admin import db
from app.admin.capacity import BILLABLE_TARGET, weekly_capacity
from app.admin.sync import client_of, project_of
from app.admin.weeks import add_weeks, this_week, week_of

LOOKBACK_WEEKS = 4
DEFAULT_HORIZON_WEEKS = 26


class ForecastError(ValueError):
    pass


def current_projects(week=None):
    """Projects with hours in the last LOOKBACK_WEEKS full weeks, with
    their expected hours per week and end date."""
    week = week or this_week()
    lookback_start = add_weeks(week, -LOOKBACK_WEEKS)

    projects = {}
    for row in db.query(
        "SELECT list_id, list_name, folder_id, folder_name, space_id, space_name, SUM(hours) AS hours "
        "FROM entries WHERE date >= ? AND date < ? AND list_id IS NOT NULL GROUP BY list_id",
        (lookback_start, week),
    ):
        project_id, name = project_of(row)
        _, client = client_of(row)
        projects[project_id] = {
            "id": project_id,
            "name": name,
            "client": client,
            "recent_weekly_hours": round(row["hours"] / LOOKBACK_WEEKS, 1),
        }

    # Default end: the latest due date of the project's open tasks
    due = defaultdict(lambda: None)
    for row in db.query(
        "SELECT list_id, MAX(due_date) AS due FROM tasks WHERE closed = 0 AND due_date IS NOT NULL GROUP BY list_id"
    ):
        due[row["list_id"]] = row["due"]

    plans = {row["project_id"]: row for row in db.query("SELECT * FROM project_plans")}
    today = date.today().isoformat()

    result = []
    for project in projects.values():
        plan = plans.get(project["id"]) or {}
        auto_end = due[project["id"]] if due[project["id"]] and due[project["id"]] >= today else None
        weekly = plan.get("weekly_hours")
        end = plan.get("end_date")
        result.append({
            **project,
            "auto_end_date": auto_end,
            "weekly_hours": project["recent_weekly_hours"] if weekly is None else weekly,
            "weekly_hours_changed": weekly is not None,
            "end_date": auto_end if end is None else end,
            "end_date_changed": end is not None,
        })
    result.sort(key=lambda p: -p["weekly_hours"])
    return result


def prospects():
    return [
        {**row, "included": bool(row["included"])}
        for row in db.query("SELECT * FROM prospects ORDER BY start_date, id")
    ]


def forecast(horizon_weeks=DEFAULT_HORIZON_WEEKS):
    if not 1 <= horizon_weeks <= 104:
        raise ForecastError("Pick between 1 and 104 weeks.")

    start = this_week()
    weeks = [add_weeks(start, i) for i in range(horizon_weeks)]
    capacity = weekly_capacity()
    projects = current_projects(start)
    new_projects = prospects()

    before = []
    added = []
    for week in weeks:
        before.append(sum(
            p["weekly_hours"] for p in projects
            if not p["end_date"] or week <= week_of(p["end_date"])
        ))
        added.append(sum(
            p["weekly_hours"] for p in new_projects
            if p["included"] and week_of(p["start_date"]) <= week < add_weeks(week_of(p["start_date"]), p["weeks"])
        ))
    after = [b + a for b, a in zip(before, added)]

    def summary(load):
        if not capacity:
            return {"peak_hours": round(max(load, default=0), 1), "peak_ratio": None, "peak_week": None,
                    "weeks_over_capacity": 0, "first_week_over": None}
        ratios = [hours / capacity for hours in load]
        peak = max(range(len(load)), key=lambda i: ratios[i]) if load else None
        over = [weeks[i] for i, r in enumerate(ratios) if r > 1]
        return {
            "peak_hours": round(load[peak], 1) if peak is not None else 0,
            "peak_ratio": round(ratios[peak], 3) if peak is not None else None,
            "peak_week": weeks[peak] if peak is not None else None,
            "weeks_over_capacity": len(over),
            "first_week_over": over[0] if over else None,
        }

    return {
        "weeks": weeks,
        "capacity": capacity,
        "billable_target_ratio": BILLABLE_TARGET,
        "lookback_weeks": LOOKBACK_WEEKS,
        "before": [round(v, 1) for v in before],
        "after": [round(v, 1) for v in after],
        "projects": projects,
        "prospects": new_projects,
        "summary": {"before": summary(before), "after": summary(after)},
    }


def set_project_plan(project_id, weekly_hours=None, end_date=None):
    """Override a project's hours per week or end date; None means automatic."""
    if weekly_hours is not None and weekly_hours < 0:
        raise ForecastError("Hours per week can't be negative.")
    if weekly_hours is None and end_date is None:
        db.execute("DELETE FROM project_plans WHERE project_id = ?", (project_id,))
        return
    db.execute(
        "INSERT INTO project_plans (project_id, weekly_hours, end_date) VALUES (?, ?, ?) "
        "ON CONFLICT(project_id) DO UPDATE SET weekly_hours = excluded.weekly_hours, end_date = excluded.end_date",
        (project_id, weekly_hours, end_date),
    )


def _prospect_values(name, weekly_hours, start_date, weeks):
    name = (name or "").strip()
    if not name:
        raise ForecastError("Give the project a name.")
    if weekly_hours <= 0:
        raise ForecastError("Hours per week must be more than 0.")
    if weeks < 1:
        raise ForecastError("It must run for at least 1 week.")
    try:
        date.fromisoformat(start_date)
    except (TypeError, ValueError):
        raise ForecastError("Pick a start date.")
    return name, weekly_hours, start_date, weeks


def add_prospect(name, weekly_hours, start_date, weeks, included=True):
    values = _prospect_values(name, weekly_hours, start_date, weeks)
    return db.execute(
        "INSERT INTO prospects (name, weekly_hours, start_date, weeks, included) VALUES (?, ?, ?, ?, ?)",
        (*values, int(included)),
    )


def update_prospect(prospect_id, name, weekly_hours, start_date, weeks, included):
    values = _prospect_values(name, weekly_hours, start_date, weeks)
    db.execute(
        "UPDATE prospects SET name = ?, weekly_hours = ?, start_date = ?, weeks = ?, included = ? WHERE id = ?",
        (*values, int(included), prospect_id),
    )


def delete_prospect(prospect_id):
    db.execute("DELETE FROM prospects WHERE id = ?", (prospect_id,))
