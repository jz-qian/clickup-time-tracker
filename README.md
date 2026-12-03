# clickup-timetracker

This repository provides a ClickUp time-tracker frontend (Vite + React) and a FastAPI backend that proxies ClickUp API calls.

## Quick setup (development)

The fastest way, on macOS (Apple Silicon M1/M2/M3/M4 or Intel), Linux or WSL:

```bash
./scripts/setup.sh      # or: npm run setup
```

It checks your tools, creates `.venv`, and installs the backend and frontend dependencies. Then start the backend and frontend as shown in steps 1 and 2 below.

### Apple Silicon (M1/M2/M3/M4) Macs

Everything in this project runs natively on Apple Silicon. Nothing needs Rosetta or an Intel build. If the project was set up on an Intel Mac first, or with Intel tools, check these things:

- **Use Apple Silicon Homebrew.** It installs to `/opt/homebrew`; the Intel one is in `/usr/local`. Install Node and Python with it: `brew install node python`.
- **Check that Node and Python are native.** `node -p process.arch` must print `arm64` and `python3 -c "import platform; print(platform.machine())"` must print `arm64`. If either prints `x64`/`x86_64`, it's an Intel build running under Rosetta: put `/opt/homebrew/bin` first on your `PATH` (for example `eval "$(/opt/homebrew/bin/brew shellenv)"` in `~/.zprofile`) and open a new terminal.
- **Don't run Terminal under Rosetta.** In Finder, Get Info on Terminal (or iTerm) and make sure "Open using Rosetta" is off. `uname -m` should print `arm64`.
- **Rebuild anything copied from an Intel Mac.** `.venv` and `frontend/node_modules` contain chip-specific files. Delete them and reinstall (`./scripts/setup.sh` does this automatically). An error like `Cannot find module @rolldown/binding-darwin-arm64` means `frontend/node_modules` was installed on, or for, an Intel machine.
- `frontend/package-lock.json` lists the native build for every platform (Apple Silicon, Intel, Linux, Windows), so `npm ci` picks the right one on each machine. Commit it when it changes.

### Manual setup

Prerequisites

- Python 3.10+ (3.11 recommended)
- Node.js 20.19+ or 22.12+ (required by Vite 8)
- npm (or yarn)

1) Backend (FastAPI)

```bash
# Check that python3 is 3.10 or newer; use a versioned executable if needed
python3 --version
# create a project-local virtual environment
python3 -m venv .venv
source .venv/bin/activate

# install backend dependencies
python -m pip install -r requirements.txt

# run the backend (from repo root)
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

2) Frontend (Vite + React)

```bash
# install frontend dependencies (from the repository root)
npm install --prefix frontend

