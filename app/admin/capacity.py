"""
Company-wide capacity: how many hours the team has in a week, how many it
logged, and how close billable hours came to the target (80% of capacity).

Capacity is the sum of each counted person's hours per week (40 unless an
admin changes it, here or in the Resource Library). People marked Inactive
or On leave there don't count. The same weekly hours are used for earlier
weeks.
"""

from collections import defaultdict

from app.planner import db
from app.planner.weeks import add_weeks, this_week, to_date, week_of

BILLABLE_TARGET = 0.8
TREND_WEEKS = 12


def counted_people():
    return db.query(
        "SELECT * FROM people WHERE in_clickup = 1 AND counts_toward_capacity = 1 "
        "AND status NOT IN ('Inactive', 'On leave')"
    )


def weekly_capacity():
    return round(sum(person["hours_per_week"] for person in counted_people()), 2)


def _hours_by_week_and_person(first_week, last_week):
    """{week: {person_id: [hours, billable_hours]}} for whole weeks."""
    end = to_date(add_weeks(last_week, 1)).isoformat()
    totals = defaultdict(lambda: defaultdict(lambda: [0.0, 0.0]))
    for row in db.query(
        "SELECT person_id, date, hours, billable FROM entries WHERE date >= ? AND date < ?",
        (first_week, end),
    ):
        cell = totals[week_of(row["date"])][row["person_id"]]
        cell[0] += row["hours"]
        if row["billable"]:
            cell[1] += row["hours"]
    return totals


def capacity_report(week=None, trend_end=None):
    """One week's capacity, plus TREND_WEEKS weeks ending at trend_end (by
    default the chosen week), so the trend can stay put while you click
    through the weeks in it."""
    week = week_of(week) if week else this_week()
    trend_end = week_of(trend_end) if trend_end else week
    first_week = add_weeks(trend_end, -(TREND_WEEKS - 1))
    totals = _hours_by_week_and_person(min(first_week, week), max(trend_end, week))
    capacity = weekly_capacity()

    people = []
    for person in db.query("SELECT * FROM people ORDER BY LOWER(name)"):
        hours, billable = totals[week].get(person["id"], [0.0, 0.0])
        if not person["in_clickup"] and not hours:
            continue
        people.append({
            "id": person["id"],
            "name": person["name"],
            "in_clickup": bool(person["in_clickup"]),
            "hours_per_week": person["hours_per_week"],
            "counts_toward_capacity": bool(person["counts_toward_capacity"]) and bool(person["in_clickup"]),
            "status": person["status"],
            "away": person["status"] in ("Inactive", "On leave"),
            "hours": round(hours, 2),
            "billable_hours": round(billable, 2),
        })

    trend = []
    for offset in range(TREND_WEEKS):
        current = add_weeks(first_week, offset)
        week_hours = totals.get(current, {})
        trend.append({
            "week": current,
            "hours": round(sum(cell[0] for cell in week_hours.values()), 2),
            "billable_hours": round(sum(cell[1] for cell in week_hours.values()), 2),
        })

    week_hours = totals.get(week, {})
    this = {
        "hours": round(sum(cell[0] for cell in week_hours.values()), 2),
        "billable_hours": round(sum(cell[1] for cell in week_hours.values()), 2),
    }
    return {
        "week": week,
        "trend_end": trend_end,
        "first_week_with_hours": (db.query_one("SELECT MIN(date) AS d FROM entries") or {}).get("d"),
        "billable_target_ratio": BILLABLE_TARGET,
        "totals": {
            "capacity": capacity,
            "billable_target": round(capacity * BILLABLE_TARGET, 2),
            "hours": this["hours"],
            "billable_hours": this["billable_hours"],
            "non_billable_hours": round(this["hours"] - this["billable_hours"], 2),
            "counted_people": len(counted_people()),
        },
        "trend": trend,
        "people": people,
    }
