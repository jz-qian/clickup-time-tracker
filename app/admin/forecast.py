"""
Forecast overview: will the team have room for a new project?

Everything is worked out from how hours were spread over past projects.

  1. Past projects. Every ClickUp List whose hours have stopped (none for
     FINISHED_AFTER_WEEKS weeks) is a finished project. Its weekly hours make
     a shape: what share of its hours went into each part of its life. The
     typical project is the average of those shapes, with the average length
     and size. History projects set up in the Resource Library / Projects tabs
     (a project type's "use as history" projects) are used instead when there
     are any for that type.
  2. Current work ("before"). For each ClickUp List still getting hours:
       - a project set up with a baseline or an applied forecast (Projects &
         Baseline, Hours & Forecast tabs) uses those weekly hours;
       - otherwise its end is the last due date of its open ClickUp tasks (or
         the typical length), the typical shape says how much of the work
         should be done by now, so hours to go = hours so far ÷ share done −
         hours so far, spread over the weeks left along the same shape;
       - a List that has run past the typical length with no due dates ahead
         is ongoing work, at its average of the last RECENT_WEEKS weeks.
     Hours to go and the end date can both be typed over.
  3. New projects ("after"). Each possible project is spread over its weeks
     along the typical shape (of its type, when one is picked). Total hours
     and length default to the typical project's. Prospective projects with a
     baseline in Projects & Baseline can be ticked in too.
"""

from collections import defaultdict
from datetime import date

from app.admin.capacity import BILLABLE_TARGET, weekly_capacity
from app.planner import baseline, db
from app.planner import forecast as planner_forecast
from app.planner.sync import client_of, project_of
from app.planner.weeks import add_weeks, this_week, week_count, week_of

FINISHED_AFTER_WEEKS = 8
RECENT_WEEKS = 4
MIN_HISTORY_HOURS = 10
MIN_HISTORY_WEEKS = 2
# Below this share done, hours so far say too little; use the typical size
MIN_SHARE_DONE = 0.15
SHAPE_STEPS = 10
# A project running this many times the typical length is ongoing work
RETAINER_FACTOR = 2
DEFAULT_HORIZON_WEEKS = 26


class ForecastError(ValueError):
    pass


# --------------------------------------------------
# ClickUp Lists as weekly series
# --------------------------------------------------

def list_series():
    """{list_id: {name, client, weeks: {week: hours}, first, last, total}}"""
    lists = {}
    for row in db.query(
        "SELECT list_id, list_name, folder_id, folder_name, space_id, space_name, date, hours "
        "FROM entries WHERE list_id IS NOT NULL"
    ):
        item = lists.get(row["list_id"])
        if item is None:
            _, client = client_of(row)
            _, name = project_of(row)
            item = lists[row["list_id"]] = {"id": row["list_id"], "name": name, "client": client, "weeks": defaultdict(float)}
        item["weeks"][week_of(row["date"])] += row["hours"]

    for item in lists.values():
        weeks = sorted(w for w, h in item["weeks"].items() if h > 0)
        item["first"] = weeks[0] if weeks else None
        item["last"] = weeks[-1] if weeks else None
        item["total"] = sum(item["weeks"].values())
    return lists


def _series(item, first, last):
    return [item["weeks"].get(add_weeks(first, i), 0.0) for i in range(week_count(first, last))]


# --------------------------------------------------
# The typical past project
# --------------------------------------------------

def _shape(curve):
    """Share of hours in each tenth of a project's life."""
    return [round(baseline.curve_at(curve, (i + 1) / SHAPE_STEPS) - baseline.curve_at(curve, i / SHAPE_STEPS), 4)
            for i in range(SHAPE_STEPS)]


