"""
Weekly actual hours (spec 1.4), data checks (1.5) and legacy layout (1.6).

Every synced entry is placed on a client and project, rolled up to the
Monday week, and booked to the role its person held on that date. Totals
are rebuilt from the raw entries whenever anything changes, so they always
match ClickUp plus the admin's adjustment lines.
"""

from bisect import bisect_right
from collections import defaultdict
import json

from app.planner import db
from app.planner.sync import is_new_layout
from app.planner.weeks import add_weeks, this_week, week_of

UNASSIGNED = "Unassigned"
NO_GROUP = "Other"

_cache = {"version": None, "value": None}


def lookups():
    roles = {row["id"]: row for row in db.query("SELECT * FROM roles")}
    people = {}
    for row in db.query("SELECT * FROM people"):
        row["also_roles"] = json.loads(row["also_roles"] or "[]")
        row["core"] = bool(row["core"])
        people[row["id"]] = row

    history = defaultdict(list)
    for row in db.query("SELECT * FROM person_roles ORDER BY person_id, COALESCE(effective_from, '')"):
        history[row["person_id"]].append(row)
    for person_id, person in people.items():
        person["role_history"] = history.get(person_id, [])
        current = role_on(person, None)
        person["role_id"] = current

    projects = {row["id"]: row for row in db.query("SELECT * FROM projects")}
    clients = {row["id"]: row for row in db.query("SELECT * FROM clients")}
    return {
        "roles": roles,
        "people": people,
        "projects": projects,
        "clients": clients,
        "by_folder": {c["folder_id"]: c for c in clients.values() if c["folder_id"]},
        "by_space": {c["legacy_space_id"]: c for c in clients.values() if c["legacy_space_id"]},
        "by_list": {p["clickup_list_id"]: p for p in projects.values() if p["clickup_list_id"]},
        "history_ranges": [p for p in projects.values() if p["source"] == "history_range"],
    }


def role_on(person, day):
    """The person's main role on a date (None = their latest role)."""
    history = person.get("role_history") or []
    if not history:
        return None
    if day is None:
        return history[-1]["role_id"]
    dates = [row["effective_from"] or "" for row in history]
    index = bisect_right(dates, day) - 1
    # Hours before the first effective date go to the first role
    return history[max(index, 0)]["role_id"]


def project_label(project):
    return f"{project['id']} · {project['name']}"


def _locate(entry, look):
    """(client_id, project_id) for an entry, following each client's cutover."""
    by_folder, by_space, by_list = look["by_folder"], look["by_space"], look["by_list"]

    client = None
    legacy = True
    if is_new_layout(entry):
        client = by_folder.get(entry["folder_id"])
        cutover = client and client["cutover_date"]
        legacy = bool(cutover and entry["date"] < cutover)
        if legacy and client is None:
            client = by_space.get(entry["space_id"])
    if client is None or (legacy and not is_new_layout(entry)):
        client = by_space.get(entry["space_id"]) or client

    if not legacy:
        project = by_list.get(entry["list_id"])
        return (client and client["id"], project and project["id"], False)

    # Legacy hours count toward a history project copied from a date range
    for project in look["history_ranges"]:
        if (
            client and project["client_id"] == client["id"]
            and project["range_start"] <= entry["date"] <= project["range_end"]
        ):
            return (client["id"], project["id"], True)
    return (client and client["id"], None, True)


def located_entries():
    """Every synced entry with its client, project, role and week."""
    look = lookups()
    located = []
    for entry in db.query("SELECT * FROM entries ORDER BY date, id"):
        client_id, project_id, legacy = _locate(entry, look)
        person = look["people"].get(entry["person_id"])
        located.append({
            **entry,
            "client_id": client_id,
            "project_id": project_id,
            "legacy": legacy,
            "role_id": role_on(person, entry["date"]) if person else None,
            "week": week_of(entry["date"]),
        })
    return located, look


def _no_project_label(entry):
    if entry["legacy"]:
        return f"Legacy · {entry.get('space_name') or 'no campaign'}"
    return f"Not set up · {entry.get('list_name') or entry.get('list_id') or 'no list'}"


