import { useState } from "react"
import ForecastChart from "./ForecastChart.jsx"
import { adminApi, useAction, useAdminData } from "./adminData.js"
import { addDays, fmtDate, fmtHours, fmtPct, isoDate, mondayOf } from "./format.js"
import { Loading, Notice, Segmented, Stat } from "./ui.jsx"

const HORIZONS = [
  { id: "12", label: "12 weeks" },
  { id: "26", label: "6 months" },
  { id: "52", label: "1 year" },
]

const EMPTY_PROSPECT = () => ({
  name: "",
  weekly_hours: "",
  start_date: isoDate(addDays(mondayOf(new Date()), 14)),
  weeks: "12",
})

function describe(summary, capacity) {
  if (!capacity) return "Set people's hours per week on the Capacity tab to compare against capacity."
  if (!summary.weeks_over_capacity) return `Never over capacity. Busiest week: ${fmtPct(summary.peak_ratio)} (${fmtDate(summary.peak_week, { short: true })}).`
  return `Over capacity in ${summary.weeks_over_capacity} week${summary.weeks_over_capacity === 1 ? "" : "s"}, from ${fmtDate(summary.first_week_over, { short: true })}. Busiest week: ${fmtPct(summary.peak_ratio)}.`
}

// A possible new project: tick it to add it to "after"
function ProspectRow({ prospect, onChanged }) {
  const action = useAction(onChanged)
  const [draft, setDraft] = useState(prospect)
  const save = (changes) => {
    const next = { ...draft, ...changes }
    setDraft(next)
    return action.run(() => adminApi(`/forecast/prospects/${prospect.id}`, {
      method: "PUT",
      body: { ...next, weekly_hours: Number(next.weekly_hours), weeks: Number(next.weeks) },
    }))
  }
  const field = (name, props) => (
    <input
      className="control cell-input"
      value={draft[name]}
      onChange={(e) => setDraft({ ...draft, [name]: e.target.value })}
      onBlur={() => String(draft[name]) !== String(prospect[name]) && save({})}
      {...props}
    />
  )

  return (
    <tr className={draft.included ? undefined : "row-muted"}>
      <td>
        <input type="checkbox" aria-label={`Include ${prospect.name}`} checked={draft.included} onChange={(e) => save({ included: e.target.checked })} />
      </td>
      <td>{field("name", { "aria-label": "Name", className: "control cell-input wide" })}</td>
      <td className="num">{field("weekly_hours", { type: "number", min: "1", "aria-label": "Hours per week" })}</td>
      <td>{field("start_date", { type: "date", "aria-label": "Start date", className: "control cell-input date" })}</td>
      <td className="num">{field("weeks", { type: "number", min: "1", "aria-label": "Weeks" })}</td>
      <td className="num">{fmtHours(Number(draft.weekly_hours) * Number(draft.weeks), 0)}</td>
      <td>
        <button type="button" className="link-button danger" disabled={action.busy} onClick={() => action.run(() => adminApi(`/forecast/prospects/${prospect.id}`, { method: "DELETE" }))}>
          Remove
        </button>
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
    </tr>
  )
}

function AddProspect({ onAdded }) {
  const [draft, setDraft] = useState(EMPTY_PROSPECT)
  const action = useAction(onAdded)
  const set = (name) => (e) => setDraft({ ...draft, [name]: e.target.value })

  const submit = async (event) => {
    event.preventDefault()
    const result = await action.run(() => adminApi("/forecast/prospects", {
      method: "POST",
      body: { ...draft, weekly_hours: Number(draft.weekly_hours), weeks: Number(draft.weeks), included: true },
    }))
    if (result) setDraft(EMPTY_PROSPECT())
  }

  return (
    <form className="add-form" onSubmit={submit}>
      <label className="field grow"><span>New project</span><input value={draft.name} onChange={set("name")} placeholder="e.g. Acme rebrand" required /></label>
      <label className="field"><span>Hours per week</span><input type="number" min="1" value={draft.weekly_hours} onChange={set("weekly_hours")} required /></label>
      <label className="field"><span>Starts</span><input type="date" value={draft.start_date} onChange={set("start_date")} required /></label>
      <label className="field"><span>Weeks</span><input type="number" min="1" value={draft.weeks} onChange={set("weeks")} required /></label>
      <button type="submit" className="primary-button" disabled={action.busy}>Add to forecast</button>
      {action.error && <p className="cell-error full" role="alert">{action.error}</p>}
    </form>
  )
}