def history_profile(type_id=None, lists=None, week=None):
    """
    The typical past project: average shape (a cumulative curve from 0 to 1),
    length in weeks and total hours. None when there's no history at all.
    """
    if type_id is not None:
        ids = [p["id"] for p in baseline.history_projects(type_id=type_id)]
        profile = baseline.average_patterns(ids) if ids else None
        if profile:
            names = {p["id"]: p["name"] for p in db.query("SELECT id, name FROM projects")}
            return {
                "source": "type",
                "count": profile["count"],
                "avg_weeks": round(profile["avg_weeks"], 1),
                "avg_hours": round(profile["avg_hours"], 1),
                "curve": profile["curve"],
                "shape": _shape(profile["curve"]),
                "projects": [names.get(pid, pid) for pid in profile["project_ids"]],
            }

    lists = list_series() if lists is None else lists
    cutoff = add_weeks(week or this_week(), -FINISHED_AFTER_WEEKS)
    finished = [
        item for item in lists.values()
        if item["last"] and item["last"] < cutoff
        and item["total"] >= MIN_HISTORY_HOURS
        and week_count(item["first"], item["last"]) >= MIN_HISTORY_WEEKS
    ]
    if not finished:
        return None

    curves = [baseline.curve_from_weeks(_series(item, item["first"], item["last"])) for item in finished]
    curve = [sum(c[i] for c in curves) / len(curves) for i in range(baseline.CURVE_POINTS)]
    return {
        "source": "clickup",
        "count": len(finished),
        "avg_weeks": round(sum(week_count(i["first"], i["last"]) for i in finished) / len(finished), 1),
        "avg_hours": round(sum(i["total"] for i in finished) / len(finished), 1),
        "curve": curve,
        "shape": _shape(curve),
        "projects": sorted(i["name"] for i in finished),
    }


def spread_along(total, curve, weeks, skip=0):
    """
    `total` hours over `weeks` weeks along a cumulative curve. With `skip`,
    only weeks skip..weeks-1 get hours (the rest of a project already under
    way), in the proportions the curve gives those weeks.
    """
    if weeks <= 0 or total <= 0:
        return []
    if curve is None:
        left = weeks - skip
        return [round(total / left, 2)] * left if left > 0 else []
    weights = [baseline.curve_at(curve, (i + 1) / weeks) - baseline.curve_at(curve, i / weeks) for i in range(skip, weeks)]
    whole = sum(weights)
    if whole <= 0:
        return [round(total / len(weights), 2)] * len(weights) if weights else []
    return [round(total * w / whole, 2) for w in weights]


# --------------------------------------------------
# Current work
# --------------------------------------------------

def _planner_projects_by_list():
    return {p["clickup_list_id"]: p for p in db.query("SELECT * FROM projects WHERE clickup_list_id IS NOT NULL")}


def _planner_weekly(project_id, start):
    """Weekly hours still to do from a planner baseline or applied forecast."""
    demand = planner_forecast.remaining_demand(project_id, start)
    weekly = defaultdict(float)
    for weeks in demand.values():
        for week, hours in weeks.items():
            if week >= start:
                weekly[week] += hours
    return dict(weekly)


