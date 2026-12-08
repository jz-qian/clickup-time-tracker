"""
People staffing plan (spec Step 6), rule-based.

Puts named people on each project week by week to cover forecast demand,
and shows what can't be covered. The same inputs always give the same plan.

Rules, in order (6.3):
  1. Hard limits: max hours, a person's own hours per week, max projects
     per week; inactive / on-leave people get nothing, even typed cells.
  2. Existing team first, starting at their latest weekly hours. If demand
     drops, cut the person with the fewest hours first; if it rises, fill
     the person with the most hours up to full time first.
  3. Fill the rest, preferring: already on this project this week; worked
     on it before; their home project; core before non-core; fully free over
     splitting a busy person; free for longer.
  4. "Also can do" roles only after that role's own people are busy.
  5. Hold people through short gaps ("standby").
  6. Skip slivers below the smallest weekly assignment.
"""

from collections import defaultdict
from datetime import datetime
import json
import math

from app.planner import actuals, db, forecast, sync
from app.planner.weeks import add_weeks, this_week, week_count

INACTIVE = ("Inactive", "On leave")
MAX_WEEKS = 104
ACTUAL_WEEKS_SHOWN = 4
FREE_SOON_WEEKS = 4

DEFAULT_SETTINGS = {
    "max_hours": 40,
    "max_projects": 2,
    "gap_weeks": 2,
    "min_assignment": 4,
    "shortage_fte": 0.5,
    "use_also_roles": True,
    "band": 0.20,
    "prospective_ids": [],
}


def settings():
    return {**DEFAULT_SETTINGS, **(db.get_setting("staffing_settings", {}) or {})}


def save_settings(values):
    merged = {**settings(), **{k: v for k, v in values.items() if k in DEFAULT_SETTINGS}}
    db.set_setting("staffing_settings", merged)
    return merged


# --------------------------------------------------
# Stored plans
# --------------------------------------------------

def load_plan(kind):
    row = db.query_one("SELECT * FROM staffing_plans WHERE kind = ?", (kind,))
    return json.loads(row["payload"]) if row else None


def store_plan(kind, payload):
    db.execute(
        "INSERT OR REPLACE INTO staffing_plans (kind, saved_at, payload) VALUES (?, ?, ?)",
        (kind, payload.get("saved_at") or payload.get("created_at"), json.dumps(payload)),
    )


def save_working_as_plan():
    working = load_plan("working")
    if not working:
        raise ValueError("Run the allocation first.")
    saved = {**working, "saved_at": datetime.now().isoformat(timespec="seconds")}
    store_plan("saved", saved)
    return saved


def _cell_key(cell):
    return (cell["person_id"], cell["project_id"], cell["role_id"], cell["week"])


def manual_cells(plan):
    return [c for c in (plan or {}).get("cells", []) if c.get("manual")]


# --------------------------------------------------
# Inputs
# --------------------------------------------------

def _demand(config, plan_start):
    """Levelled demand per project × role × week, from the plan start on (6.2)."""
    projects = db.query("SELECT * FROM projects ORDER BY id")
    picked = set(config["prospective_ids"] or [])
    rows = actuals.actual_rows()

    demand = {}
    for project in projects:
        if project["status"] == "completed":
            continue
        if project["status"] == "prospective" and project["id"] not in picked:
            continue
        remaining = forecast.remaining_demand(project["id"], plan_start)
        if not remaining:
            continue

        project_rows = [r for r in rows if r["project_id"] == project["id"]]
        last_week = max((r["week"] for r in project_rows if r["total_hours"]), default=None)

        for role_id, weeks in remaining.items():
            weeks = {w: h for w, h in weeks.items() if w >= plan_start and h}
            if not weeks or role_id is None:
                continue
            last = max(weeks)
            span = [add_weeks(plan_start, i) for i in range(min(week_count(plan_start, last), MAX_WEEKS))]
            start_level = sum(
                r["total_hours"] for r in project_rows if r["week"] == last_week and r["role_id"] == role_id
            )
            levelled = forecast.level([weeks.get(w, 0) for w in span], start_level, config["band"])
            demand[(project["id"], role_id)] = {w: h for w, h in zip(span, levelled) if h}
    return demand, {p["id"]: p for p in projects}


