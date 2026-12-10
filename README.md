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
- The app opens on a sign-in screen. Team members enter their name exactly as it appears in ClickUp (or their ClickUp email). The first time, they create a password (at least 8 characters); after that they sign in with it. Whoever sets a name's password first owns it. Passwords are stored hashed with scrypt: in the database at `DATABASE_URL` (or `POSTGRES_URL`) when one is set, in the `member_accounts` table, and otherwise in `data/accounts.json` (gitignored). To reset a member's password, delete their row or entry. Signing in gives the browser a signed token that's good for 30 days; any copy of the backend can check it without a lookup, so it works on Vercel. It's signed with `SESSION_SECRET`, or a secret derived from `CLICKUP_API_TOKEN` when that isn't set; changing either signs everyone out.
- Admins open **Sign in as admin** and enter the admin password. It is empty by default; set `VITE_ADMIN_PASSWORD` in `frontend/.env` to require one. That check runs in the browser, so it separates the two views but is not real access control.
- The team member page shows the day calendar with **Assigned tasks** beside it (below it on narrow screens): the open ClickUp tasks assigned to that member, oldest first, with their space and list. The search box above the list narrows it down by task name, space, list or status. Ticking a task marks it complete in ClickUp (it moves to the list's "closed" status, or its "done" status if there is no closed one); **Undo** puts it back in the status it had.
- The member page stays live without reloading: while it's on screen it re-checks ClickUp every 30 seconds (and right away when you switch back to the tab), so new deadlines, newly assigned tasks and time logged in ClickUp show up on their own. ClickUp webhooks could push changes instantly instead, but they need a public web address, not a backend on localhost.
- The calendar has **Day**, **Week** and **Month** views (the choice is remembered in the browser). The member's ClickUp task deadlines show in every view like all-day events, red once overdue; click one to open the task in ClickUp. In the month view each day shows its deadlines, total time tracked and first few entries; click a date to open that day.
- To log time, drag on the Day or Week calendar like in Google Calendar: press on an empty spot, drag down (or up) to the end time and let go. A block grows under the mouse as you drag, snapping to 15 minutes and showing the times and length; dragging near the top or bottom edge scrolls the calendar, and Escape cancels. When you let go, the block stays drawn and a popover opens beside it. A plain click on an empty spot (or **+ Track time**) starts an hour-long block instead, and on a touch screen a tap does. Changing the times in the popover moves the block, and it's saved to ClickUp only when you press **Save**.
- Each block is for one of your assigned ClickUp tasks (required), and the task name is its title. Pick the task by typing in the **ClickUp task** search box: every word you type has to appear in the task's name, space or list. Use the arrow keys and Enter, or click a result. The **Space** field shows the task's ClickUp space and narrows the search to it. Add details, adjust the times and mark it billable, or click a block to edit it. To delete an entry, click it and press **Delete** (or the Delete key); an **Undo** notice appears for a few seconds. Timers still running in ClickUp can be deleted the same way. Clicking a green activity stretch prefills its times.
- Every block is a real ClickUp time entry on the chosen task, logged for that member, so it counts in ClickUp and on the admin pages (they pick it up at the next sync). The calendar reads the member's time entries back from ClickUp, so time logged in ClickUp directly shows up too; timers still running in ClickUp show up to now and are stopped or edited in ClickUp. Logging time for other people needs `CLICKUP_API_TOKEN` to belong to a ClickUp Workspace Owner or Admin.
- The thin green bar on the right edge of the calendar shows when the computer was in use: it stays green the whole time the app is open in a tab, focused or not. In Chrome or Edge, the app asks on the first click to use the browser's Idle Detection API (also available from **Track the whole computer**); once allowed, the bar pauses after 10 minutes with no activity anywhere on the computer, with those idle 10 minutes cut off, and stops right away when the screen locks. A closed tab or sleeping computer records nothing. Activity is stored in that browser's `localStorage` for 30 days.

## Admin pages

The admin side is six tabs along the top bar. The bar also shows when ClickUp was last synced.

- **Hours**: every hour tracked in ClickUp.
  - Filter by date range (this week, last week, this or last month, last 30 or 90 days, this or last quarter, this or last year, all time, or custom dates), client, project, department (old-setup Spaces), person, billable or non-billable, and a text search.
  - Totals: total, billable and non-billable hours, and the billable share against the 80% target.
  - Group the table by person, project, client or department, then open any row to break it down by a second one (for example a project's hours by person). Click a column to sort.
  - **Task** shows the task list: every synced ClickUp task, with or without hours, with or without an assignee.
    - Subtasks sit under their parent task. Show or hide them all at once, or one parent at a time.
    - Each task shows its assignees, status, due date, estimate and hours in the chosen dates. A parent also shows the hours including its subtasks.
    - Open tasks missing an assignee, a due date or an estimate are flagged ⚑. The chips at the top count each kind; click one to list just those tasks.
    - Show open, closed or all tasks, or only tasks with hours in the chosen dates.
    - Time logged on no task, or on a task the sync didn't list, still shows up as its own flagged row.
  - **Export CSV** downloads what's on screen.
- **Capacity**: the company-wide week on one bar.
  - Billable and non-billable hours fill the bar out of the week's capacity, with the 80% billable target marked.
  - Move a week at a time with ‹ ›, jump to any week with the date picker, or click a week in the 12-week chart below to see it on the bar. The chart moves 12 weeks at a time with **Earlier** and **Later**, and shows each week's billable share of capacity.
  - The table shows each person's hours this week. Capacity is each person's hours per week (40 to start); change it there, or untick people who shouldn't count.
- **Settings**: how each ClickUp Space is organised (see **Old and new ClickUp setup** below).
- **Forecast**: can the team take on another project? It has an **Overview** and the three numbered planner pages.
  - **Overview** answers the question with a chart: the weekly workload before (grey) and after (blue) taking on new projects, against the capacity line and the 80% billable target. Above it, the busiest week and the weeks over capacity are compared, before and after. How the numbers are worked out is described under **How the forecast works** below.
    - **Possible new projects**: add one with a name, an optional project type, total hours, a start date and a length in weeks. Total hours and weeks start at the typical past project's size and length. Projects set up as *prospective* in Projects & Baseline with a baseline appear here too. Ticked projects are added to "after".
    - **Current work**: every project with hours in the last 8 weeks, showing how it's forecast, hours so far, its recent weekly average, hours to go, its end date and the hours in view. Type over hours to go or the end date to change a project's forecast, and use **Reset** to undo.
    - **What past projects tell us**: how many finished projects the forecast learned from, their typical length and size, and how they spread their hours from start to finish, overall and per project type.
  - **1 Resource Library**: roles, people, project types and clients, with legacy data import.
    - **People**: each person's role, status and hours per week. Pick a role from the dropdown, or choose **+ New role…** to type one that doesn't exist yet; it's added to Roles too. **Role history** is only needed when someone's role changed: each hour is booked to the role that applied on its date.
    - **Project types** are optional labels such as "Social campaign" or "Website build". Tag past projects with a type, and a new project of that type is forecast from the shape and role mix of those projects only. Without types, the forecast uses all past projects.
  - **2 Projects & Baseline**: project records linked to ClickUp Lists, with the baseline (from a project type's history, by role, or by hand), the budget and change orders.
  - **3 Hours & Forecast**: actual hours by project, role, person and week, the drill-down (each project opens into role groups, roles and people, with weeks as columns), the manhour report, and the per-project forecast with its charts.

  A collapsed **Needs attention** line above the three planner pages lists things to fix, such as people with no role or ClickUp Lists with no project record.

  #### How the forecast works

  The forecast learns from how past projects used their hours:

  1. **Past projects.** A ClickUp List with no hours logged for 8 weeks counts as finished. Lists with at least 10 h over at least 2 weeks are kept. For each finished project, the forecast records what share of its hours had been used at each point from start to finish. Averaging these shares gives the typical shape, for example a slow start, a busy middle and a tail. The typical length and size come from the same projects. Planner project types with history projects get their own shape.
  2. **Current projects.** For each project under way, the forecast works out how far through it is. The end is your end date if you typed one, otherwise the latest due date of its open ClickUp tasks, otherwise the typical length. It reads off the share of hours past projects had used by that point and scales up. For example, 40 h logged at a point where past projects were half done means about 40 h to go. Those hours are spread over the remaining weeks in the same shape. When a project has barely started (under 15% of the way), the typical size scaled to its length is used instead.
  3. **Ongoing work.** A project that has run past the typical length with nothing due, or more than twice the typical length (a retainer), carries on at its last 4 weeks' average, until its due date if it has one.
  4. **Planner projects.** A project with a baseline in Projects & Baseline, or an applied forecast in Hours & Forecast, uses that instead.
  5. **New projects.** Their total hours are spread over their weeks in the shape of their project type, or the overall shape.
  6. **Capacity.** Each week's capacity is everyone's hours per week. Former members, people unticked on the Capacity tab, and people marked Inactive or On leave in the Resource Library don't count.

  Until any project has finished, hours to go are spread evenly.
- **Archived clients**: one row per archived ClickUp space, with its dates, tasks done, hours, billable share, people, moved deadlines and late tasks. Search, sort, and open a client to see:
  - hours, the billable share, ClickUp estimates against logged hours, how long it ran and how often it was on time
  - hours, tasks and estimates per project (ClickUp List)
  - each person's role, tasks, hours and share
  - every deadline that moved or was missed, with the original deadline, the final deadline, how far and how often it moved, and when the task was finished

  The original deadline comes from ClickUp's webhook (`taskDueDateUpdated`), or from an "Original Due Date" custom field.
- **AI estimator**: estimates a new task's hours from similar completed tasks.

### Old and new ClickUp setup

The workspace has been organised two ways, and each Space follows one. Pick it per Space on the **Settings** tab; Spaces not picked use the default (new).

- **Old setup**: the Space is the client, its Folders are departments, and each List sorts that department's work. Projects show as "Department › List", and the Hours tab can filter and group by department.
- **New setup**: each Folder is a client and each List a project. Lists with no Folder, or in a Folder named "hidden", belong to the Space.

Every admin page follows the choice right away. The planner treats old-setup hours as legacy hours of the Space's client, as before.

### Automatic ClickUp sync

Nobody has to press a button. The backend copies people, time entries and tasks from ClickUp:

- when it starts, then every 15 minutes
- whenever an admin opens the admin pages and the data is older than that
- right away when ClickUp's webhook reports tracked time or task changes

Open admin tabs reload themselves when a sync finishes, and the archived clients summary is rebuilt after each sync. **Sync now** in the top bar is only for the impatient. The webhook needs a public address for the backend and `CLICKUP_WEBHOOK_SECRET`; on localhost, the schedule and page-open syncs cover it. If ClickUp's rate limit is hit, requests wait and retry.

The synced copy, each person's hours per week, roles, the forecast's projects and everything typed into the planner are stored in one database:

- **Postgres** when `DATABASE_URL` (or `POSTGRES_URL`) is set, the same database member accounts use. The tables are created on first use. Use this on Vercel.
- **SQLite** otherwise, at `data/planner.db` (gitignored; set `PLANNER_DB_PATH` to move it, or `DATA_DIR` to move all of `data/`).

ClickUp stays the source of truth: each sync replaces the copied hours and tasks. If some ClickUp Lists can't be read during a sync, their tasks keep their last synced copy instead of disappearing, and the sync log says which.

Notes:

- Admin pages are behind the browser-side admin password, so the `/admin` API isn't access-controlled on its own. Keep the backend on a trusted network until real logins exist.
- Set `ADMIN_AUTO_SYNC=0` to turn off the automatic sync, for example while testing.
- `GET /api/admin/health` (`/admin/health` locally) reports whether the ClickUp token and workspace are set, whether the data folder can be written, whether the backend thinks it's serverless, and when it last synced. It never shows secrets. Open it first when pages say they can't load.

### Deploying on Vercel

Vercel runs the backend as a serverless function. On Vercel the app:

- keeps its data in the Postgres database at `DATABASE_URL`. Without one it falls back to `/tmp/clickup-time-tracker`, which doesn't work well there (see below).
- runs no background threads. Instead it syncs with ClickUp when an admin page opens and the data is stale, when the ClickUp webhook calls, or on **Sync now**.
- doesn't rebuild the archive or AI estimator caches at startup.

Set `CLICKUP_API_TOKEN` and `CLICKUP_WORKSPACE_ID` in the Vercel project's environment variables. Don't set `VITE_API_URL` there unless the API is on another host: the frontend calls `/api` by default. A `VITE_API_URL` pointing at `http://127.0.0.1:8000` makes every request fail in the browser with "failed to fetch".

**Connect a database on Vercel.** Each request can land on a different serverless instance, each with its own `/tmp`. Without a shared database, a role saved on one instance isn't there on the next, so it seems to save and then be forgotten. Synced tasks also come and go between reloads, and member passwords are lost. Connect one in the Vercel project (**Storage → Create Database → Neon**, free tier), which adds `DATABASE_URL`, then redeploy. Member accounts, the planner and the synced ClickUp copy all use it. `/api/admin/health` shows `"planner_database": "postgres"` and `"member_accounts": "database"` once it's in use. Sign-in sessions don't need it: they're signed tokens.

## Design

Every page uses the same design tokens, in `frontend/src/index.css`:

- one system typeface
- one accent blue, which also marks billable hours (a lighter blue marks non-billable)
- neutral greys, and green, amber and red only where they mean something
- square corners

Shared pieces such as the top bar, panels, buttons, form fields, tables and stat tiles live in `App.css` (and `admin/admin.css` for the admin tabs), so new pages pick up the same look.

## Tests

```bash
python -m pip install -r requirements-dev.txt
python -m pytest
```

`tests/test_admin.py` drives the admin API with fake ClickUp data. It covers the sync, the hours breakdown by date range, capacity and the billable target, the history-based forecast (learning from finished projects, ongoing work, planner baselines and prospective projects), the health check, the automatic sync triggers, the archived client summary, the task list (subtasks, tasks missing details, Lists that fail to sync), capacity week picking and the old and new ClickUp setup.

The admin and planner tests run on SQLite. To run them on Postgres as well, point `TEST_DATABASE_URL` at a throwaway database; its `public` schema is wiped before each test:

```bash
TEST_DATABASE_URL=postgresql://localhost/clickup_test python -m pytest
``` `tests/test_planner.py` covers the three planner pages.

## How the app fetches data

- Team member pages call ClickUp through the backend (`/me/...`) and re-check every 30 seconds.
- Admin pages read the backend's synced copy of ClickUp (`/admin/...`), which the backend keeps current by itself (see **Automatic ClickUp sync**). The archived clients summary comes from `GET /archive-dashboard`.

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