def build_actual_rows():
    """Project × role × person × week rows, billable and non-billable apart."""
    located, look = located_entries()
    roles, people, projects, clients = look["roles"], look["people"], look["projects"], look["clients"]
    totals = {}

    def add(key, info, hours, billable):
        row = totals.get(key)
        if row is None:
            row = totals[key] = {**info, "billable_hours": 0.0, "nonbillable_hours": 0.0}
        row["billable_hours" if billable else "nonbillable_hours"] += hours

    for entry in located:
        project = projects.get(entry["project_id"])
        key = (entry["project_id"] or _no_project_label(entry), entry["role_id"], entry["person_id"], entry["week"], False)
        add(key, {
            "project_id": entry["project_id"],
            "project": project_label(project) if project else _no_project_label(entry),
            "client_id": entry["client_id"],
            "role_id": entry["role_id"],
            "person_id": entry["person_id"],
            "week": entry["week"],
            "adjustment": False,
        }, entry["hours"], entry["billable"])

    for adj in db.query("SELECT * FROM adjustments"):
        project = projects.get(adj["project_id"])
        if not project:
            continue
        person = people.get(adj["person_id"])
        role_id = role_on(person, adj["week"]) if person else None
        key = (adj["project_id"], role_id, adj["person_id"], adj["week"], True)
        add(key, {
            "project_id": adj["project_id"],
            "project": project_label(project),
            "client_id": project["client_id"],
            "role_id": role_id,
            "person_id": adj["person_id"],
            "week": adj["week"],
            "adjustment": True,
        }, adj["hours"], adj["billable"])

    rows = []
    for row in totals.values():
        role = roles.get(row["role_id"])
        person = people.get(row["person_id"])
        client = clients.get(row["client_id"])
        row["billable_hours"] = round(row["billable_hours"], 2)
        row["nonbillable_hours"] = round(row["nonbillable_hours"], 2)
        row["total_hours"] = round(row["billable_hours"] + row["nonbillable_hours"], 2)
        row["role"] = role["name"] if role else UNASSIGNED
        row["role_code"] = role["code"] if role else ""
        row["group1"] = (role and role["group1"]) or NO_GROUP
        row["group2"] = (role and role["group2"]) or NO_GROUP
        row["group3"] = (role and role["group3"]) or NO_GROUP
        row["person"] = person["name"] if person else (row["person_id"] or "Unknown")
        row["client"] = client["name"] if client else "No client"
        rows.append(row)

    rows.sort(key=lambda r: (r["project"], r["role_code"], r["role"], r["person"], r["week"]))
    return rows


def actual_rows():
    """build_actual_rows, cached until the database changes."""
    if _cache["version"] != db.version() or _cache["value"] is None:
        _cache["value"] = build_actual_rows()
        _cache["version"] = db.version()
    return _cache["value"]


def project_actuals(project_id, before_week=None):
    """{role_id: {week: hours}} for one project, optionally before a week."""
    result = defaultdict(lambda: defaultdict(float))
    for row in actual_rows():
        if row["project_id"] == project_id and (before_week is None or row["week"] < before_week):
            result[row["role_id"]][row["week"]] += row["total_hours"]
    return result


def project_people_by_week(project_id):
    """{week: {person_id: hours}} for one project."""
    result = defaultdict(lambda: defaultdict(float))
    for row in actual_rows():
        if row["project_id"] == project_id:
            result[row["week"]][row["person_id"]] += row["total_hours"]
    return result


# --------------------------------------------------
# Data checks (1.5) and legacy role suggestions (1.6)
# --------------------------------------------------