def _people():
    look = actuals.lookups()
    return look["people"], look["roles"]


def _capacity(person, config):
    if person["status"] in INACTIVE:
        return 0.0
    return float(min(config["max_hours"], person["hours_per_week"] or 40))


# --------------------------------------------------
# Allocation (6.3)
# --------------------------------------------------

def allocate(reference=None, manual=None, config=None):
    """
    Build a plan. `reference` (a saved plan) makes it a minimum-change re-run:
    hours that still fit stay where they are and only the difference moves.
    `manual` cells (typed by hand) stay fixed.
    """
    config = config or settings()
    plan_start = this_week()
    demand, projects = _demand(config, plan_start)
    people, roles = _people()

    weeks = sorted({w for weekly in demand.values() for w in weekly})
    if weeks:
        weeks = [add_weeks(plan_start, i) for i in range(week_count(plan_start, weeks[-1]))]

    rows = actuals.actual_rows()
    worked_before = {(r["person_id"], r["project_id"]) for r in rows if r["project_id"] and r["total_hours"]}
    last_team = defaultdict(dict)  # (project, role) -> {person: hours} in its last actual week
    last_week = {}
    for r in rows:
        if r["project_id"] and r["total_hours"]:
            last_week[r["project_id"]] = max(last_week.get(r["project_id"], ""), r["week"])
    for r in rows:
        if r["project_id"] and r["week"] == last_week.get(r["project_id"]) and r["total_hours"] and r["person_id"] in people:
            key = (r["project_id"], r["role_id"])
            last_team[key][r["person_id"]] = last_team[key].get(r["person_id"], 0) + r["total_hours"]

    capacity = {pid: _capacity(p, config) for pid, p in people.items()}
    used = defaultdict(float)            # (person, week) -> hours
    on_projects = defaultdict(set)        # (person, week) -> project ids
    cells = {}                            # (person, project, role, week) -> cell

    def free(pid, week):
        return max(capacity[pid] - used[(pid, week)], 0.0)

    def can_join(pid, project_id, week):
        projects_now = on_projects[(pid, week)]
        return project_id in projects_now or len(projects_now) < config["max_projects"]

    def place(pid, project_id, role_id, week, hours, manual_cell=False):
        if hours <= 0:
            return
        key = (pid, project_id, role_id, week)
        cell = cells.setdefault(key, {
            "person_id": pid, "project_id": project_id, "role_id": role_id, "week": week,
            "hours": 0.0, "manual": manual_cell, "standby": False,
        })
        cell["hours"] = round(cell["hours"] + hours, 2)
        used[(pid, week)] += hours
        on_projects[(pid, week)].add(project_id)

    # Hand-typed cells first: they come off the demand and the person's time
    demand_left = {key: dict(weekly) for key, weekly in demand.items()}
    week_set = set(weeks)
    typed = set()  # (person, project, role, week) cells the rules must not touch
    for cell in manual or []:
        pid = cell["person_id"]
        if pid not in people or cell["week"] not in week_set or capacity[pid] <= 0:
            continue
        place(pid, cell["project_id"], cell["role_id"], cell["week"], float(cell["hours"]), manual_cell=True)
        typed.add((pid, cell["project_id"], cell["role_id"], cell["week"]))
        key = (cell["project_id"], cell["role_id"])
        if key in demand_left:
            demand_left[key][cell["week"]] = max(demand_left[key].get(cell["week"], 0) - float(cell["hours"]), 0)

    reference_hours = defaultdict(dict)  # (project, role, week) -> {person: hours}
    for cell in (reference or {}).get("cells", []):
        if not cell.get("manual") and not cell.get("standby"):
            reference_hours[(cell["project_id"], cell["role_id"], cell["week"])][cell["person_id"]] = cell["hours"]

    takeovers = db.query("SELECT * FROM takeovers ORDER BY id")

    # Existing projects before prospective ones; then project id, role code
    def order(key):
        project = projects[key[0]]
        role = roles.get(key[1]) or {}
        return (project["status"] == "prospective", key[0], role.get("code") or "~", role.get("name") or "")

    keys = sorted(demand_left, key=order)
    previous = {key: dict(last_team.get(key, {})) for key in keys}

    def free_weeks_ahead(pid, week_index):
        count = 0
        for week in weeks[week_index:]:
            if capacity[pid] <= 0 or used[(pid, week)] > 0:
                break
            count += 1
        return count

    for week_index, week in enumerate(weeks):
        for key in keys:
            project_id, role_id = key
            need = round(demand_left[key].get(week, 0), 2)
            excluded = set()
            preferred = {}
            for t in takeovers:
                if t["project_id"] == project_id and t["role_id"] == role_id and t["week_from"] <= week:
                    excluded.add(t["from_person"])
                    preferred[t["to_person"]] = t["from_person"]

            # Start from the reference plan (minimum changes) or last week's team
            start = reference_hours.get((project_id, role_id, week)) if reference else None
            if start is None:
                start = previous.get(key, {})
            team = {}
            for pid, hours in start.items():
                target = preferred_for(pid, preferred)
                if target in people and target not in excluded and (target, project_id, role_id, week) not in typed:
                    team[target] = team.get(target, 0) + hours

            # Fit the team to the demand
            total = sum(team.values())
            if total > need:
                excess = total - need
                for pid in sorted(team, key=lambda p: (team[p], p)):
                    cut = min(team[pid], excess)
                    team[pid] -= cut
                    excess -= cut
                    if excess <= 0:
                        break
            elif total < need:
                short = need - total
                for pid in sorted(team, key=lambda p: (-team[p], p)):
                    room = min(free(pid, week), capacity[pid]) - team[pid]
                    add = max(min(room, short), 0)
                    team[pid] += add
                    short -= add
                    if short <= 0:
                        break

            remaining = need
            assigned_now = {}
            for pid in sorted(team, key=lambda p: (-team[p], p)):
                hours = min(team[pid], free(pid, week), remaining)
                if hours < config["min_assignment"] or not can_join(pid, project_id, week):
                    continue
                place(pid, project_id, role_id, week, hours)
                assigned_now[pid] = hours
                remaining -= hours

            def fill(pool):
                nonlocal remaining
                candidates = [
                    pid for pid in pool
                    if pid not in assigned_now and pid not in excluded
                    and (pid, project_id, role_id, week) not in typed
                    and free(pid, week) >= config["min_assignment"] and can_join(pid, project_id, week)
                ]
                candidates.sort(key=lambda pid: (
                    project_id not in on_projects[(pid, week)],
                    (pid, project_id) not in worked_before,
                    people[pid]["home_project_id"] != project_id,
                    not people[pid]["core"],
                    free(pid, week) < capacity[pid],
                    -free_weeks_ahead(pid, week_index),
                    people[pid]["name"].lower(),
                    pid,
                ))
                for pid in candidates:
                    if remaining < config["min_assignment"]:
                        break
                    hours = min(free(pid, week), remaining)
                    if hours < config["min_assignment"]:
                        continue
                    place(pid, project_id, role_id, week, hours)
                    assigned_now[pid] = hours
                    remaining -= hours

            fill([pid for pid, p in people.items() if p["role_id"] == role_id and capacity[pid] > 0])
            if remaining >= config["min_assignment"] and config["use_also_roles"]:
                fill([
                    pid for pid, p in people.items()
                    if role_id in p["also_roles"] and p["role_id"] != role_id and capacity[pid] > 0
                ])

            demand_left[key][week] = round(max(remaining, 0), 2)
            previous[key] = assigned_now

    cell_list = list(cells.values())
    standby = _hold_through_gaps(cell_list, weeks, used, capacity, config)
    return _summarize(plan_start, weeks, demand, demand_left, cell_list + standby, people, roles, projects, config, reference)