# start the frontend (from the repository root)
npm run dev
# open the Vite URL shown in the terminal (e.g. http://localhost:5173 or 5175)
```

## Environment variables

Create a `.env` file in the project root (this file is gitignored). At minimum set:

```
CLICKUP_API_TOKEN=your_clickup_api_token_here
CLICKUP_WORKSPACE_ID=90148016204   # keep your current ID formatting
CLICKUP_SPACE_ID=90148016204       # optional - used by some helper functions
BACKEND_URL=http://127.0.0.1:8000  # optional override used by the frontend
ANTHROPIC_API_KEY=your_anthropic_key  # optional - used by the AI Estimator tab when no key is entered there
GEMINI_API_KEY=your_gemini_key        # optional - used by the AI Estimator tab when no key is entered there
```

Notes:

- `.env` is included in `.gitignore` to avoid accidentally committing secrets. If you previously committed a token, rotate it in ClickUp.
- You can create a `.env.example` with the same keys but no secret values for sharing config with teammates.
- The app opens on a sign-in screen. Team members enter their name exactly as it appears in ClickUp (or their ClickUp email). The first time, they create a password (at least 8 characters); after that they sign in with it. Whoever sets a name's password first owns it, so to reset a member's password, delete their entry from `data/accounts.json`. Passwords are stored hashed with scrypt; accounts and sessions live in `data/` (gitignored).
- Admins open **Sign in as admin** and enter the admin password. It is empty by default; set `VITE_ADMIN_PASSWORD` in `frontend/.env` to require one. That check runs in the browser, so it separates the two views but is not real access control.
- The team member page shows the day calendar with two boxes beside it (below it on narrow screens):
  - **Want more tasks?**, asked once a week (Monday to Sunday) with ↑ (open to more), – (happy as is) and ↓ (fewer). The box is highlighted until this week is answered, and shows the answers for earlier weeks. The admin **Team Capacity** tab shows each member's answer this week, last week, and over the past eight weeks.
  - **Assigned tasks**: the open ClickUp tasks assigned to that member, oldest first, with their space and list. Ticking a task marks it complete in ClickUp (it moves to the list's "closed" status, or its "done" status if there is no closed one); **Undo** puts it back in the status it had.
- The member page stays live without reloading: while it's on screen it re-checks ClickUp every 30 seconds (and right away when you switch back to the tab), so new deadlines, newly assigned tasks and time logged in ClickUp show up on their own. ClickUp webhooks could push changes instantly instead, but they need a public web address, not a backend on localhost.
- The calendar has **Day**, **Week** and **Month** views (the choice is remembered in the browser). The member's ClickUp task deadlines show in every view like all-day events, red once overdue; click one to open the task in ClickUp. In the month view each day shows its deadlines, total time tracked and first few entries; click a date to open that day.
- Click an empty spot on the calendar (or **+ Track time**) and a popover opens beside it, with an arrow pointing at the spot; nothing is added to the calendar until you save to log a block of time. Each block is for one of your assigned ClickUp tasks (required), and the task name is its title; the **Space** field shows the task's ClickUp space and filters the task list. Add details, adjust the times and mark it billable, or click a block to edit it. To delete an entry, click it and press **Delete** (or the Delete key); an **Undo** notice appears for a few seconds. Timers still running in ClickUp can be deleted the same way. Clicking a green activity stretch prefills its times.
- Every block is a real ClickUp time entry on the chosen task, logged for that member, so it counts in ClickUp and on the admin dashboard (reload the admin page to see new time). The calendar reads the member's time entries back from ClickUp, so time logged in ClickUp directly shows up too; timers still running in ClickUp show up to now and are stopped or edited in ClickUp. Logging time for other people needs `CLICKUP_API_TOKEN` to belong to a ClickUp Workspace Owner or Admin.
- The thin green bar on the right edge of the calendar shows when the computer was in use: it stays green the whole time the app is open in a tab, focused or not. In Chrome or Edge, the app asks on the first click to use the browser's Idle Detection API (also available from **Track the whole computer**); once allowed, the bar pauses after 10 minutes with no activity anywhere on the computer, with those idle 10 minutes cut off, and stops right away when the screen locks. A closed tab or sleeping computer records nothing. Activity is stored in that browser's `localStorage` for 30 days.

## Admin planner (forecasting, hours breakdown and staffing)

The admin site has four numbered tabs modelled on the Project Staffing Planner (F180), built to the *Time Tracking Admin: Forecasting & Hours Breakdown* spec. The Time Tracking tab (the admin home) also starts with a **Needs attention** panel.

- **Automatic ClickUp sync.** Nobody has to press a button. The backend syncs:
  - when it starts, and then every 15 minutes (changeable on the admin home; 0 turns it off)
  - whenever an admin opens the admin pages and the data is older than that
  - right away when ClickUp's webhook reports tracked time or task changes

  Open admin pages refresh themselves when a sync finishes. The webhook needs a public address for the backend and `CLICKUP_WEBHOOK_SECRET`; on localhost, the schedule and page-open syncs cover it.
- **Needs attention** (spec 1.5): when the last sync ran, the sync interval, an optional **Sync now** link, and a list of what needs fixing:
  - people with hours but no role
  - ClickUp Lists with hours but no project record
  - hours outside a project's dates
  - inactive people with recent hours

  After every sync, applied forecasts are re-run and the staffing allocation is rebuilt; a line in the sync log says what changed.
- **1 Resource Library**
  - **Roles**: name, code, group levels 1–3.
  - **People**: one per ClickUp user, with:
    - a main role with effective dates, so old hours stay on the old role
    - "also can do" roles, status, core member, employee or contractor
    - hours per week and a home project
  - **Project types**: add, rename and merge; each shows how many history projects it's built from.
  - **Clients & legacy data**:
    - a cutover date per client
    - linking a legacy Space to its Folder client
    - "Create history project from dates"
    - legacy team List → role mapping, which drives role suggestions
- **2 Projects & Baseline**
  - The project library, with forecast finish, FAC, variance and average/peak FTE.
  - "Set up" for ClickUp campaigns that have no project record yet.
  - Buttons: Won → Existing and Move to prospective.
  - Per project:
    - **Project**: the record.
    - **Baseline**: build from the project type, the client's past campaigns, past projects picked by hand, estimate by role (standard S-curve, front-loaded, back-loaded and flat shapes) or a Role/Week/Hours spreadsheet; preview, then replace all or only those roles; edit any week or role total.
    - **Budget**: original, approved, current and pending hours per role.
    - **Change orders**: with CSV download/upload.
- **3 Hours & Forecast**
  - **Actual hours**: project × role × person × week, billable and non-billable. Sort, filter, resize, export, and adjustment lines.
  - **Drill-down**: project → group → role → person by week, in hours or FTE.
  - **Manhour report**:
    - pick the fields and drag columns to reorder them
    - group by project, role or group level
    - export to CSV, print or save as PDF, and save as a favorite
  - **Forecast & charts**:
    - methods: remaining budget, typed hours to go, or the staffing plan
    - leave roles out of the forecast
    - Apply forecast, Back to original plan and Re-forecast all
    - weekly and cumulative charts of baseline, actual and forecast
- **4 Staffing Plan**
  - Settings.
  - Run allocation, Save as staffing plan, and Re-run with minimum changes.
  - Tiles: coverage, unfilled, idle, standby and re-mobilizations.
  - A **What to do** list, with **Approve take-over** buttons for core people who are free.
  - The week-by-week grid:
    - hand-typed cells are outlined and kept fixed
    - **Assign** on unfilled rows
    - cells over a person's weekly hours turn red
  - Plan vs forecast, with manual hours to go per role.
  - CSV export and re-import.

All of this is stored in SQLite at `data/planner.db` (gitignored; set `PLANNER_DB_PATH` to move it). SQLite is built into Python, so nothing extra is installed. ClickUp stays the source of truth for hours: the sync replaces the raw entries each time, and corrections are kept apart as adjustment lines.

Notes:

- Admin pages are behind the same browser-side admin password as the rest of the admin site, so the `/planner` API isn't access-controlled on its own. Keep the backend on a trusted network until real logins exist.
- On a serverless host such as Vercel, `data/` isn't kept between requests. The planner needs a backend with a persistent disk, or a database server, there.
- Set `PLANNER_AUTO_SYNC=0` to turn off the background ClickUp sync, for example while testing.

## Tests

```bash
python -m pip install -r requirements-dev.txt
python -m pytest
```

`tests/test_planner.py` drives the planner end to end with fake ClickUp data. It covers the sync, roles with effective dates, baselines from history, budgets and change orders, forecasts, staffing, legacy history ranges and adjustment lines.

## How the app fetches data

- The frontend requests spaces from `GET /spaces` on the backend.
- For each space it requests `GET /spaces/{space_id}/lists` to load lists.
- For each list it requests `GET /lists/{list_id}/tasks` to load tasks, then groups subtasks under parent tasks.

## Troubleshooting

- If npm reports `ENOENT` while opening `/.../clickup-timetracker/package.json`, make sure you are in the repository root and that the root `package.json` exists. The root `npm run dev` script forwards to the frontend. If you are on an older checkout without that file, update the checkout; alternatively run `cd frontend && npm run dev`.
- If the root `npm run dev` reports `vite: not found`, install the frontend dependencies from the repository root with `npm install --prefix frontend`, then retry `npm run dev`.
- If `npm run dev` reports `env: node: No such file or directory`, install a supported Node.js version and restart the terminal so `node` is on your `PATH`. Verify with `node --version` and `npm --version`, then run `npm install --prefix frontend` from the repository root.
- If the frontend shows stale content, hard-refresh the browser (Cmd/Ctrl+Shift+R) or open an Incognito window and unregister any Service Worker in DevTools.
- If you see CORS errors, ensure the backend is running and restarted after configuration changes. The backend allows the common Vite dev origins by default.
- If API responses are empty, confirm your `CLICKUP_API_TOKEN` and `CLICKUP_WORKSPACE_ID` values and that the token has the necessary permissions.
- The AI Estimator accepts Anthropic (`sk-ant-...`) or Gemini (`AIza...`) API keys. Restart FastAPI after changing server-side keys.

## Useful commands

```bash
# backend
uvicorn app.main:app --reload

# frontend (from the repository root)
npm run dev

# quickly check API from the repo root
curl http://127.0.0.1:8000/spaces
curl http://127.0.0.1:8000/spaces/<space_id>/lists
curl http://127.0.0.1:8000/lists/<list_id>/tasks
```

If you need the README expanded with deployment notes or CI steps, tell me what platform you plan to deploy to (e.g., Railway, Render, Docker) and I will add specific instructions.
