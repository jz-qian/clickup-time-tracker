"""
Team member accounts and sign-in sessions.

Sessions are signed tokens: the member's id, name and an expiry date,
signed with a server secret. Any copy of the backend can check one
without looking anything up. That matters on Vercel, where each request
can land on a different serverless instance with its own /tmp, so a
session saved to a file on one instance isn't there on the next.

The secret is SESSION_SECRET, or else one derived from CLICKUP_API_TOKEN
(the same on every instance). Changing either signs everyone out.

Accounts (password hashes) live in the database at DATABASE_URL (or
POSTGRES_URL) when one is set, so they're shared by every instance and
kept between deploys. Without one they're kept in data/accounts.json,
which is fine on a normal server but not on Vercel.
"""

import base64
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import os
import threading

from app.clickup import DATA_DIR

ACCOUNTS_PATH = DATA_DIR / "accounts.json"
SESSION_LIFETIME = timedelta(days=30)

_lock = threading.Lock()
_table_ready = False


class AccountExists(Exception):
    pass


# --------------------------------------------------
# Signed session tokens
# --------------------------------------------------

def _secret():
    explicit = os.getenv("SESSION_SECRET")
    if explicit:
        return explicit.encode()
    token = os.getenv("CLICKUP_API_TOKEN") or ""
    return hashlib.sha256(f"clickup-time-tracker-session:{token}".encode()).digest()


def _b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(payload):
    return _b64(hmac.new(_secret(), payload.encode(), hashlib.sha256).digest())


def new_session(user):
    """A token for this member, good for SESSION_LIFETIME."""
    expires = datetime.now(tz=timezone.utc) + SESSION_LIFETIME
    payload = _b64(json.dumps({
        "u": user["clickup_user_id"],
        "n": user["name"],
        "e": user.get("email"),
        "exp": int(expires.timestamp()),
    }, separators=(",", ":")).encode())
    return f"{payload}.{_sign(payload)}"


def read_session(token):
    """The member a token belongs to, or None if it's forged or expired."""
    try:
        payload, signature = token.split(".")
    except ValueError:
        return None
    if not hmac.compare_digest(signature, _sign(payload)):
        return None
    try:
        data = json.loads(_unb64(payload))
    except (ValueError, json.JSONDecodeError):
        return None
    if data.get("exp", 0) <= datetime.now(tz=timezone.utc).timestamp():
        return None
    return {"clickup_user_id": str(data["u"]), "name": data.get("n"), "email": data.get("e")}


# --------------------------------------------------
# Accounts
# --------------------------------------------------

def _database_url():
    return os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL")


def storage_kind():
    """'database', or 'file' (kept on this server's disk only)."""
    return "database" if _database_url() else "file"


def _connect():
    global _table_ready
    import psycopg  # only needed when a database is configured

    connection = psycopg.connect(_database_url())
    if not _table_ready:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS member_accounts (
                clickup_user_id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT,
                salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        connection.commit()
        _table_ready = True
    return connection


def _read_file():
    if not ACCOUNTS_PATH.exists():
        return {}
    with ACCOUNTS_PATH.open() as json_file:
        return json.load(json_file)


def _write_file(accounts):
    ACCOUNTS_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = ACCOUNTS_PATH.with_suffix(".tmp")
    with temporary_path.open("w") as json_file:
        json.dump(accounts, json_file, indent=2)
    temporary_path.replace(ACCOUNTS_PATH)


def get_account(clickup_user_id):
    """{name, email, salt, password_hash, created_at}, or None."""
    if _database_url():
        with _connect() as connection:
            row = connection.execute(
                "SELECT name, email, salt, password_hash, created_at FROM member_accounts "
                "WHERE clickup_user_id = %s",
                (clickup_user_id,),
            ).fetchone()
        if not row:
            return None
        name, email, salt, password_hash, created_at = row
        return {"name": name, "email": email, "salt": salt, "password_hash": password_hash, "created_at": created_at}

    with _lock:
        return _read_file().get(clickup_user_id)


def create_account(clickup_user_id, account):
    """Save a new account. Raises AccountExists if the member already has one."""
    if _database_url():
        with _connect() as connection:
            created = connection.execute(
                "INSERT INTO member_accounts (clickup_user_id, name, email, salt, password_hash, created_at) "
                "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (clickup_user_id) DO NOTHING",
                (clickup_user_id, account["name"], account.get("email"), account["salt"],
                 account["password_hash"], account["created_at"]),
            ).rowcount
            connection.commit()
        if not created:
            raise AccountExists()
        return

    with _lock:
        accounts = _read_file()
        if clickup_user_id in accounts:
            raise AccountExists()
        accounts[clickup_user_id] = account
        _write_file(accounts)