def preferred_for(pid, preferred):
    """The person a take-over moves `pid`'s hours to, or pid itself."""
    for to_person, from_person in preferred.items():
        if from_person == pid:
            return to_person
    return pid


def _hold_through_gaps(cells, weeks, used, capacity, config):
    """Standby cells for short gaps with nothing else to do (rule 5)."""
    index = {week: i for i, week in enumerate(weeks)}
    by_assignment = defaultdict(dict)
    for cell in cells:
        by_assignment[(cell["person_id"], cell["project_id"], cell["role_id"])][cell["week"]] = cell["hours"]

    standby = []
    for (pid, project_id, role_id), weekly in by_assignment.items():
        positions = sorted(index[w] for w in weekly if w in index)
        for a, b in zip(positions, positions[1:]):
            gap = b - a - 1
            if 0 < gap <= config["gap_weeks"]:
                gap_weeks = weeks[a + 1:b]
                if all(used[(pid, w)] == 0 for w in gap_weeks):
                    hold = min(weekly[weeks[a]], capacity[pid])
                    for w in gap_weeks:
                        used[(pid, w)] += hold
                        standby.append({
                            "person_id": pid, "project_id": project_id, "role_id": role_id, "week": w,
                            "hours": round(hold, 2), "manual": False, "standby": True,
                        })
    return standby


