"""
Manhour report (spec 4.3) and plan / actual / forecast charts (4.4).

The report returns raw hour sums per role. The page adds them up for each
group and works out every ratio from those sums, never by averaging ratios.
"""

from collections import defaultdict

from app.planner import actuals, baseline, budget, db, forecast
from app.planner.weeks import add_weeks


class ReportError(ValueError):
    pass


def _forecast_settings(project_id):
    saved = forecast.saved_forecast(project_id)
    return saved["settings"] if saved else None


def manhour_report(project_id, start_week=None, finish_week=None, billable="all"):
    project = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if not project:
        raise ReportError("Unknown project.")

    rows = [r for r in actuals.actual_rows() if r["project_id"] == project_id]
    weeks = sorted({r["week"] for r in rows if r["total_hours"]})
    start_week = start_week or (weeks[0] if weeks else None)
    finish_week = finish_week or (weeks[-1] if weeks else None)
    if not start_week or not finish_week:
        raise ReportError("This project has no actual hours yet; pick a period.")
    if finish_week < start_week:
        raise ReportError("The period's finish is before its start.")

    def hours(row):
        if billable == "billable":
            return row["billable_hours"]
        if billable == "nonbillable":
            return row["nonbillable_hours"]
        return row["total_hours"]

    period_actual, to_date, before_start, billable_period = (defaultdict(float) for _ in range(4))
    for row in rows:
        role = row["role_id"]
        if row["week"] <= finish_week:
            to_date[role] += hours(row)
        if row["week"] < start_week:
            before_start[role] += hours(row)
        if start_week <= row["week"] <= finish_week:
            period_actual[role] += hours(row)
            billable_period[role] += row["billable_hours"]

    plan = baseline.get_baseline(project_id)
    budgets = budget.summary(project_id, period=(start_week, finish_week))

    settings = _forecast_settings(project_id)
    now = forecast.compute(project_id, settings)
    try:
        last = forecast.compute(project_id, settings, before_week=start_week)
    except forecast.ForecastError:
        last = None
    fac = {r["role_id"]: r["at_completion"] for r in now["rows"]}
    last_fac = {r["role_id"]: r["at_completion"] for r in last["rows"]} if last else {}

    roles_meta = {r["id"]: r for r in db.query("SELECT * FROM roles")}
    role_ids = set(plan) | set(budgets) | set(to_date) | set(fac)
    result = []
    for role_id in role_ids:
        role = roles_meta.get(role_id)
        weeks_plan = plan.get(role_id, {})
        b = budgets.get(role_id, {})
        result.append({
            "role_id": role_id,
            "role": role["name"] if role else actuals.UNASSIGNED,
            "role_code": role["code"] if role else "",
            "group1": (role and role["group1"]) or actuals.NO_GROUP,
            "group2": (role and role["group2"]) or actuals.NO_GROUP,
            "group3": (role and role["group3"]) or actuals.NO_GROUP,
            "original": b.get("original", 0),
            "approved": b.get("approved", 0),
            "current": b.get("current", 0),
            "period_change": b.get("period_change", 0),
            "period_actual": round(period_actual[role_id], 2),
            "actual_to_date": round(to_date[role_id], 2),
            "actual_before_start": round(before_start[role_id], 2),
            "billable_period": round(billable_period[role_id], 2),
            "baseline_total": round(sum(weeks_plan.values()), 2),
            "baseline_to_finish": round(sum(h for w, h in weeks_plan.items() if w <= finish_week), 2),
            "baseline_before_start": round(sum(h for w, h in weeks_plan.items() if w < start_week), 2),
            "fac": fac.get(role_id, round(to_date[role_id], 2)),
            "last_fac": last_fac.get(role_id, round(before_start[role_id], 2)),
        })
    result.sort(key=lambda r: (r["role_code"] or "~", r["role"]))

    return {
        "project_id": project_id,
        "project": actuals.project_label(project),
        "start_week": start_week,
        "finish_week": finish_week,
        "billable": billable,
        "rows": result,
        "pending_in_forecast": now["pending_in_forecast"],
    }


def chart(project_id):
    """Weekly and cumulative hours: original baseline, actual and forecast (4.4)."""
    plan = baseline.weekly_totals(baseline.get_baseline(project_id))

    actual = defaultdict(float)
    for weeks in actuals.project_actuals(project_id).values():
        for week, hours in weeks.items():
            actual[week] += hours

    result = forecast.compute(project_id, _forecast_settings(project_id))
    projected = defaultdict(float)
    for weeks in result["weekly"].values():
        for week, hours in weeks.items():
            projected[week] += hours

    all_weeks = sorted(set(plan) | set(actual) | set(projected))
    if not all_weeks:
        return {"weeks": [], "baseline": [], "actual": [], "forecast": []}
    weeks = [all_weeks[0]]
    while weeks[-1] < all_weeks[-1]:
        weeks.append(add_weeks(weeks[-1], 1))

    last_actual = result["last_actual_week"]
    status = result["status_week"]
    return {
        "weeks": weeks,
        "baseline": [round(plan.get(w, 0), 2) for w in weeks],
        "actual": [round(actual.get(w, 0), 2) if not last_actual or w <= last_actual else None for w in weeks],
        # The forecast line starts at the last actual week so the lines join
        "forecast": [
            round(projected.get(w, 0), 2) if w >= status
            else round(actual.get(w, 0), 2) if w == last_actual
            else None
            for w in weeks
        ],
        "status_week": status,
        "last_actual_week": last_actual,
    }