def current_work(start=None, lists=None, profile=None):
    """Every current project with how it's forecast and its weekly hours to go."""
    start = start or this_week()
    lists = list_series() if lists is None else lists
    profile = history_profile(lists=lists, week=start) if profile is None else profile
    planner_by_list = _planner_projects_by_list()
    plans = {row["list_id"]: row for row in db.query("SELECT * FROM project_plans")}
    today = date.today().isoformat()

    due = {}
    for row in db.query(
        "SELECT list_id, MAX(due_date) AS due FROM tasks WHERE closed = 0 AND due_date IS NOT NULL GROUP BY list_id"
    ):
        if row["due"] >= today:
            due[row["list_id"]] = row["due"]

    active_after = add_weeks(start, -FINISHED_AFTER_WEEKS)
    projects = []
    for item in lists.values():
        planner_project = planner_by_list.get(item["id"])
        if planner_project and planner_project["status"] == "completed":
            continue
        recent = sum(item["weeks"].get(add_weeks(start, -i), 0) for i in range(1, RECENT_WEEKS + 1)) / RECENT_WEEKS
        base = {
            "id": item["id"],
            "name": item["name"],
            "client": item["client"],
            "hours_so_far": round(item["total"], 1),
            "recent_weekly_hours": round(recent, 1),
            "planner_project_id": planner_project["id"] if planner_project else None,
        }

        # 1. A project set up in the planner with a baseline or forecast
        if planner_project and planner_project["status"] == "existing":
            weekly = _planner_weekly(planner_project["id"], start)
            if weekly:
                applied = planner_forecast.saved_forecast(planner_project["id"]) is not None
                projects.append({
                    **base,
                    "method": "forecast" if applied else "baseline",
                    "hours_to_go": round(sum(weekly.values()), 1),
                    "end_date": max(weekly),
                    "auto_end_date": max(weekly),
                    "hours_to_go_changed": False,
                    "end_date_changed": False,
                    "weekly": weekly,
                })
                continue

        if not item["last"] or item["last"] < active_after:
            continue

        # 2. Worked out from past projects
        plan = plans.get(item["id"]) or {}
        end = plan.get("end_date") or due.get(item["id"])
        elapsed = week_count(item["first"], add_weeks(start, -1)) if item["first"] < start else 0
        typical_weeks = round(profile["avg_weeks"]) if profile else None
        length = week_count(item["first"], end) if end else typical_weeks
        typed_to_go = plan.get("hours_to_go")

        # Ongoing work: past the typical length with nothing due, or running
        # far longer than any typical project (a retainer). It carries on at
        # its recent rate, until its end date if it has one.
        retainer = typical_weeks and elapsed >= RETAINER_FACTOR * typical_weeks and not plan.get("end_date")
        if typed_to_go is None and (length is None or retainer or (not end and elapsed >= length)):
            projects.append({
                **base,
                "method": "ongoing" if profile else "recent",
                "hours_to_go": None,
                "end_date": end,
                "auto_end_date": due.get(item["id"]),
                "hours_to_go_changed": False,
                "end_date_changed": bool(plan.get("end_date")),
                "weekly_rate": round(recent, 1),
            })
            continue

        length = max(length, elapsed + 1)
        share_done = baseline.curve_at(profile["curve"], elapsed / length) if profile else elapsed / length
        if share_done >= MIN_SHARE_DONE:
            expected_total = item["total"] / share_done
        else:
            expected_total = max(item["total"], (profile["avg_hours"] * length / profile["avg_weeks"]) if profile else recent * length)
        to_go = max(expected_total - item["total"], 0) if typed_to_go is None else typed_to_go
        series = spread_along(to_go, profile["curve"] if profile else None, length, skip=elapsed)
        first_left = add_weeks(item["first"], elapsed)
        weekly = {add_weeks(first_left, i): h for i, h in enumerate(series) if h}
        # Weeks already past (e.g. a late first week) roll into this week
        weekly_now = defaultdict(float)
        for week, hours in weekly.items():
            weekly_now[max(week, start)] += hours

        projects.append({
            **base,
            "method": "pattern" if profile else "even",
            "share_done": round(share_done, 3),
            "hours_to_go": round(to_go, 1),
            "end_date": end or add_weeks(item["first"], length - 1),
            "auto_end_date": due.get(item["id"]),
            "hours_to_go_changed": typed_to_go is not None,
            "end_date_changed": bool(plan.get("end_date")),
            "weekly": dict(weekly_now),
        })

    projects.sort(key=lambda p: -(p.get("hours_to_go") or p.get("weekly_rate", 0) * 10))
    return projects


# --------------------------------------------------
# New projects
# --------------------------------------------------