def _summarize(plan_start, weeks, demand, demand_left, cells, people, roles, projects, config, reference):
    demand_total = sum(sum(w.values()) for w in demand.values())
    unfilled_total = sum(sum(w.values()) for w in demand_left.values())
    standby_total = sum(c["hours"] for c in cells if c["standby"])

    used = defaultdict(float)
    for cell in cells:
        used[(cell["person_id"], cell["week"])] += cell["hours"]
    idle = sum(
        max(_capacity(p, config) - used[(pid, w)], 0) for pid, p in people.items() for w in weeks
    )

    # Leaving a project and coming back after more than the gap setting
    remobilizations = []
    by_assignment = defaultdict(set)
    for cell in cells:
        if cell["hours"] > 0:
            by_assignment[(cell["person_id"], cell["project_id"])].add(cell["week"])
    for (pid, project_id), assigned_weeks in by_assignment.items():
        ordered = sorted(assigned_weeks)
        for a, b in zip(ordered, ordered[1:]):
            gap = week_count(a, b) - 2
            if gap > config["gap_weeks"]:
                remobilizations.append({"person_id": pid, "project_id": project_id, "leaves": add_weeks(a, 1), "returns": b})

    payload = {
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "plan_start": plan_start,
        "weeks": weeks,
        "cells": sorted(cells, key=lambda c: (c["person_id"], c["project_id"], c["role_id"] or 0, c["week"])),
        "demand": [
            {"project_id": p, "role_id": r, "weeks": w} for (p, r), w in sorted(demand.items(), key=lambda i: (i[0][0], i[0][1]))
        ],
        "unfilled": [
            {"project_id": p, "role_id": r, "weeks": {k: v for k, v in w.items() if v}}
            for (p, r), w in sorted(demand_left.items(), key=lambda i: (i[0][0], i[0][1]))
            if any(w.values())
        ],
        "tiles": {
            "demand_hours": round(demand_total, 2),
            "coverage": round((demand_total - unfilled_total) / demand_total, 4) if demand_total else 1.0,
            "unfilled_hours": round(unfilled_total, 2),
            "idle_hours": round(idle, 2),
            "standby_hours": round(standby_total, 2),
            "remobilizations": len(remobilizations),
        },
        "settings": config,
    }
    payload["advice"] = _advice(payload, remobilizations, people, roles, projects, config)
    if reference:
        payload["changes"] = _changes(reference, payload)
    return payload


