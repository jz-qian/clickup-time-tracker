"""
Forecast to complete (spec Step 5).

For each project and role: hours still needed (by one of three methods),
spread week by week from the status week to the forecast finish along the
role's remaining baseline shape, and the forecast at completion.
"""

from collections import defaultdict
from datetime import datetime
import json

from app.planner import actuals, baseline, budget, db, sync
from app.planner.weeks import add_weeks, this_week, week_count, week_of

METHOD_REMAINING = 1
METHOD_TYPED = 2
METHOD_STAFFING = 3
FTE_HOURS = 40
DEFAULT_BAND = 0.20
LEVEL_CATCH_UP_WEEKS = 4


class ForecastError(ValueError):
    pass


def default_settings():
    return {"method": METHOD_REMAINING, "status_week": None, "finish_week": None, "typed": {}, "typed_total": None, "left_out": []}


def saved_forecast(project_id):
    row = db.query_one("SELECT * FROM forecasts WHERE project_id = ?", (project_id,))
    if not row:
        return None
    weekly = {int(k) if k != "None" else None: v for k, v in json.loads(row["weekly"]).items()}
    return {"settings": json.loads(row["settings"]), "weekly": weekly, "applied_at": row["applied_at"]}


def spread_remaining(still_needed, remaining_baseline, m):
    """
    Spread hours over m weeks along the shape of the role's remaining baseline
    (5.4), or evenly when the baseline has already ended. Rounded to 2 decimals.
    """
    if m <= 0 or still_needed <= 0:
        return [0.0] * max(m, 0)
    if sum(remaining_baseline) > 0:
        curve = baseline.curve_from_weeks(remaining_baseline)
        return baseline.spread(still_needed, curve, m)
    return [round(still_needed / m, 2)] * m


def compute(project_id, settings=None, before_week=None, as_of_status=None):
    """
    The forecast for one project. `before_week` runs it on hours before that
    week only (the report's "last period FAC"), with that week as status date.
    """
    project = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if not project:
        raise ForecastError("Unknown project.")

    settings = {**default_settings(), **(settings or {})}
    plan = baseline.get_baseline(project_id)
    budget_rows = budget.summary(project_id)
    actual = actuals.project_actuals(project_id, before_week=before_week)

    actual_weeks = sorted({w for weeks in actual.values() for w, h in weeks.items() if h})
    plan_weeks = sorted({w for weeks in plan.values() for w in weeks})
    last_actual = actual_weeks[-1] if actual_weeks else None

    if before_week:
        status = before_week
    else:
        status = settings.get("status_week") or as_of_status or (
            add_weeks(last_actual, 1) if last_actual
            else plan_weeks[0] if plan_weeks
            else week_of(project["start_date"] or this_week())
        )
    status = week_of(status)

    finish = settings.get("finish_week") or (plan_weeks[-1] if plan_weeks else project["finish_date"]) or status
    finish = week_of(finish)
    if finish < status:
        finish = status
    m = week_count(status, finish)
    forecast_weeks = [add_weeks(status, i) for i in range(m)]

    left_out = {(int(r) if r is not None else None) for r in settings.get("left_out") or []}
    roles = set(budget_rows) | set(plan) | set(actual)
    current = {r: budget_rows.get(r, {}).get("current", 0.0) for r in roles}
    actual_to_date = {r: sum(actual.get(r, {}).values()) for r in roles}

    still = _still_needed(project_id, settings, roles, current, actual_to_date, status)

    rows, weekly = [], {}
    for role_id in roles:
        # The role's baseline weeks from the status week on, gaps included
        role_plan = plan.get(role_id, {})
        last = max(role_plan, default=None)
        remaining = (
            [role_plan.get(add_weeks(status, i), 0) for i in range(week_count(status, last))]
            if last and last >= status else []
        )
        series = spread_remaining(still[role_id], remaining, m)
        weekly[role_id] = {week: hours for week, hours in zip(forecast_weeks, series) if hours}

        needed = round(sum(series), 2)
        at_completion = round(actual_to_date[role_id] + needed, 2)
        rows.append({
            "role_id": role_id,
            "current_budget": round(current[role_id], 2),
            "actual": round(actual_to_date[role_id], 2),
            "remaining_budget": round(current[role_id] - actual_to_date[role_id], 2),
            "still_needed_from": status,
            "still_needed": needed,
            "at_completion": at_completion,
            "variance": round(current[role_id] - at_completion, 2),
            "left_out": role_id in left_out,
        })

    included = [row for row in rows if not row["left_out"]]
    pending = round(sum(r.get("pending_in_forecast", 0) for r in budget_rows.values()), 2)
    totals = {
        key: round(sum(row[key] for row in included), 2)
        for key in ("current_budget", "actual", "remaining_budget", "still_needed", "at_completion")
    }
    totals["at_completion"] = round(totals["at_completion"] + pending, 2)
    totals["variance"] = round(totals["current_budget"] - totals["at_completion"], 2)

    return {
        "project_id": project_id,
        "settings": settings,
        "status_week": status,
        "finish_week": finish,
        "last_actual_week": last_actual,
        "baseline_finish_week": plan_weeks[-1] if plan_weeks else None,
        "rows": rows,
        "pending_in_forecast": pending,
        "totals": totals,
        "weekly": {r: w for r, w in weekly.items() if r not in left_out},
        "has_baseline": bool(plan),
    }


