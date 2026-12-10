"""
Baselines learned from past ClickUp projects (spec Step 2).

A baseline is planned hours per role per week. It's built from the shape of
past projects of the same type (or projects picked by hand, or the same
client's past campaigns), from standard curves per role, or from a typed
spreadsheet.
"""

from collections import defaultdict
from functools import lru_cache

from app.planner import actuals, db
from app.planner.weeks import add_weeks, to_date, week_count, week_of

CURVE_POINTS = 200
MIN_TYPE_PROJECTS = 2

# Beta curve parameters (a, b) for the standard shapes (2.5)
SHAPES = {
    "s_curve": ("S-curve (bell)", 2.2, 2.2),
    "front": ("Front-loaded", 1.8, 3.2),
    "back": ("Back-loaded", 3.2, 1.8),
    "flat": ("Flat with ramps", 1.25, 1.25),
}


# --------------------------------------------------
# Cumulative curves
# --------------------------------------------------

def curve_from_weeks(weekly):
    """
    Cumulative curve (0 to 1) of a list of weekly hours, at CURVE_POINTS evenly
    spaced points of the duration (2.1, step 3).
    """
    n = len(weekly)
    total = sum(weekly)
    if n == 0 or total <= 0:
        return [i / (CURVE_POINTS - 1) for i in range(CURVE_POINTS)]

    boundaries = [0.0]
    for hours in weekly:
        boundaries.append(boundaries[-1] + max(hours, 0))
    boundaries = [value / boundaries[-1] for value in boundaries]

    curve = []
    for i in range(CURVE_POINTS):
        position = i / (CURVE_POINTS - 1) * n
        k = min(int(position), n - 1)
        curve.append(boundaries[k] + (position - k) * (boundaries[k + 1] - boundaries[k]))
    return curve


def curve_at(curve, x):
    """Linear interpolation of a stored curve at x in [0, 1]."""
    x = min(max(x, 0.0), 1.0)
    position = x * (len(curve) - 1)
    k = min(int(position), len(curve) - 2)
    return curve[k] + (position - k) * (curve[k + 1] - curve[k])


def spread(total, curve, n):
    """hours in week i = total × [C((i+1)/n) − C(i/n)] (2.3), rounded to 2 decimals."""
    if n <= 0:
        return []
    return [round(total * (curve_at(curve, (i + 1) / n) - curve_at(curve, i / n)), 2) for i in range(n)]


@lru_cache(maxsize=None)
def shape_curve(shape):
    """Regularized incomplete beta function I_x(a, b), by numeric integration."""
    _, a, b = SHAPES[shape]
    steps = 4000
    density = [((i + 0.5) / steps) ** (a - 1) * (1 - (i + 0.5) / steps) ** (b - 1) for i in range(steps)]
    cumulative = [0.0]
    for value in density:
        cumulative.append(cumulative[-1] + value)
    total = cumulative[-1]
    return tuple(
        cumulative[round(i / (CURVE_POINTS - 1) * steps)] / total for i in range(CURVE_POINTS)
    )


# --------------------------------------------------
# Patterns from past projects (2.1) and type averages (2.2)
# --------------------------------------------------

def history_projects(type_id=None, client_id=None):
    sql = "SELECT * FROM projects WHERE status = 'completed' AND use_as_history = 1"
    params = []
    if type_id is not None:
        sql += " AND type_id = ?"
        params.append(type_id)
    if client_id is not None:
        sql += " AND client_id = ?"
        params.append(client_id)
    return db.query(sql + " ORDER BY id", params)


def project_pattern(project_id):
    """Weekly hours by role from actuals, as shares and cumulative curves."""
    # Unassigned hours can't be planned, so shares are of hours with a role
    by_role = {r: w for r, w in actuals.project_actuals(project_id).items() if r is not None}
    weeks = sorted({week for weeks in by_role.values() for week, hours in weeks.items() if hours})
    if not weeks:
        return None

    first, last = weeks[0], weeks[-1]
    n = week_count(first, last)
    all_weeks = [add_weeks(first, i) for i in range(n)]
    totals = [sum(by_role[role].get(week, 0) for role in by_role) for week in all_weeks]
    total = sum(totals)
    if total <= 0:
        return None

    roles = {}
    for role_id, weekly in by_role.items():
        series = [weekly.get(week, 0) for week in all_weeks]
        role_total = sum(series)
        if role_total > 0:
            roles[role_id] = {"share": role_total / total, "curve": curve_from_weeks(series), "hours": role_total}

    return {"project_id": project_id, "weeks": n, "total": total, "curve": curve_from_weeks(totals), "roles": roles}