def _advice(plan, remobilizations, people, roles, projects, config):
    """The 'What to do' list, most urgent first (6.6)."""
    items = []
    names = {pid: p["name"] for pid, p in people.items()}
    role_name = lambda r: (roles.get(r) or {}).get("name", actuals.UNASSIGNED)

    # Shortages per role, over consecutive weeks above the threshold
    by_role = defaultdict(lambda: defaultdict(float))
    for row in plan["unfilled"]:
        for week, hours in row["weeks"].items():
            by_role[row["role_id"]][week] += hours
    threshold = config["shortage_fte"] * forecast.FTE_HOURS
    for role_id, weekly in by_role.items():
        short_weeks = sorted(w for w, h in weekly.items() if h > threshold)
        for run in _runs(short_weeks):
            peak = max(weekly[w] for w in run)
            items.append({
                "kind": "shortage", "priority": 0, "role_id": role_id, "from_week": run[0], "to_week": run[-1],
                "people": math.ceil(peak / forecast.FTE_HOURS * 10) / 10,
                "message": f"Short of {role_name(role_id)}: about {peak / forecast.FTE_HOURS:.1f} people "
                           f"needed from {run[0]} to {run[-1]}.",
            })

    # People about to be free
    weeks = plan["weeks"]
    load = defaultdict(float)
    for cell in plan["cells"]:
        load[(cell["person_id"], cell["week"])] += cell["hours"]
    for pid, person in people.items():
        if person["status"] in INACTIVE or not weeks:
            continue
        if load[(pid, weeks[0])] > 0:
            for week in weeks[1:FREE_SOON_WEEKS + 1]:
                if load[(pid, week)] == 0:
                    items.append({
                        "kind": "free_soon", "priority": 1, "person_id": pid, "week": week,
                        "message": f"{names[pid]} is free from {week}.",
                    })
                    break

    for remob in remobilizations:
        items.append({
            "kind": "remobilization", "priority": 2, **remob,
            "message": f"{names.get(remob['person_id'], remob['person_id'])} leaves "
                       f"{remob['project_id']} on {remob['leaves']} and returns {remob['returns']}.",
        })

    # Core people free while a non-core person of the same role is on a job
    for week in weeks:
        free_core = [
            pid for pid, p in people.items()
            if p["core"] and p["status"] not in INACTIVE and load[(pid, week)] == 0 and _capacity(p, config) > 0
        ]
        if not free_core:
            continue
        for cell in plan["cells"]:
            if cell["week"] != week or cell["standby"] or cell["manual"]:
                continue
            holder = people.get(cell["person_id"])
            if not holder or holder["core"]:
                continue
            match = next((pid for pid in sorted(free_core) if people[pid]["role_id"] == cell["role_id"]), None)
            if match:
                items.append({
                    "kind": "takeover", "priority": 3, "week": week, "project_id": cell["project_id"],
                    "role_id": cell["role_id"], "from_person": holder["id"], "to_person": match,
                    "message": f"{names[match]} (core) is free in {week} while {holder['name']} "
                               f"(non-core) is on {cell['project_id']} as {role_name(cell['role_id'])}.",
                })
                free_core.remove(match)
        # One suggestion per pair is enough; later weeks repeat it
    seen, unique = set(), []
    for item in sorted(items, key=lambda i: (i["priority"], i.get("week") or i.get("from_week") or "")):
        signature = (item["kind"], item.get("person_id"), item.get("from_person"), item.get("to_person"),
                     item.get("project_id"), item.get("role_id"), item.get("from_week"))
        if item["kind"] == "takeover":
            signature = (item["kind"], item["from_person"], item["to_person"], item["project_id"])
        if signature not in seen:
            seen.add(signature)
            unique.append(item)
    return unique


def _runs(weeks):
    runs = []
    for week in weeks:
        if runs and add_weeks(runs[-1][-1], 1) == week:
            runs[-1].append(week)
        else:
            runs.append([week])
    return runs