def role_suggestions():
    """For people without a role: the legacy team List they logged most to."""
    look = lookups()
    team_roles = {row["list_id"]: row for row in db.query("SELECT * FROM legacy_team_roles")}
    totals = defaultdict(lambda: defaultdict(float))
    names = {}
    located, _ = located_entries()
    for entry in located:
        if entry["legacy"] and entry["list_id"]:
            totals[entry["person_id"]][entry["list_id"]] += entry["hours"]
            names[entry["list_id"]] = entry["list_name"] or entry["list_id"]

    suggestions = []
    for person_id, lists in totals.items():
        person = look["people"].get(person_id)
        if not person or person["role_history"]:
            continue
        list_id = max(lists, key=lambda key: (lists[key], key))
        mapped = team_roles.get(list_id)
        suggestions.append({
            "person_id": person_id,
            "person": person["name"],
            "list_id": list_id,
            "list_name": names[list_id],
            "hours": round(lists[list_id], 2),
            "role_id": mapped and mapped["role_id"],
        })
    return suggestions


def legacy_team_lists():
    """Every legacy team List with hours, and the role it maps to."""
    mapped = {row["list_id"]: row for row in db.query("SELECT * FROM legacy_team_roles")}
    totals = defaultdict(float)
    names = {}
    located, _ = located_entries()
    for entry in located:
        if entry["legacy"] and entry["list_id"]:
            totals[entry["list_id"]] += entry["hours"]
            names[entry["list_id"]] = entry["list_name"] or entry["list_id"]
    return [
        {
            "list_id": list_id,
            "list_name": names[list_id],
            "hours": round(hours, 2),
            "role_id": mapped.get(list_id, {}).get("role_id"),
        }
        for list_id, hours in sorted(totals.items(), key=lambda item: names[item[0]].lower())
    ]


def data_checks():
    """The 'Needs attention' list on the admin home page."""
    located, look = located_entries()
    people, projects = look["people"], look["projects"]
    issues = []

    no_role = defaultdict(float)
    unrecorded = {}
    outside = defaultdict(float)
    inactive = defaultdict(float)
    recent_from = add_weeks(this_week(), -4)

    for entry in located:
        if entry["role_id"] is None:
            no_role[entry["person_id"]] += entry["hours"]
        if not entry["legacy"] and entry["project_id"] is None and entry["list_id"]:
            item = unrecorded.setdefault(entry["list_id"], {
                "list_id": entry["list_id"],
                "list_name": entry["list_name"],
                "folder_name": entry["folder_name"],
                "client_id": entry["client_id"],
                "hours": 0.0,
                "first_date": entry["date"],
                "last_date": entry["date"],
            })
            item["hours"] += entry["hours"]
            item["last_date"] = entry["date"]
        project = projects.get(entry["project_id"])
        if project and (
            (project["start_date"] and entry["date"] < project["start_date"])
            or (project["finish_date"] and entry["date"] > project["finish_date"])
        ):
            outside[project["id"]] += entry["hours"]
        person = people.get(entry["person_id"])
        if person and person["status"] in ("Inactive", "On leave") and entry["week"] >= recent_from:
            inactive[person["id"]] += entry["hours"]

    for person_id, hours in no_role.items():
        person = people.get(person_id)
        issues.append({
            "kind": "no_role",
            "person_id": person_id,
            "message": f"{person['name'] if person else person_id} has {hours:.1f} h but no role; "
                       f"those hours show as {UNASSIGNED}.",
        })
    for item in unrecorded.values():
        item["hours"] = round(item["hours"], 2)
        issues.append({
            "kind": "unrecorded_project",
            **item,
            "message": f"ClickUp List \"{item['list_name']}\" ({item['folder_name']}) has "
                       f"{item['hours']:.1f} h but no project record.",
        })
    for project_id, hours in outside.items():
        project = projects[project_id]
        issues.append({
            "kind": "outside_dates",
            "project_id": project_id,
            "message": f"{project_label(project)} has {hours:.1f} h dated before its start "
                       f"({project['start_date'] or '-'}) or after its finish ({project['finish_date'] or '-'}).",
        })
    for person_id, hours in inactive.items():
        person = people[person_id]
        issues.append({
            "kind": "inactive_with_hours",
            "person_id": person_id,
            "message": f"{person['name']} is {person['status']} but logged {hours:.1f} h in the last 4 weeks.",
        })

    return issues