def quick_prospects():
    types = {t["id"]: t["name"] for t in db.query("SELECT id, name FROM types")}
    return [
        {**row, "kind": "quick", "included": bool(row["included"]), "type": types.get(row["type_id"])}
        for row in db.query("SELECT * FROM prospects ORDER BY start_date, id")
    ]


def planner_prospects(start):
    """Prospective projects from Projects & Baseline that have a baseline."""
    picked = set(included_planner_ids())
    result = []
    for project in db.query("SELECT * FROM projects WHERE status = 'prospective' ORDER BY id"):
        weekly = _planner_weekly(project["id"], start) if baseline.get_baseline(project["id"]) else {}
        if not weekly:
            continue
        result.append({
            "id": project["id"],
            "kind": "planner",
            "name": project["name"],
            "total_hours": round(sum(weekly.values()), 1),
            "start_date": min(weekly),
            "weeks": week_count(min(weekly), max(weekly)),
            "included": project["id"] in picked,
            "weekly": weekly,
        })
    return result


def _prospect_weekly(prospect, profiles):
    profile = profiles.get(prospect["type_id"]) or profiles.get(None)
    series = spread_along(prospect["total_hours"], profile["curve"] if profile else None, prospect["weeks"])
    first = week_of(prospect["start_date"])
    return {add_weeks(first, i): h for i, h in enumerate(series) if h}


# --------------------------------------------------
# The overview
# --------------------------------------------------

def forecast(horizon_weeks=DEFAULT_HORIZON_WEEKS):
    if not 1 <= horizon_weeks <= 104:
        raise ForecastError("Pick between 1 and 104 weeks.")

    start = this_week()
    weeks = [add_weeks(start, i) for i in range(horizon_weeks)]
    capacity = weekly_capacity()
    lists = list_series()
    overall = history_profile(lists=lists, week=start)

    profiles = {None: overall}
    type_profiles = {}
    for kind in db.query("SELECT id, name FROM types ORDER BY name"):
        typed = history_profile(type_id=kind["id"], lists=lists, week=start)
        if typed and typed["source"] == "type":
            profiles[kind["id"]] = typed
        type_profiles[kind["id"]] = {"name": kind["name"], **_profile_summary(profiles.get(kind["id"]) or overall)}

    projects = current_work(start, lists, overall)
    for project in projects:
        weekly = project.pop("weekly", None)
        if weekly is None:
            rate = project.get("weekly_rate", 0)
            end = project["end_date"] and week_of(project["end_date"])
            weekly = {w: rate for w in weeks if not end or w <= end}
        project["by_week"] = [round(weekly.get(w, 0), 1) for w in weeks]

    prospects = []
    for prospect in quick_prospects():
        weekly = _prospect_weekly(prospect, profiles)
        prospects.append({**prospect, "by_week": [round(weekly.get(w, 0), 1) for w in weeks]})
    for prospect in planner_prospects(start):
        weekly = prospect.pop("weekly")
        prospects.append({**prospect, "by_week": [round(weekly.get(w, 0), 1) for w in weeks]})

    before = [round(sum(p["by_week"][i] for p in projects), 1) for i in range(len(weeks))]
    added = [sum(p["by_week"][i] for p in prospects if p["included"]) for i in range(len(weeks))]
    after = [round(b + a, 1) for b, a in zip(before, added)]

    return {
        "weeks": weeks,
        "capacity": capacity,
        "billable_target_ratio": BILLABLE_TARGET,
        "recent_weeks": RECENT_WEEKS,
        "finished_after_weeks": FINISHED_AFTER_WEEKS,
        "history": {**_profile_summary(overall), "projects": overall["projects"] if overall else []},
        "type_profiles": type_profiles,
        "before": before,
        "after": after,
        "projects": projects,
        "prospects": prospects,
        "summary": {"before": _summary(before, weeks, capacity), "after": _summary(after, weeks, capacity)},
    }