def _changes(reference, plan):
    """Every person and project whose hours changed against the saved plan."""
    before = {_cell_key(c): c["hours"] for c in reference.get("cells", []) if not c.get("standby")}
    after = {_cell_key(c): c["hours"] for c in plan["cells"] if not c.get("standby")}
    changed = [
        {"person_id": k[0], "project_id": k[1], "role_id": k[2], "week": k[3],
         "before": before.get(k, 0), "after": after.get(k, 0)}
        for k in sorted(set(before) | set(after), key=lambda k: (k[0], k[1], k[2] or 0, k[3]))
        if round(before.get(k, 0), 2) != round(after.get(k, 0), 2) and k[3] >= plan["plan_start"]
    ]
    return {
        "cells": changed,
        "people": sorted({c["person_id"] for c in changed}),
        "projects": sorted({c["project_id"] for c in changed}),
    }


# --------------------------------------------------
# Running, editing and linking back to the forecast
# --------------------------------------------------

def run(minimum_changes=False):
    working = load_plan("working")
    reference = load_plan("saved") if minimum_changes else None
    plan = allocate(reference=reference, manual=manual_cells(working))
    store_plan("working", plan)
    return plan


def set_cell(person_id, project_id, role_id, week, hours):
    """A hand-typed cell in the working plan (blank hours clears it)."""
    working = load_plan("working") or allocate(manual=[])
    key = (person_id, project_id, role_id, week)
    cells = [c for c in working["cells"] if _cell_key(c) != key]
    if hours not in (None, ""):
        cells.append({
            "person_id": person_id, "project_id": project_id, "role_id": role_id, "week": week,
            "hours": round(float(hours), 2), "manual": True, "standby": False,
        })
    working["cells"] = cells
    # Re-allocate around the typed cells so unfilled rows update right away
    plan = allocate(reference={"cells": [c for c in cells if not c.get("manual")]}, manual=manual_cells(working))
    plan.pop("changes", None)
    store_plan("working", plan)
    return plan


def assign_unfilled(project_id, role_id, person_id):
    """'Assign' on an unfilled row: add up to the unfilled hours each week to one person."""
    working = load_plan("working")
    if not working:
        raise ValueError("Run the allocation first.")
    people, _ = _people()
    if person_id not in people:
        raise ValueError("Unknown person.")
    config = working.get("settings") or settings()
    row = next((u for u in working["unfilled"] if u["project_id"] == project_id and u["role_id"] == role_id), None)
    if not row:
        return working

    load = defaultdict(float)
    for cell in working["cells"]:
        load[(cell["person_id"], cell["week"])] += cell["hours"]
    manual = manual_cells(working)
    capacity = _capacity(people[person_id], config)
    for week, hours in row["weeks"].items():
        add = min(hours, max(capacity - load[(person_id, week)], 0))
        if add > 0:
            existing = next((c for c in manual if _cell_key(c) == (person_id, project_id, role_id, week)), None)
            current = next((c["hours"] for c in working["cells"] if _cell_key(c) == (person_id, project_id, role_id, week)), 0)
            if existing:
                existing["hours"] = round(existing["hours"] + add, 2)
            else:
                manual.append({"person_id": person_id, "project_id": project_id, "role_id": role_id,
                               "week": week, "hours": round(current + add, 2), "manual": True, "standby": False})
    plan = allocate(reference={"cells": [c for c in working["cells"] if not c.get("manual")]}, manual=manual)
    plan.pop("changes", None)
    store_plan("working", plan)
    return plan


def approve_takeover(project_id, role_id, from_person, to_person, week_from):
    db.execute(
        "INSERT INTO takeovers (project_id, role_id, from_person, to_person, week_from, approved_at) VALUES (?, ?, ?, ?, ?, ?)",
        (project_id, role_id, from_person, to_person, week_from, datetime.now().isoformat(timespec="seconds")),
    )
    return run(minimum_changes=bool(load_plan("saved")))


