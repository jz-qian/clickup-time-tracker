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


def this_week():
    return week_of(datetime.now().date())
