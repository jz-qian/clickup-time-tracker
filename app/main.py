from contextlib import asynccontextmanager

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from app.clickup import (
    get_authorized_workspaces,
    get_spaces,
    get_all_lists_in_space,
    get_all_tasks,
    get_time_entries,
    get_project_data,
    get_workspace_members,
    normalize_workspace_members,
    SERVERLESS,
    archive_dashboard_cache,
    verify_webhook_signature,
    record_deadline_changes,
)
from app.ai_routes import router as ai_router
from app.team_routes import router as team_router
from app.member_routes import router as member_router
from app.admin.routes import router as admin_router
from app.planner import sync as planner_sync
from app.planner.routes import router as planner_router

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # A serverless host stops background threads between requests, so
    # there these are built on first use instead
    if not SERVERLESS:
        archive_dashboard_cache.refresh_in_background()
    # Scheduled ClickUp sync for the admin pages (not on serverless hosts)
    stop_sync = planner_sync.start_schedule()
    yield
    if stop_sync:
        stop_sync.set()


app = FastAPI(lifespan=lifespan)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, error: Exception):
    """Say what went wrong (as JSON the pages can show) instead of a bare 500."""
    logger.exception("Unhandled error on %s", request.url.path)
    return JSONResponse(status_code=500, content={"detail": f"Server error: {error}"})


@app.middleware("http")
async def strip_api_prefix(request: Request, call_next):
    path = request.scope["path"]
    if path == "/api" or path.startswith("/api/"):
        request.scope["path"] = path[4:] or "/"
    return await call_next(request)


app.include_router(ai_router)
app.include_router(team_router)
app.include_router(member_router)
app.include_router(admin_router)
app.include_router(planner_router)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:5175",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5175",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
def home():
    return {
        "message": "ClickUp Time Tracker API is running"
    }


@app.get("/workspaces")
def authorized_workspace():
    return get_authorized_workspaces()

@app.get("/spaces")
def spaces():
    return get_spaces()


@app.get("/spaces/{space_id}/lists")
def lists(space_id: str):
    # Lists in folders too, not just the space's folderless lists
    return {"lists": get_all_lists_in_space(space_id)}


@app.get("/lists/{list_id}/tasks")
def tasks(list_id: str):
    # Every page of tasks, including closed ones and subtasks
    return {"tasks": get_all_tasks(list_id)}

@app.get("/time-entries")
def time_entries():
    return get_time_entries()

@app.get("/project-data")
def project_data():
    return get_project_data()

@app.get("/workspace-members")
def workspace_members():
    members = get_workspace_members()
    return {"members": normalize_workspace_members(members)}

@app.get("/archive-dashboard")
def archive_dashboard(refresh: bool = False):
    return archive_dashboard_cache.get(force_refresh=refresh)

@app.post("/webhooks/clickup")
async def clickup_webhook(request: Request):
    body = await request.body()

    if not verify_webhook_signature(body, request.headers.get("X-Signature")):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    payload = await request.json()
    recorded = record_deadline_changes(payload)
    if recorded:
        archive_dashboard_cache.refresh_in_background()
    # New tracked time or task changes: refresh the admin pages' data
    planner_sync.handle_webhook(payload)
    return {"recorded": recorded}