def saved_hours_to_go(project_id, status_week):
    """Method 3 (5.3): saved plan person-hours from the status week on, plus unfilled."""
    saved = load_plan("saved")
    result = defaultdict(float)
    if not saved:
        return result
    for cell in saved["cells"]:
        if cell["project_id"] == project_id and cell["week"] >= status_week and not cell.get("standby"):
            result[cell["role_id"]] += cell["hours"]
    for row in saved["unfilled"]:
        if row["project_id"] == project_id:
            result[row["role_id"]] += sum(h for w, h in row["weeks"].items() if w >= status_week)
    return result


def plan_vs_forecast(plan):
    """Per project × role: forecast hours remaining, planned hours, and the gap (6.7)."""
    planned = defaultdict(float)
    for cell in plan["cells"]:
        if not cell.get("standby"):
            planned[(cell["project_id"], cell["role_id"])] += cell["hours"]
    rows = []
    for row in plan["demand"]:
        key = (row["project_id"], row["role_id"])
        demand = round(sum(row["weeks"].values()), 2)
        rows.append({"project_id": key[0], "role_id": key[1], "forecast": demand,
                     "planned": round(planned.pop(key, 0), 2), "gap": 0})
    for (project_id, role_id), hours in planned.items():
        rows.append({"project_id": project_id, "role_id": role_id, "forecast": 0, "planned": round(hours, 2), "gap": 0})
    for row in rows:
        row["gap"] = round(row["forecast"] - row["planned"], 2)
    return rows


def actual_grid_rows():
    """The last few actual weeks per person × project, shown greyed in the grid."""
    start = add_weeks(this_week(), -ACTUAL_WEEKS_SHOWN)
    cells = defaultdict(float)
    for row in actuals.actual_rows():
        if row["project_id"] and start <= row["week"] < this_week():
            cells[(row["person_id"], row["project_id"], row["role_id"], row["week"])] += row["total_hours"]
    return [
        {"person_id": k[0], "project_id": k[1], "role_id": k[2], "week": k[3], "hours": round(h, 2)}
        for k, h in sorted(cells.items(), key=lambda i: (i[0][0], i[0][1], i[0][2] or 0, i[0][3]))
    ]


def import_plan(rows):
    """
    Load an edited plan export back in: plan weeks only, matched by person
    and Project ID; the cells become hand-typed cells in the working plan.
    """
    people, roles = _people()
    by_name = {p["name"].lower(): pid for pid, p in people.items()}
    project_ids = {p["id"] for p in db.query("SELECT id FROM projects")}
    role_by_key = {r["name"].lower(): rid for rid, r in roles.items()}
    role_by_key.update({r["code"].lower(): rid for rid, r in roles.items() if r["code"]})

    working = load_plan("working") or {"cells": []}
    plan_start = this_week()
    manual = {_cell_key(c): c for c in manual_cells(working)}
    loaded = 0
    for row in rows:
        pid = str(row.get("person_id") or "").strip() or by_name.get(str(row.get("person") or "").strip().lower())
        project_id = str(row.get("project_id") or "").strip()
        if pid not in people or project_id not in project_ids:
            continue
        role_id = role_by_key.get(str(row.get("role") or "").strip().lower(), people[pid]["role_id"])
        for week, hours in (row.get("weeks") or {}).items():
            if week < plan_start or hours in (None, ""):
                continue
            manual[(pid, project_id, role_id, week)] = {
                "person_id": pid, "project_id": project_id, "role_id": role_id, "week": week,
                "hours": round(float(hours), 2), "manual": True, "standby": False,
            }
            loaded += 1
    plan = allocate(manual=list(manual.values()))
    store_plan("working", plan)
    return plan, loaded


def after_sync():
    """Re-run the allocation after a sync, keeping the saved plan where it fits."""
    if not (load_plan("working") or load_plan("saved")):
        return None
    plan = run(minimum_changes=bool(load_plan("saved")))
    changes = plan.get("changes")
    if changes:
        return (f"Staffing re-run: {len(changes['cells'])} cells changed for "
                f"{len(changes['people'])} people on {len(changes['projects'])} projects.")
    return "Staffing re-run."


sync.after_sync_hooks.append(after_sync)
