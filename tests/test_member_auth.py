"""
Team member sign-in: accounts, passwords and signed session tokens.

Run from the repository root:  python -m pytest
"""

import importlib
import os
import shutil
from datetime import timedelta

import pytest

os.environ.setdefault("CLICKUP_API_TOKEN", "test-token")
os.environ.setdefault("CLICKUP_WORKSPACE_ID", "1")

MEMBERS = [
    {"user": {"id": 7, "username": "Ana Diaz", "email": "ana@x.com"}},
    {"user": {"id": 8, "username": "Ben Ito", "email": "ben@x.com"}},
]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("POSTGRES_URL", raising=False)
    monkeypatch.delenv("SESSION_SECRET", raising=False)
    from app import clickup, member_auth, member_routes
    importlib.reload(clickup)
    importlib.reload(member_auth)
    importlib.reload(member_routes)
    monkeypatch.setattr(member_routes, "get_workspace_members", lambda: MEMBERS)
    monkeypatch.setattr(member_routes, "_clickup_get", lambda path, params=None: {"tasks": [], "last_page": True, "spaces": []})

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(member_routes.router)
    test_client = TestClient(app)
    test_client.data_dir = tmp_path / "data"
    return test_client


def sign_up(client, name="Ana Diaz", password="secret123"):
    response = client.post("/auth/setup", json={"name": name, "password": password})
    assert response.status_code == 200, response.text
    return response.json()["token"]


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_setup_then_login(client):
    assert client.post("/auth/lookup", json={"name": "ana diaz"}).json()["has_password"] is False
    token = sign_up(client)
    assert client.get("/me", headers=auth(token)).json()["name"] == "Ana Diaz"
    assert client.post("/auth/lookup", json={"name": "Ana Diaz"}).json()["has_password"] is True

    # Nobody can take over a name that already has a password
    assert client.post("/auth/setup", json={"name": "Ana Diaz", "password": "another1"}).status_code == 409

    assert client.post("/auth/login", json={"name": "Ana Diaz", "password": "wrong-one"}).status_code == 401
    login = client.post("/auth/login", json={"name": "ana@x.com", "password": "secret123"})
    assert login.status_code == 200
    assert client.get("/me", headers=auth(login.json()["token"])).json()["clickup_user_id"] == "7"


def test_session_works_on_another_instance(client):
    """On Vercel the next request can land on an instance with an empty
    /tmp. A signed token still works there."""
    token = sign_up(client)
    shutil.rmtree(client.data_dir)
    me = client.get("/me", headers=auth(token))
    assert me.status_code == 200
    assert me.json()["name"] == "Ana Diaz"
    assert client.get("/me/tasks", headers=auth(token)).status_code == 200


def test_forged_and_expired_tokens_are_refused(client, monkeypatch):
    from app import member_auth
    token = sign_up(client)
    payload, signature = token.split(".")

    # Someone else's id with Ana's signature
    other = member_auth.new_session({"clickup_user_id": "8", "name": "Ben Ito"}).split(".")[0]
    assert client.get("/me", headers=auth(f"{other}.{signature}")).status_code == 401
    assert client.get("/me", headers=auth(payload)).status_code == 401
    assert client.get("/me", headers=auth("garbage")).status_code == 401
    assert client.get("/me").status_code == 401

    monkeypatch.setattr(member_auth, "SESSION_LIFETIME", timedelta(seconds=-1))
    expired = member_auth.new_session({"clickup_user_id": "7", "name": "Ana Diaz"})
    assert client.get("/me", headers=auth(expired)).status_code == 401


def test_new_secret_signs_everyone_out(client, monkeypatch):
    token = sign_up(client)
    monkeypatch.setenv("SESSION_SECRET", "a-new-secret")
    assert client.get("/me", headers=auth(token)).status_code == 401


@pytest.mark.skipif(not os.getenv("TEST_DATABASE_URL"), reason="set TEST_DATABASE_URL to test Postgres")
def test_accounts_in_postgres(client, monkeypatch):
    import psycopg
    url = os.environ["TEST_DATABASE_URL"]
    with psycopg.connect(url) as connection:
        connection.execute("DROP TABLE IF EXISTS member_accounts")
    monkeypatch.setenv("DATABASE_URL", url)
    from app import member_auth
    monkeypatch.setattr(member_auth, "_table_ready", False)

    token = sign_up(client)
    shutil.rmtree(client.data_dir, ignore_errors=True)
    assert client.get("/me", headers=auth(token)).status_code == 200
    assert client.post("/auth/setup", json={"name": "Ana Diaz", "password": "another1"}).status_code == 409
    assert client.post("/auth/login", json={"name": "Ana Diaz", "password": "secret123"}).status_code == 200
    assert not (client.data_dir / "accounts.json").exists()