def _still_needed(project_id, settings, roles, current, actual_to_date, status):
    remaining = {r: max(0.0, current[r] - actual_to_date[r]) for r in roles}
    method = int(settings.get("method") or METHOD_REMAINING)

    if method == METHOD_TYPED:
        typed = {int(k) if k not in (None, "None") else None: v for k, v in (settings.get("typed") or {}).items()}
        typed = {r: float(v) for r, v in typed.items() if v not in (None, "")}
        total = settings.get("typed_total")
        if not typed and total not in (None, ""):
            # Only a project total: split by each role's share of remaining budget
            pool = sum(remaining.values())
            return {
                r: float(total) * (remaining[r] / pool if pool else 1 / len(roles))
                for r in roles
            }
        return {r: typed.get(r, remaining[r]) for r in roles}

    if method == METHOD_STAFFING:
        from app.planner import staffing
        to_go = staffing.saved_hours_to_go(project_id, status)
        return {r: to_go.get(r, 0.0) for r in roles}

    return remaining


# --------------------------------------------------
# Applying forecasts (5.6)
# --------------------------------------------------

def apply(project_id, settings):
    result = compute(project_id, settings)
    db.execute(
        "INSERT OR REPLACE INTO forecasts (project_id, settings, weekly, applied_at) VALUES (?, ?, ?, ?)",
        (
            project_id,
            json.dumps(settings),
            json.dumps({str(r): w for r, w in result["weekly"].items()}),
            datetime.now().isoformat(timespec="seconds"),
        ),
    )
    return result


def reset(project_id):
    db.execute("DELETE FROM forecasts WHERE project_id = ?", (project_id,))


def reforecast_all():
    """Re-run every applied forecast with its saved settings."""
    changed = []
    for row in db.query("SELECT project_id FROM forecasts"):
        saved = saved_forecast(row["project_id"])
        before = sum(sum(w.values()) for w in saved["weekly"].values())
        try:
            after = sum(sum(w.values()) for w in apply(row["project_id"], saved["settings"])["weekly"].values())
        except ForecastError:
            continue
        if round(before, 1) != round(after, 1):
            changed.append(f"{row['project_id']}: {before:.1f} h to go → {after:.1f} h")
    if changed:
        return "Re-forecast: " + "; ".join(changed) + "."
    return "Re-forecast: no change." if db.query_one("SELECT 1 FROM forecasts") else None


sync.after_sync_hooks.insert(0, reforecast_all)


def remaining_demand(project_id, from_week=None):
    """
    {role_id: {week: hours}} still to do: the applied forecast, or else the
    baseline from the status week on (2.7: no baseline = left out).
    """
    saved = saved_forecast(project_id)
    if saved:
        return saved["weekly"]
    plan = baseline.get_baseline(project_id)
    if not plan:
        return {}
    start = from_week or compute(project_id)["status_week"]
    return {r: {w: h for w, h in weeks.items() if w >= start} for r, weeks in plan.items()}


def project_list_columns(project_id):
    """Actual start, forecast finish, FAC, variance, average and peak FTE (5.7)."""
    saved = saved_forecast(project_id)
    try:
        result = compute(project_id, saved["settings"] if saved else None)
    except ForecastError:
        return {}
    actual = actuals.project_actuals(project_id)
    weeks = sorted(w for weekly in actual.values() for w, h in weekly.items() if h)
    demand = remaining_demand(project_id, result["status_week"])
    weekly = defaultdict(float)
    for role_weeks in demand.values():
        for week, hours in role_weeks.items():
            if week >= result["status_week"]:
                weekly[week] += hours
    fte = [hours / FTE_HOURS for hours in weekly.values()]
    return {
        "actual_start": weeks[0] if weeks else None,
        "forecast_finish": result["finish_week"] if saved or result["has_baseline"] else None,
        "at_completion": result["totals"]["at_completion"],
        "variance": result["totals"]["variance"],
        "avg_fte": round(sum(fte) / len(fte), 2) if fte else 0,
        "peak_fte": round(max(fte), 2) if fte else 0,
        "forecast_applied": bool(saved),
    }


# --------------------------------------------------
# Steady staffing level (5.8), used by the staffing plan only
# --------------------------------------------------

def level(series, start_level, band=DEFAULT_BAND):
    """
    Smooth a weekly forecast into level steps: keep the level while the
    cumulative plan stays within ±band of the forecast's cumulative curve,
    and re-level to get back on the curve within the next 4 weeks. The total
    always equals the forecast total.
    """
    m = len(series)
    total = round(sum(series), 2)
    if m == 0 or total <= 0:
        return [0.0] * m

    target = []
    running = 0.0
    for hours in series:
        running += hours
        target.append(running)

    plan, cumulative = [], 0.0
    current_level = max(float(start_level or 0), 0.0)
    for i in range(m):
        left = total - cumulative
        if left <= 0.005:
            plan.append(0.0)
            continue
        if i == m - 1:
            hours = left
        else:
            projected = cumulative + current_level
            if abs(projected - target[i]) > band * max(target[i], 1e-9):
                j = min(i + LEVEL_CATCH_UP_WEEKS - 1, m - 1)
                current_level = max(0.0, (target[j] - cumulative) / (j - i + 1))
            hours = min(current_level, left)
        hours = round(hours, 2)
        plan.append(hours)
        cumulative += hours

    # Rounding: the last week with hours absorbs any cent left over
    gap = round(total - sum(plan), 2)
    if gap:
        last = max(i for i, h in enumerate(plan) if h or i == m - 1)
        plan[last] = round(plan[last] + gap, 2)
    return plan
