import importlib
import os

import pytest

ENGINES = ["sqlite", "postgres"]


@pytest.fixture(params=ENGINES)
def planner_db(request, tmp_path, monkeypatch):
    """A fresh, empty planner database: a SQLite file, and also Postgres when
    TEST_DATABASE_URL points at a throwaway database (it is wiped)."""
    monkeypatch.delenv("POSTGRES_URL", raising=False)
    if request.param == "postgres":
        url = os.getenv("TEST_DATABASE_URL")
        if not url:
            pytest.skip("set TEST_DATABASE_URL to also test on Postgres")
        import psycopg

        with psycopg.connect(url, autocommit=True) as connection:
            connection.execute("DROP SCHEMA public CASCADE")
            connection.execute("CREATE SCHEMA public")
        monkeypatch.setenv("DATABASE_URL", url)
    else:
        monkeypatch.delenv("DATABASE_URL", raising=False)
        monkeypatch.setenv("PLANNER_DB_PATH", str(tmp_path / "planner.db"))

    from app.planner import db

    db.reset_postgres_connection()
    importlib.reload(db)
    db._initialized.clear()
    yield request.param
    db.reset_postgres_connection()
