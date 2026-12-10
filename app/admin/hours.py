"""
Hours breakdown: every synced hour of ClickUp time, rolled up by client,
project (ClickUp List), task and person for a date range.

The page filters and regroups these rows in the browser, so switching
between "by person", "by project" and so on is instant.
"""

import json

from app.planner import db
from app.planner.sync import client_of, department_of, layout_of, project_of


def _people():
    return {
        row["id"]: {"name": row["name"], "in_clickup": bool(row["in_clickup"])}
        for row in db.query("SELECT id, name, in_clickup FROM people")
    }


def hour_rows(start=None, end=None):
    """Hours per (project, task, person) between two dates, inclusive."""
    where, params = [], []
    if start:
        where.append("date >= ?")
        params.append(start)
    if end:
        where.append("date <= ?")
        params.append(end)

    rows = db.query(
        "SELECT person_id, task_id, MAX(task_name) AS task_name, list_id, MAX(list_name) AS list_name, "
        "folder_id, MAX(folder_name) AS folder_name, space_id, MAX(space_name) AS space_name, "
        "SUM(hours) AS hours, SUM(CASE WHEN billable = 1 THEN hours ELSE 0 END) AS billable_hours "
        f"FROM entries {'WHERE ' + ' AND '.join(where) if where else ''} "
        "GROUP BY person_id, task_id, list_id, folder_id, space_id",
        tuple(params),
    )

    result = []
    for row in rows:
        client_id, client = client_of(row)
        project_id, project = project_of(row)
        result.append({
            "client_id": client_id,
            "client": client,
            "department": department_of(row),
            "layout": layout_of(row),
            "project_id": project_id,
            "project": project,
            "task_id": row["task_id"] or "none",
            "task": row["task_name"] or "No task",
            "person_id": row["person_id"] or "unknown",
            "hours": round(row["hours"], 2),
            "billable_hours": round(row["billable_hours"], 2),
        })
    return result


def task_list():
    """Every synced ClickUp task, with where it is."""
    tasks = []
    for row in db.query("SELECT * FROM tasks"):
        client_id, client = client_of(row)
        project_id, project = project_of(row)
        tasks.append({
            "id": row["id"],
            "name": row["name"],
            "parent_id": row["parent_id"],
            "status": row["status"],
            "closed": bool(row["closed"]),
            "due_date": row["due_date"],
            "estimate_hours": row["estimate_hours"],
            "assignees": json.loads(row["assignees"] or "[]"),
            "url": row["url"],
            "client_id": client_id,
            "client": client,
            "department": department_of(row),
            "layout": layout_of(row),
            "project_id": project_id,
            "project": project,
        })
    return tasks


def hours_breakdown(start=None, end=None):
    return {
        "start": start,
        "end": end,
        "rows": hour_rows(start, end),
        "tasks": task_list(),
        "people": _people(),
    }
