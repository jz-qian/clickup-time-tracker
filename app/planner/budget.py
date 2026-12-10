"""
Budgets and change orders (spec Step 3).

Current budget per role = original budget + approved change orders. The
original budget defaults to the role's baseline total; the admin can type
over it. Rejected changes stay in the log but count nowhere; pending ones
are shown apart and only reach the forecast when "Include in forecast" is on.
"""

from collections import defaultdict
from datetime import date, timedelta

from app.planner import baseline, db
from app.planner.weeks import to_date

STATUSES = ("Pending", "Approved", "Rejected")


def original_budget(project_id):
    """{role_id: hours}: typed overrides, else the baseline's role totals."""
    result = baseline.role_totals(baseline.get_baseline(project_id))
    for row in db.query("SELECT role_id, original_hours FROM budgets WHERE project_id = ?", (project_id,)):
        result[row["role_id"]] = row["original_hours"]
    return result


def set_original(project_id, role_id, hours):
    if hours is None or hours == "":
        db.execute("DELETE FROM budgets WHERE project_id = ? AND role_id = ?", (project_id, role_id))
    else:
        db.execute(
            "INSERT INTO budgets (project_id, role_id, original_hours) VALUES (?, ?, ?) "
            "ON CONFLICT (project_id, role_id) DO UPDATE SET original_hours = excluded.original_hours",
            (project_id, role_id, float(hours)),
        )


def change_orders(project_id):
    changes = db.query(
        "SELECT * FROM change_orders WHERE project_id = ? ORDER BY date, number", (project_id,)
    )
    lines = defaultdict(list)
    for line in db.query(
        "SELECT l.* FROM change_lines l JOIN change_orders c ON c.id = l.change_id WHERE c.project_id = ?",
        (project_id,),
    ):
        lines[line["change_id"]].append(line)
    for change in changes:
        change["include_in_forecast"] = bool(change["include_in_forecast"])
        change["lines"] = lines.get(change["id"], [])
        change["total"] = round(sum(line["hours"] for line in change["lines"]), 2)
    return changes


def next_number(project_id):
    numbers = [row["number"] for row in db.query("SELECT number FROM change_orders WHERE project_id = ?", (project_id,))]
    used = {int(n[3:]) for n in numbers if n.upper().startswith("CO-") and n[3:].isdigit()}
    return f"CO-{(max(used) + 1 if used else 1):03d}"


def save_change(project_id, change, change_id=None):
    """Create or update a change order and replace its detail lines."""
    status = change.get("status") or "Pending"
    if status not in STATUSES:
        raise ValueError(f"Status must be one of {', '.join(STATUSES)}.")
    number = (change.get("number") or "").strip() or next_number(project_id)
    values = (
        number,
        change.get("date") or date.today().isoformat(),
        change.get("description") or "",
        status,
        1 if status == "Pending" and change.get("include_in_forecast") else 0,
    )

    with db.transaction() as connection:
        clash = connection.execute(
            "SELECT id FROM change_orders WHERE project_id = ? AND number = ? AND id IS NOT ?",
            (project_id, number, change_id),
        ).fetchone()
        if clash:
            raise ValueError(f"{number} is already used on this project.")

        if change_id is None:
            change_id = connection.execute(
                "INSERT INTO change_orders (number, date, description, status, include_in_forecast, project_id) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (*values, project_id),
            ).lastrowid
        else:
            connection.execute(
                "UPDATE change_orders SET number = ?, date = ?, description = ?, status = ?, "
                "include_in_forecast = ? WHERE id = ? AND project_id = ?",
                (*values, change_id, project_id),
            )

        if "lines" in change:
            connection.execute("DELETE FROM change_lines WHERE change_id = ?", (change_id,))
            connection.executemany(
                "INSERT INTO change_lines (change_id, role_id, hours) VALUES (?, ?, ?)",
                [
                    (change_id, int(line["role_id"]), float(line["hours"]))
                    for line in change["lines"]
                    if line.get("role_id") not in (None, "") and line.get("hours") not in (None, "")
                ],
            )
    return change_id


def delete_change(project_id, change_id):
    db.execute("DELETE FROM change_orders WHERE id = ? AND project_id = ?", (change_id, project_id))


def import_changes(project_id, rows):
    """
    Upload of the change log: one row per detail line (Change #, Date,
    Description, Status, Include in forecast, Role, Hours). Changes are
    matched by number and replaced.
    """
    roles = db.query("SELECT id, name, code FROM roles")
    by_key = {r["name"].lower(): r["id"] for r in roles}
    by_key.update({r["code"].lower(): r["id"] for r in roles if r["code"]})

    grouped = {}
    for row in rows:
        number = str(row.get("number") or "").strip()
        if not number:
            continue
        change = grouped.setdefault(number, {
            "number": number,
            "date": row.get("date"),
            "description": row.get("description") or "",
            "status": (row.get("status") or "Pending").strip().title(),
            "include_in_forecast": str(row.get("include_in_forecast") or "").strip().lower() in ("yes", "y", "true", "1"),
            "lines": [],
        })
        role = str(row.get("role") or "").strip().lower()
        if role:
            if role not in by_key:
                raise ValueError(f"Unknown role {row.get('role')!r} on {number}.")
            change["lines"].append({"role_id": by_key[role], "hours": row.get("hours") or 0})

    existing = {c["number"]: c["id"] for c in change_orders(project_id)}
    for number, change in grouped.items():
        save_change(project_id, change, existing.get(number))
    return len(grouped)


def summary(project_id, period=None):
    """
    Budget summary (3.3): per role original, approved, current and pending.
    `period` (start_week, finish_week) also gives approved changes dated in it.
    """
    original = original_budget(project_id)
    approved, pending, pending_forecast, period_change = (defaultdict(float) for _ in range(4))
    for change in change_orders(project_id):
        for line in change["lines"]:
            if change["status"] == "Approved":
                approved[line["role_id"]] += line["hours"]
                if period and period[0] <= change["date"] <= _week_end(period[1]):
                    period_change[line["role_id"]] += line["hours"]
            elif change["status"] == "Pending":
                pending[line["role_id"]] += line["hours"]
                if change["include_in_forecast"]:
                    pending_forecast[line["role_id"]] += line["hours"]

    roles = set(original) | set(approved) | set(pending)
    rows = {}
    for role_id in roles:
        rows[role_id] = {
            "role_id": role_id,
            "original": round(original.get(role_id, 0), 2),
            "approved": round(approved.get(role_id, 0), 2),
            "current": round(original.get(role_id, 0) + approved.get(role_id, 0), 2),
            "pending": round(pending.get(role_id, 0), 2),
            "pending_in_forecast": round(pending_forecast.get(role_id, 0), 2),
            "period_change": round(period_change.get(role_id, 0), 2),
        }
    return rows


def current_budget(project_id):
    return {role_id: row["current"] for role_id, row in summary(project_id).items()}


def _week_end(week):
    """The Sunday that ends a Monday week."""
    return (to_date(week) + timedelta(days=6)).isoformat()


def finish_change_notice(project_id, old_finish, new_finish):
    """A pending change recording a moved forecast finish, with no hours (3.5)."""
    def label(value):
        day = date.fromisoformat(value)
        return f"{day.day} {day.strftime('%b')}"

    return save_change(project_id, {
        "date": date.today().isoformat(),
        "description": f"Finish moved from {label(old_finish)} to {label(new_finish)}",
        "status": "Pending",
        "lines": [],
    })