def average_patterns(project_ids):
    """Average the patterns of several past projects (2.2)."""
    patterns = [p for p in (project_pattern(pid) for pid in project_ids) if p]
    if not patterns:
        return None

    role_ids = sorted({role for p in patterns for role in p["roles"]}, key=lambda r: (r is None, r))
    roles = {}
    for role_id in role_ids:
        with_role = [p["roles"][role_id] for p in patterns if role_id in p["roles"]]
        share = sum(p["roles"][role_id]["share"] if role_id in p["roles"] else 0 for p in patterns) / len(patterns)
        curve = [sum(r["curve"][i] for r in with_role) / len(with_role) for i in range(CURVE_POINTS)]
        roles[role_id] = {"share": share, "curve": curve}

    return {
        "project_ids": [p["project_id"] for p in patterns],
        "count": len(patterns),
        "avg_weeks": sum(p["weeks"] for p in patterns) / len(patterns),
        "avg_hours": sum(p["total"] for p in patterns) / len(patterns),
        "curve": [sum(p["curve"][i] for p in patterns) / len(patterns) for i in range(CURVE_POINTS)],
        "roles": roles,
    }


def type_summaries():
    """Each type with how many history projects it's built from (2.2)."""
    names = {r["id"]: r["name"] for r in db.query("SELECT id, name FROM roles")}
    summaries = []
    for type_row in db.query("SELECT * FROM types ORDER BY name"):
        projects = history_projects(type_id=type_row["id"])
        profile = average_patterns([p["id"] for p in projects])
        summaries.append({
            **type_row,
            "history_count": profile["count"] if profile else 0,
            "warning": (
                "Built from only one project." if profile and profile["count"] == 1
                else None if profile else "No completed history projects yet."
            ),
            "avg_weeks": round(profile["avg_weeks"], 1) if profile else None,
            "avg_hours": round(profile["avg_hours"], 1) if profile else None,
            "role_shares": [
                {"role_id": role_id, "role": names.get(role_id, actuals.UNASSIGNED), "share": round(r["share"], 4)}
                for role_id, r in (profile["roles"].items() if profile else [])
            ],
        })
    return summaries


def sources_for(project):
    """Which history to offer for a project's baseline (2.0, 2.3, 2.5)."""
    by_type = history_projects(type_id=project["type_id"]) if project["type_id"] else []
    by_client = [p for p in history_projects(client_id=project["client_id"]) if p["id"] != project["id"]]
    recommended = "type" if len(by_type) >= MIN_TYPE_PROJECTS else "client" if by_client else "roles"
    return {
        "type_projects": by_type,
        "client_projects": by_client,
        "all_history": history_projects(),
        "recommended": recommended,
        "shapes": [{"id": key, "name": value[0], "a": value[1], "b": value[2]} for key, value in SHAPES.items()],
    }


# --------------------------------------------------
# Building a baseline (2.3, 2.5)
# --------------------------------------------------

class BaselineError(ValueError):
    pass


def build_from_history(project_ids, start, finish, total_hours=None):
    profile = average_patterns(project_ids)
    if not profile:
        raise BaselineError("None of those projects has any actual hours to learn from.")

    n = week_count(start, finish)
    if total_hours in (None, ""):
        total_hours = profile["avg_hours"] * n / profile["avg_weeks"]
    first = week_of(start)

    plan = {}
    for role_id, role in profile["roles"].items():
        weekly = spread(float(total_hours) * role["share"], role["curve"], n)
        plan[role_id] = {add_weeks(first, i): hours for i, hours in enumerate(weekly) if hours}
    return plan, {"from_projects": profile["project_ids"], "total_hours": round(float(total_hours), 2), "weeks": n}


def build_from_roles(rows):
    """'Estimate by role': one row per role phase with start, end, hours, shape."""
    plan = defaultdict(lambda: defaultdict(float))
    for row in rows:
        if row.get("shape") not in SHAPES:
            raise BaselineError(f"Unknown shape {row.get('shape')!r}.")
        if to_date(row["end"]) < to_date(row["start"]):
            raise BaselineError("A row ends before it starts.")
        n = week_count(row["start"], row["end"])
        first = week_of(row["start"])
        for i, hours in enumerate(spread(float(row["hours"]), shape_curve(row["shape"]), n)):
            plan[int(row["role_id"])][add_weeks(first, i)] += hours
    return {role: {week: round(h, 2) for week, h in weeks.items() if h} for role, weeks in plan.items()}, {}


def build_from_table(rows):
    """A spreadsheet of Role, Week, Hours rows; roles matched by name or code."""
    roles = db.query("SELECT id, name, code FROM roles")
    by_key = {r["name"].lower(): r["id"] for r in roles}
    by_key.update({r["code"].lower(): r["id"] for r in roles if r["code"]})

    plan = defaultdict(lambda: defaultdict(float))
    unknown = set()
    for row in rows:
        role_id = by_key.get(str(row.get("role", "")).strip().lower())
        if role_id is None:
            unknown.add(str(row.get("role")))
            continue
        plan[role_id][week_of(row["week"])] += float(row["hours"] or 0)
    if unknown:
        raise BaselineError(f"Unknown roles: {', '.join(sorted(unknown))}.")
    return {role: {week: round(h, 2) for week, h in weeks.items()} for role, weeks in plan.items()}, {}


