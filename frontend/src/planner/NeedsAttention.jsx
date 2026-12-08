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

// Checks that need fixing in the planner (spec 1.5), shown above each planner page
function NeedsAttention({ onGo }) {
  const { overview, refreshOverview } = usePlanner()
  const [interval, setIntervalMinutes] = useState(null)
  const action = useAction()

  const minutes = interval ?? overview?.sync_interval_minutes ?? ""
  const checks = overview?.checks ?? []

  // Collapsed to one line unless there's only a little to fix, so the
  // planner page below stays in view. Sync status is in the top bar.
  return (
    <details className="planner card attention" open={checks.length > 0 && checks.length <= 3}>
      <summary>
        <h2>Needs attention</h2>{" "}
        <span className={checks.length ? "warn-text" : "good-text"}>
          {!overview ? "checking…" : checks.length ? `${checks.length} thing${checks.length === 1 ? "" : "s"} to fix` : "all checks pass"}
        </span>
        {overview && (
          <span className="sub">
            {" "}· {overview.counts.entries.toLocaleString()} time entries, {overview.counts.people} people,{" "}
            {overview.counts.projects} planner projects, {overview.counts.roles} roles
          </span>
        )}
      </summary>
      <Notice error={action.error} />
      {checks.length > 0 && (
        <ul className="checks">
          {checks.map((check, i) => (
            <li key={i} className={`check-${check.kind}`}>
              {check.message}{" "}
              {FIX[check.kind] && onGo && (
                <button type="button" className="linkbtn" onClick={() => onGo(FIX[check.kind][0])}>{FIX[check.kind][1]} →</button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="left sub">
        <label>Sync with ClickUp every
          <input className="cell" type="number" min="0" value={minutes} onChange={(e) => setIntervalMinutes(e.target.value)}
            onBlur={() => interval !== null && action.run(async () => {
              await plannerApi("/settings", { method: "PUT", body: { sync_interval_minutes: Number(interval) || 0 } })
              setIntervalMinutes(null)
              await refreshOverview()
            })} />
          min (0 = only on ClickUp webhooks and page opens)
        </label>
      </div>
      {overview?.sync_log.length > 0 && (
        <details>
          <summary className="sub">Sync log</summary>
          <ul className="plain sub">
            {overview.sync_log.map((line) => <li key={line.id}>{line.at.replace("T", " ")}: {line.message}</li>)}
          </ul>
        </details>
      )}
    </details>
  )
}

export default NeedsAttention
