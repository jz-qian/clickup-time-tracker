import { useEffect, useState } from "react"
import { plannerApi, useAction, usePlanner } from "./plannerData.js"
import { Notice } from "./ui.jsx"

// Where each kind of check is fixed
const FIX = {
  no_role: ["resources", "Set their role"],
  unrecorded_project: ["projects", "Set up the project"],
  outside_dates: ["projects", "Check the dates"],
  inactive_with_hours: ["resources", "Check their status"],
}

// Admin home: ClickUp sync and the "Needs attention" list (spec 1.5)
function NeedsAttention({ onGo }) {
  const { reload } = usePlanner()
  const [overview, setOverview] = useState(null)
  const [interval, setIntervalMinutes] = useState("")
  const action = useAction()

  const load = async () => {
    const data = await plannerApi("/overview")
    setOverview(data)
    setIntervalMinutes(String(data.sync_interval_minutes))
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((err) => action.setError(err.message))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const sync = () => action.run(async () => {
    const result = await plannerApi("/sync", { method: "POST" })
    await load()
    await reload()
    return result
  }, (result) => (result.skipped ? result.skipped : result.log.join(" ")))

  return (
    <section className="planner card attention" aria-labelledby="attention-title">
      <div className="toolbar">
        <div>
          <h2 id="attention-title">Needs attention</h2>
          <p className="sub">
            {overview?.last_sync_at ? `Last ClickUp sync ${overview.last_sync_at.replace("T", " ")}.` : "Not synced with ClickUp yet."}{" "}
            {overview && `${overview.counts.entries.toLocaleString()} time entries, ${overview.counts.people} people, ${overview.counts.projects} projects, ${overview.counts.roles} roles.`}
          </p>
        </div>
        <div className="left">
          <button type="button" className="btn primary" disabled={action.busy} onClick={sync}>{action.busy ? "Syncing…" : "Sync with ClickUp now"}</button>
          <label className="sub">Sync every
            <input className="cell" type="number" min="0" value={interval} onChange={(e) => setIntervalMinutes(e.target.value)}
              onBlur={() => action.run(async () => {
                await plannerApi("/settings", { method: "PUT", body: { sync_interval_minutes: Number(interval) || 0 } })
                await load()
              })} />
            min (0 = off)
          </label>
        </div>
      </div>
      <Notice error={action.error} message={action.message} />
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