def build(project, source):
    kind = source.get("kind")
    start = source.get("start") or project["start_date"]
    finish = source.get("finish") or project["finish_date"]

    if kind in ("type", "client", "projects"):
        if not start or not finish:
            raise BaselineError("Set the project's start and planned finish first.")
        if to_date(finish) < to_date(start):
            raise BaselineError("The finish is before the start.")
        if kind == "type":
            ids = [p["id"] for p in history_projects(type_id=source.get("type_id") or project["type_id"])]
        elif kind == "client":
            ids = [p["id"] for p in history_projects(client_id=project["client_id"]) if p["id"] != project["id"]]
        else:
            ids = source.get("project_ids") or []
        if not ids:
            raise BaselineError("There are no history projects for that source.")
        return build_from_history(ids, start, finish, source.get("total_hours"))
    if kind == "roles":
        return build_from_roles(source.get("rows") or [])
    if kind == "table":
        return build_from_table(source.get("rows") or [])
    raise BaselineError("Pick a baseline source.")


# --------------------------------------------------
# Stored baselines
# --------------------------------------------------

def get_baseline(project_id):
    plan = defaultdict(dict)
    for row in db.query("SELECT * FROM baselines WHERE project_id = ?", (project_id,)):
        plan[row["role_id"]][row["week"]] = row["hours"]
    return dict(plan)


def role_totals(plan):
    return {role_id: round(sum(weeks.values()), 2) for role_id, weeks in plan.items()}


def weekly_totals(plan):
    totals = defaultdict(float)
    for weeks in plan.values():
        for week, hours in weeks.items():
            totals[week] += hours
    return {week: round(totals[week], 2) for week in sorted(totals)}


def preview(project_id, new_plan):
    """Hours by role, current vs new, and both weekly totals (2.4)."""
    current = get_baseline(project_id)
    roles = sorted(set(current) | set(new_plan), key=lambda r: (r is None, r))
    current_totals, new_totals = role_totals(current), role_totals(new_plan)
    return {
        "roles": [
            {"role_id": r, "current": current_totals.get(r, 0), "new": new_totals.get(r, 0)}
            for r in roles
        ],
        "current_weekly": weekly_totals(current),
        "new_weekly": weekly_totals(new_plan),
        "plan": {str(r): weeks for r, weeks in new_plan.items()},
    }


def save(project_id, plan, mode="all"):
    """Replace the whole baseline, or only the roles in the new plan (2.4)."""
    with db.transaction() as connection:
        if mode == "roles":
            for role_id in plan:
                connection.execute(
                    "DELETE FROM baselines WHERE project_id = ? AND role_id = ?", (project_id, role_id)
                )
        else:
            connection.execute("DELETE FROM baselines WHERE project_id = ?", (project_id,))
        connection.executemany(
            "INSERT INTO baselines (project_id, role_id, week, hours) VALUES (?, ?, ?, ?) "
            "ON CONFLICT (project_id, role_id, week) DO UPDATE SET hours = excluded.hours",
            [
                (project_id, int(role_id), week, float(hours))
                for role_id, weeks in plan.items()
                for week, hours in weeks.items()
                if hours
            ],
        )


def set_week(project_id, role_id, week, hours):
    week = week_of(week)
    with db.transaction() as connection:
        if hours:
            connection.execute(
                "INSERT INTO baselines (project_id, role_id, week, hours) VALUES (?, ?, ?, ?) "
            "ON CONFLICT (project_id, role_id, week) DO UPDATE SET hours = excluded.hours",
                (project_id, role_id, week, round(float(hours), 2)),
            )
        else:
            connection.execute(
                "DELETE FROM baselines WHERE project_id = ? AND role_id = ? AND week = ?",
                (project_id, role_id, week),
            )


def set_role_total(project_id, role_id, total):
    """Scale one role's weeks to a new total, keeping its shape."""
    weeks = get_baseline(project_id).get(role_id)
    if not weeks:
        raise BaselineError("That role has no baseline weeks to scale.")
    _scale(project_id, {role_id: weeks}, float(total) / sum(weeks.values()))


def scale_to_total(project_id, total):
    """Scale the whole baseline to a new total, keeping shape, dates and split (2.6)."""
    plan = get_baseline(project_id)
    current = sum(sum(weeks.values()) for weeks in plan.values())
    if current <= 0:
        raise BaselineError("The project has no baseline to scale.")
    _scale(project_id, plan, float(total) / current)


def _scale(project_id, plan, factor):
    with db.transaction() as connection:
        connection.executemany(
            "UPDATE baselines SET hours = ? WHERE project_id = ? AND role_id = ? AND week = ?",
            [
                (round(hours * factor, 2), project_id, role_id, week)
                for role_id, weeks in plan.items()
                for week, hours in weeks.items()
            ],
        )
