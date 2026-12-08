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
from app.team_routes import load_weekly_availability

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


def capacity_report(week=None):
    week = week_of(week) if week else this_week()
    first_week = add_weeks(week, -(TREND_WEEKS - 1))
    totals = _hours_by_week_and_person(first_week, week)
    capacity = weekly_capacity()
    answers = load_weekly_availability()
    last_week = add_weeks(week, -1)

    people = []
    for person in db.query("SELECT * FROM people ORDER BY name COLLATE NOCASE"):
        hours, billable = totals[week].get(person["id"], [0.0, 0.0])
        if not person["in_clickup"] and not hours:
            continue
        person_answers = answers.get(person["id"], {})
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
            "preference": (person_answers.get(week) or {}).get("preference"),
            "last_week_preference": (person_answers.get(last_week) or {}).get("preference"),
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

    this = trend[-1]
    return {
        "week": week,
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
