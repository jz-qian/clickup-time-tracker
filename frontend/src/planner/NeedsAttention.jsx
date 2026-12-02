import { useState } from "react"
import { plannerApi, useAction, usePlanner } from "./plannerData.js"
import { Notice } from "./ui.jsx"

// Where each kind of check is fixed
const FIX = {
  no_role: ["resources", "Set their role"],
  unrecorded_project: ["projects", "Set up the project"],
  outside_dates: ["projects", "Check the dates"],
  inactive_with_hours: ["resources", "Check their status"],
}

function minutesAgo(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

// Admin home: automatic ClickUp sync status and the "Needs attention" list (spec 1.5)
function NeedsAttention({ onGo }) {
  const { overview, refreshOverview } = usePlanner()
  const [interval, setIntervalMinutes] = useState(null)
  const action = useAction()

  const syncNow = () => action.run(async () => {
    await plannerApi("/sync", { method: "POST" })
    await refreshOverview()
  })

  const minutes = interval ?? overview?.sync_interval_minutes ?? ""
  const status = !overview ? "Checking ClickUp sync…"
    : overview.sync_running || action.busy ? "Syncing with ClickUp…"
    : overview.last_sync_at ? `Synced with ClickUp ${minutesAgo(overview.last_sync_at)}.`
    : "Not synced with ClickUp yet."

  return (
    <section className="planner card attention" aria-labelledby="attention-title">
      <div className="toolbar">
        <div>
          <h2 id="attention-title">Needs attention</h2>
          <p className="sub" role="status">
            {status}{" "}
            {overview?.sync_interval_minutes > 0
              ? `Syncs automatically every ${overview.sync_interval_minutes} min and whenever ClickUp reports new time; pages update by themselves.`
              : "Automatic sync is off."}
          </p>
          {overview && (
            <p className="sub">
              {overview.counts.entries.toLocaleString()} time entries, {overview.counts.people} people,{" "}
              {overview.counts.projects} projects, {overview.counts.roles} roles.
            </p>
          )}
        </div>
        <div className="left">
          <label className="sub">Sync every
            <input className="cell" type="number" min="0" value={minutes} onChange={(e) => setIntervalMinutes(e.target.value)}
              onBlur={() => interval !== null && action.run(async () => {
                await plannerApi("/settings", { method: "PUT", body: { sync_interval_minutes: Number(interval) || 0 } })
                setIntervalMinutes(null)
                await refreshOverview()
              })} />
            min (0 = off)
          </label>
          <button type="button" className="linkbtn" disabled={action.busy || overview?.sync_running} onClick={syncNow}>Sync now</button>
        </div>
      </div>
      <Notice error={action.error} />
      {overview && (
        overview.checks.length ? (
          <ul className="checks">
            {overview.checks.map((check, i) => (
              <li key={i} className={`check-${check.kind}`}>
                {check.message}{" "}
                {FIX[check.kind] && onGo && (
                  <button type="button" className="linkbtn" onClick={() => onGo(FIX[check.kind][0])}>{FIX[check.kind][1]} →</button>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="good-text">All checks pass.</p>
      )}
      {overview?.sync_log.length > 0 && (
        <details>
          <summary className="sub">Sync log</summary>
          <ul className="plain sub">
            {overview.sync_log.map((line) => <li key={line.id}>{line.at.replace("T", " ")}: {line.message}</li>)}
          </ul>
        </details>
      )}
    </section>
  )
}

export default NeedsAttention