def _profile_summary(profile):
    if not profile:
        return {"count": 0, "avg_weeks": None, "avg_hours": None, "shape": None, "source": None}
    return {key: profile[key] for key in ("count", "avg_weeks", "avg_hours", "shape", "source")}


def _summary(load, weeks, capacity):
    if not capacity or not load:
        return {"peak_hours": round(max(load, default=0), 1), "peak_ratio": None, "peak_week": None,
                "weeks_over_capacity": 0, "first_week_over": None}
    ratios = [hours / capacity for hours in load]
    peak = max(range(len(load)), key=lambda i: ratios[i])
    over = [weeks[i] for i, r in enumerate(ratios) if r > 1]
    return {
        "peak_hours": round(load[peak], 1),
        "peak_ratio": round(ratios[peak], 3),
        "peak_week": weeks[peak],
        "weeks_over_capacity": len(over),
        "first_week_over": over[0] if over else None,
    }


# --------------------------------------------------
# Changes
# --------------------------------------------------

def set_project_plan(list_id, hours_to_go=None, end_date=None):
    """Override a List's hours to go or end date; None means worked out."""
    if hours_to_go is not None and hours_to_go < 0:
        raise ForecastError("Hours to go can't be negative.")
    if hours_to_go is None and end_date is None:
        db.execute("DELETE FROM project_plans WHERE list_id = ?", (list_id,))
        return
    db.execute(
        "INSERT INTO project_plans (list_id, hours_to_go, end_date) VALUES (?, ?, ?) "
        "ON CONFLICT(list_id) DO UPDATE SET hours_to_go = excluded.hours_to_go, end_date = excluded.end_date",
        (list_id, hours_to_go, end_date),
    )


def _prospect_values(name, total_hours, start_date, weeks, type_id):
    name = (name or "").strip()
    if not name:
        raise ForecastError("Give the project a name.")
    if total_hours is None or total_hours <= 0:
        raise ForecastError("Total hours must be more than 0.")
    if weeks is None or weeks < 1:
        raise ForecastError("It must run for at least 1 week.")
    try:
        date.fromisoformat(start_date)
    except (TypeError, ValueError):
        raise ForecastError("Pick a start date.")
    if type_id is not None and not db.query_one("SELECT 1 FROM types WHERE id = ?", (type_id,)):
        raise ForecastError("Unknown project type.")
    return name, type_id, total_hours, start_date, weeks


def add_prospect(name, total_hours, start_date, weeks, type_id=None, included=True):
    values = _prospect_values(name, total_hours, start_date, weeks, type_id)
    return db.execute(
        "INSERT INTO prospects (name, type_id, total_hours, start_date, weeks, included) VALUES (?, ?, ?, ?, ?, ?)",
        (*values, int(included)),
    )


def update_prospect(prospect_id, name, total_hours, start_date, weeks, type_id, included):
    values = _prospect_values(name, total_hours, start_date, weeks, type_id)
    db.execute(
        "UPDATE prospects SET name = ?, type_id = ?, total_hours = ?, start_date = ?, weeks = ?, included = ? WHERE id = ?",
        (*values, int(included), prospect_id),
    )


def delete_prospect(prospect_id):
    db.execute("DELETE FROM prospects WHERE id = ?", (prospect_id,))


# Ticked prospective projects from Projects & Baseline. Kept under the
# setting the old Staffing Plan used, so earlier ticks carry over.
_PICKED_SETTING = "staffing_settings"


def included_planner_ids():
    return list((db.get_setting(_PICKED_SETTING, {}) or {}).get("prospective_ids") or [])


def include_planner_prospect(project_id, included):
    """Tick a Projects & Baseline prospective project in or out."""
    picked = [pid for pid in included_planner_ids() if pid != project_id]
    if included:
        picked.append(project_id)
    stored = db.get_setting(_PICKED_SETTING, {}) or {}
    db.set_setting(_PICKED_SETTING, {**stored, "prospective_ids": picked})

