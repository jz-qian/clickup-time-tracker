"""Monday-based weeks, as ISO date strings (YYYY-MM-DD)."""

from datetime import date, datetime, timedelta


def to_date(value):
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def week_of(value):
    """The Monday on or before a date."""
    day = to_date(value)
    return (day - timedelta(days=day.weekday())).isoformat()


def add_weeks(week, count):
    return (to_date(week) + timedelta(weeks=count)).isoformat()


def weeks_between(first, last):
    """Every Monday from first's week to last's week, inclusive."""
    start, end = to_date(week_of(first)), to_date(week_of(last))
    weeks = []
    while start <= end:
        weeks.append(start.isoformat())
        start += timedelta(weeks=1)
    return weeks


def week_count(first, last):
    return (to_date(week_of(last)) - to_date(week_of(first))).days // 7 + 1


def this_week():
    return week_of(datetime.now().date())


def today():
    return datetime.now().date().isoformat()