// A current project's expected hours per week and end date. Both start
// from ClickUp; typing over one keeps your number until you reset it.
function ProjectRow({ project, onChanged }) {
  const action = useAction(onChanged)
  const [hours, setHours] = useState(String(project.weekly_hours))
  const [end, setEnd] = useState(project.end_date || "")

  const save = (body) => action.run(() => adminApi(`/forecast/projects/${encodeURIComponent(project.id)}`, {
    method: "PUT",
    body: {
      weekly_hours: project.weekly_hours_changed ? project.weekly_hours : null,
      end_date: project.end_date_changed ? project.end_date : null,
      ...body,
    },
  }))
  const changed = project.weekly_hours_changed || project.end_date_changed

  return (
    <tr>
      <td><span className="cell-name">{project.name}</span><span className="cell-detail">{project.client}</span></td>
      <td className="num">{fmtHours(project.recent_weekly_hours)}</td>
      <td className="num">
        <input
          className="control cell-input"
          type="number"
          min="0"
          aria-label={`${project.name} hours per week`}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          onBlur={() => {
            if (hours === "" || Number(hours) < 0) setHours(String(project.weekly_hours))
            else if (Number(hours) !== project.weekly_hours) save({ weekly_hours: Number(hours) })
          }}
        />
      </td>
      <td>
        <input
          className="control cell-input date"
          type="date"
          aria-label={`${project.name} end date`}
          value={end}
          onChange={(e) => {
            setEnd(e.target.value)
            if (e.target.value !== (project.end_date || "")) save({ end_date: e.target.value || null })
          }}
        />
        <span className="cell-detail">
          {project.end_date_changed ? "Set by you" : project.auto_end_date ? "Last open task's due date" : "No due dates, so it runs on"}
        </span>
      </td>
      <td>
        {changed && (
          <button type="button" className="link-button" disabled={action.busy} onClick={() => save({ weekly_hours: null, end_date: null })}>
            Reset to ClickUp
          </button>
        )}
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
    </tr>
  )
}

function ForecastTab() {
  const [horizon, setHorizon] = useState("26")
  const { data, error, reload } = useAdminData(`/forecast?weeks=${horizon}`)

  if (!data) return error ? <Notice error={error} /> : <Loading what="the forecast" />

  const { summary, capacity, billable_target_ratio: targetRatio } = data
  const included = data.prospects.filter((p) => p.included)
  const changes = summary.after.weeks_over_capacity - summary.before.weeks_over_capacity

  return (
    <>
      <Notice error={error} />
      <section className="panel">
        <div className="panel-header">
          <h2>Can we take on more work?</h2>
          <Segmented options={HORIZONS} value={horizon} onChange={setHorizon} label="How far ahead" />
        </div>
        <div className="panel-body">
          <div className="compare">
            <div className="compare-col">
              <p className="eyebrow">Before</p>
              <Stat label="Busiest week" value={fmtPct(summary.before.peak_ratio)} note="of capacity" tone={summary.before.weeks_over_capacity ? "bad" : undefined} />
              <p className="small">{describe(summary.before, capacity)}</p>
            </div>
            <div className="compare-col">
              <p className="eyebrow">After {included.length ? `taking on ${included.map((p) => p.name).join(", ")}` : "(add a project below)"}</p>
              <Stat label="Busiest week" value={fmtPct(summary.after.peak_ratio)} note="of capacity" tone={summary.after.weeks_over_capacity ? "bad" : included.length ? "good" : undefined} />
              <p className="small">
                {included.length === 0 ? "Same as before." : describe(summary.after, capacity)}
                {included.length > 0 && changes > 0 && ` That's ${changes} more week${changes === 1 ? "" : "s"} over capacity than now.`}
              </p>
            </div>
          </div>
          <ForecastChart weeks={data.weeks} before={data.before} after={data.after} capacity={capacity} targetRatio={targetRatio} />
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Possible new projects</h2>
          <span className="muted small">Ticked projects are added to “after”</span>
        </div>
        <div className="panel-body">
          <AddProspect onAdded={reload} />
        </div>
        {data.prospects.length > 0 && (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Include</th>
                  <th>Project</th>
                  <th className="num">Hours / week</th>
                  <th>Starts</th>
                  <th className="num">Weeks</th>
                  <th className="num">Total</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.prospects.map((p) => <ProspectRow key={`${p.id}-${p.included}-${p.weekly_hours}-${p.start_date}-${p.weeks}-${p.name}`} prospect={p} onChanged={reload} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Current work</h2>
          <span className="muted small">
            Each project keeps its average of the last {data.lookback_weeks} weeks until its last open task is due. Type over either number to change it.
          </span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Project</th>
                <th className="num">Last {data.lookback_weeks} weeks</th>
                <th className="num">Hours / week</th>
                <th>Ends</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.projects.length === 0 && <tr><td colSpan={5} className="empty-state">No hours logged in the last {data.lookback_weeks} weeks.</td></tr>}
              {data.projects.map((p) => (
                <ProjectRow key={`${p.id}-${p.weekly_hours}-${p.end_date}-${p.weekly_hours_changed}-${p.end_date_changed}`} project={p} onChanged={reload} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

export default ForecastTab
