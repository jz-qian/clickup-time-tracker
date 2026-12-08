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

// How each current project's hours to go were worked out
const METHODS = {
  pattern: ["Past projects", "Hours to go and their spread come from how past projects used their hours."],
  even: ["Even spread", "No finished projects to learn from yet, so the hours are spread evenly."],
  ongoing: ["Ongoing", "Has run longer than a typical project with nothing due, so it carries on at its recent rate."],
  recent: ["Ongoing", "Carries on at its recent rate."],
  baseline: ["Planner baseline", "Uses the baseline set up in Projects & Baseline."],
  forecast: ["Planner forecast", "Uses the forecast applied in Hours & Forecast."],
}

function describe(summary, capacity) {
  if (!capacity) return "Set people's hours per week on the Capacity tab to compare against capacity."
  if (!summary.weeks_over_capacity) return `Never over capacity. Busiest week: ${fmtPct(summary.peak_ratio)} (${fmtDate(summary.peak_week, { short: true })}).`
  return `Over capacity in ${summary.weeks_over_capacity} week${summary.weeks_over_capacity === 1 ? "" : "s"}, from ${fmtDate(summary.first_week_over, { short: true })}. Busiest week: ${fmtPct(summary.peak_ratio)}.`
}

// The typical past project's shape: share of its hours in each tenth of its length
function ShapeBars({ shape, label }) {
  if (!shape) return null
  const max = Math.max(...shape, 0.0001)
  return (
    <span className="shape-bars" role="img" aria-label={label}>
      {shape.map((share, i) => (
        <span key={i} title={`${i * 10}–${i * 10 + 10}% of the way through: ${fmtPct(share)} of the hours`}>
          <i style={{ height: `${(share / max) * 100}%` }} />
        </span>
      ))}
    </span>
  )
}

function profileFor(data, typeId) {
  return (typeId && data.type_profiles[typeId]) || data.history
}

function newProspect(profile) {
  return {
    name: "",
    type_id: "",
    total_hours: profile?.avg_hours ? String(Math.round(profile.avg_hours)) : "",
    start_date: isoDate(addDays(mondayOf(new Date()), 14)),
    weeks: profile?.avg_weeks ? String(Math.round(profile.avg_weeks)) : "12",
  }
}

function prospectBody(draft) {
  return {
    name: draft.name,
    type_id: draft.type_id === "" || draft.type_id === null ? null : Number(draft.type_id),
    total_hours: Number(draft.total_hours),
    start_date: draft.start_date,
    weeks: Number(draft.weeks),
    included: draft.included ?? true,
  }
}

function TypeSelect({ types, value, onChange, label }) {
  return (
    <select className="control" aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
      <option value="">Any project</option>
      {Object.entries(types).map(([id, type]) => <option key={id} value={id}>{type.name}</option>)}
    </select>
  )
}

function AddProspect({ data, onAdded }) {
  const [draft, setDraft] = useState(() => newProspect(data.history))
  const [touched, setTouched] = useState({})
  const action = useAction(onAdded)
  const set = (name) => (e) => {
    setTouched({ ...touched, [name]: true })
    setDraft({ ...draft, [name]: e.target.value })
  }

  // Picking a type fills in that type's typical size and length, unless typed over
  const setType = (typeId) => {
    const profile = profileFor(data, typeId)
    setDraft({
      ...draft,
      type_id: typeId,
      total_hours: touched.total_hours || !profile.avg_hours ? draft.total_hours : String(Math.round(profile.avg_hours)),
      weeks: touched.weeks || !profile.avg_weeks ? draft.weeks : String(Math.round(profile.avg_weeks)),
    })
  }

  const submit = async (event) => {
    event.preventDefault()
    const result = await action.run(() => adminApi("/forecast/prospects", { method: "POST", body: prospectBody(draft) }))
    if (result) {
      setDraft(newProspect(data.history))
      setTouched({})
    }
  }

  const profile = profileFor(data, draft.type_id)
  return (
    <form className="add-form" onSubmit={submit}>
      <label className="field grow"><span>New project</span><input className="control" value={draft.name} onChange={set("name")} placeholder="e.g. Acme rebrand" required /></label>
      {Object.keys(data.type_profiles).length > 0 && (
        <label className="field"><span>Type</span><TypeSelect types={data.type_profiles} value={draft.type_id} onChange={setType} label="Project type" /></label>
      )}
      <label className="field"><span>Total hours</span><input className="control" type="number" min="1" value={draft.total_hours} onChange={set("total_hours")} required /></label>
      <label className="field"><span>Starts</span><input className="control" type="date" value={draft.start_date} onChange={set("start_date")} required /></label>
      <label className="field"><span>Weeks</span><input className="control" type="number" min="1" value={draft.weeks} onChange={set("weeks")} required /></label>
      <button type="submit" className="primary-button" disabled={action.busy}>Add to forecast</button>
      <p className="small muted full">
        {profile.count
          ? `A typical ${data.type_profiles[draft.type_id]?.name.toLowerCase() || "past"} project ran ${Math.round(profile.avg_weeks)} weeks and took ${fmtHours(profile.avg_hours, 0)}. The hours are spread the way those projects used theirs.`
          : "No finished projects to learn from yet, so the hours are spread evenly."}
      </p>
      {action.error && <p className="cell-error full" role="alert">{action.error}</p>}
    </form>
  )
}

// A quick "what if" project: editable in place
function QuickProspectRow({ prospect, types, onChanged }) {
  const action = useAction(onChanged)
  const [draft, setDraft] = useState({ ...prospect, type_id: prospect.type_id ?? "" })
  const save = (changes) => {
    const next = { ...draft, ...changes }
    setDraft(next)
    return action.run(() => adminApi(`/forecast/prospects/${prospect.id}`, { method: "PUT", body: prospectBody(next) }))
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
      <td><input type="checkbox" aria-label={`Include ${prospect.name}`} checked={draft.included} onChange={(e) => save({ included: e.target.checked })} /></td>
      <td>{field("name", { "aria-label": "Name", className: "control cell-input wide" })}</td>
      <td>
        {Object.keys(types).length > 0
          ? <TypeSelect types={types} value={draft.type_id} onChange={(value) => save({ type_id: value })} label={`${prospect.name} type`} />
          : <span className="muted">-</span>}
      </td>
      <td className="num">{field("total_hours", { type: "number", min: "1", "aria-label": "Total hours" })}</td>
      <td>{field("start_date", { type: "date", "aria-label": "Start date", className: "control cell-input date" })}</td>
      <td className="num">{field("weeks", { type: "number", min: "1", "aria-label": "Weeks" })}</td>
      <td className="num">{fmtHours(Math.max(...prospect.by_week, 0))}</td>
      <td>
        <button type="button" className="link-button danger" disabled={action.busy} onClick={() => action.run(() => adminApi(`/forecast/prospects/${prospect.id}`, { method: "DELETE" }))}>
          Remove
        </button>
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
    </tr>
  )
}

// A prospective project from Projects & Baseline: its baseline gives the hours
function PlannerProspectRow({ prospect, onChanged, onOpen }) {
  const action = useAction(onChanged)
  const toggle = (included) => action.run(() => adminApi(`/forecast/planner-prospects/${encodeURIComponent(prospect.id)}`, { method: "PUT", body: { included } }))
  return (
    <tr className={prospect.included ? undefined : "row-muted"}>
      <td><input type="checkbox" aria-label={`Include ${prospect.name}`} checked={prospect.included} disabled={action.busy} onChange={(e) => toggle(e.target.checked)} /></td>
      <td>
        <span className="cell-name">{prospect.name}</span>
        <span className="cell-detail">From Projects &amp; Baseline</span>
      </td>
      <td><span className="muted">Baseline</span></td>
      <td className="num">{fmtHours(prospect.total_hours, 0)}</td>
      <td>{fmtDate(prospect.start_date, { short: true })}</td>
      <td className="num">{prospect.weeks}</td>
      <td className="num">{fmtHours(Math.max(...prospect.by_week, 0))}</td>
      <td>
        <button type="button" className="link-button" onClick={() => onOpen(prospect.id)}>Edit baseline</button>
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
    </tr>
  )
}

// A current project: how it's forecast, hours to go and end date. Typing over
// either keeps your number until you reset it.
function ProjectRow({ project, horizon, onChanged, onOpen }) {
  const action = useAction(onChanged)
  const [toGo, setToGo] = useState(project.hours_to_go === null ? "" : String(project.hours_to_go))
  const [end, setEnd] = useState(project.end_date || "")
  const [label, help] = METHODS[project.method] || [project.method, ""]
  const fromPlanner = project.method === "baseline" || project.method === "forecast"
  const ongoing = project.method === "ongoing" || project.method === "recent"

  const save = (body) => action.run(() => adminApi(`/forecast/projects/${encodeURIComponent(project.id)}`, {
    method: "PUT",
    body: {
      hours_to_go: project.hours_to_go_changed ? project.hours_to_go : null,
      end_date: project.end_date_changed ? project.end_date : null,
      ...body,
    },
  }))
  const changed = project.hours_to_go_changed || project.end_date_changed
  const ahead = project.by_week.reduce((sum, h) => sum + h, 0)

  return (
    <tr>
      <td><span className="cell-name">{project.name}</span><span className="cell-detail">{project.client}</span></td>
      <td>
        <span className={`method method-${project.method}`} title={help}>{label}</span>
        {project.method === "pattern" && project.share_done !== undefined && (
          <span className="cell-detail">About {fmtPct(project.share_done)} done</span>
        )}
      </td>
      <td className="num">{fmtHours(project.hours_so_far, 0)}</td>
      <td className="num">{fmtHours(project.recent_weekly_hours)}</td>
      <td className="num">
        {fromPlanner || ongoing ? (
          <span>{ongoing ? `${fmtHours(project.weekly_rate)} / wk` : fmtHours(project.hours_to_go, 0)}</span>
        ) : (
          <input
            className="control cell-input"
            type="number"
            min="0"
            aria-label={`${project.name} hours to go`}
            value={toGo}
            onChange={(e) => setToGo(e.target.value)}
            onBlur={() => {
              if (toGo === "" || Number(toGo) < 0) setToGo(String(project.hours_to_go))
              else if (Number(toGo) !== project.hours_to_go) save({ hours_to_go: Number(toGo) })
            }}
          />
        )}
      </td>
      <td>
        {fromPlanner ? (
          <span>{fmtDate(project.end_date, { short: true })}</span>
        ) : (
          <>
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
              {project.end_date_changed ? "Set by you"
                : project.auto_end_date ? "Last open task's due date"
                : ongoing ? "No end in sight"
                : "Typical project length"}
            </span>
          </>
        )}
      </td>
      <td className="num">{fmtHours(ahead, 0)}<span className="cell-detail">next {horizon} wk</span></td>
      <td>
        {fromPlanner && <button type="button" className="link-button" onClick={() => onOpen(project.planner_project_id)}>Open in planner</button>}
        {changed && (
          <button type="button" className="link-button" disabled={action.busy} onClick={() => save({ hours_to_go: null, end_date: null })}>
            Reset
          </button>
        )}
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
    </tr>
  )
}

function HistoryPanel({ data }) {
  const { history, type_profiles: types } = data
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>What past projects tell us</h2>
        <span className="muted small">A List counts as finished after {data.finished_after_weeks} weeks with no hours</span>
      </div>
      <div className="panel-body">
        {history.count ? (
          <>
            <div className="history-summary">
              <Stat label="Finished projects" value={history.count} />
              <Stat label="Typical length" value={`${Math.round(history.avg_weeks)} weeks`} />
              <Stat label="Typical size" value={fmtHours(history.avg_hours, 0)} />
              <div className="stat">
                <span className="stat-label">How the hours were spread</span>
                <ShapeBars shape={history.shape} label="Share of hours in each tenth of a typical project" />
                <span className="stat-note">start → finish</span>
              </div>
            </div>
            <p className="small muted">
              For a project under way, the forecast works out how far through it is (from its end date, or the typical length),
              reads off what share of the hours past projects had used by then, and scales up: 40 h logged when past projects
              were half done means about 40 h to go. Those hours are spread over the weeks left in the same shape.
              Projects with a baseline in Projects &amp; Baseline use that instead.
            </p>
          </>
        ) : (
          <p className="small muted">
            No finished projects yet. Until there are, hours to go are spread evenly, and work with no end date carries on at its last {data.recent_weeks} weeks' rate.
          </p>
        )}
        {Object.keys(types).length > 0 && (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr><th>Project type</th><th>Learned from</th><th className="num">Typical weeks</th><th className="num">Typical hours</th><th>Shape</th></tr>
              </thead>
              <tbody>
                {Object.entries(types).map(([id, type]) => (
                  <tr key={id}>
                    <td>{type.name}</td>
                    <td className="muted">{type.source === "type" ? `${type.count} project${type.count === 1 ? "" : "s"} of this type` : "All past projects"}</td>
                    <td className="num">{type.avg_weeks ? Math.round(type.avg_weeks) : "-"}</td>
                    <td className="num">{fmtHours(type.avg_hours, 0)}</td>
                    <td><ShapeBars shape={type.shape} label={`${type.name} shape`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {history.projects?.length > 0 && (
          <details className="small">
            <summary>Finished projects used ({history.projects.length})</summary>
            <p className="muted">{history.projects.join(", ")}</p>
          </details>
        )}
      </div>
    </section>
  )
}

function ForecastOverview({ onOpenProject }) {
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
              <p className="eyebrow">After {included.length ? `taking on ${included.map((p) => p.name).join(", ")}` : "(tick a project below)"}</p>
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
          <AddProspect data={data} onAdded={reload} />
        </div>
        {data.prospects.length > 0 && (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Include</th>
                  <th>Project</th>
                  <th>Type</th>
                  <th className="num">Total hours</th>
                  <th>Starts</th>
                  <th className="num">Weeks</th>
                  <th className="num">Busiest week</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.prospects.map((p) => p.kind === "planner"
                  ? <PlannerProspectRow key={`planner-${p.id}`} prospect={p} onChanged={reload} onOpen={onOpenProject} />
                  : <QuickProspectRow key={`${p.id}-${p.included}-${p.total_hours}-${p.start_date}-${p.weeks}-${p.name}-${p.type_id}`} prospect={p} types={data.type_profiles} onChanged={reload} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Current work</h2>
          <span className="muted small">Type over hours to go or the end date to change a project's forecast</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Forecast from</th>
                <th className="num">Hours so far</th>
                <th className="num">Last {data.recent_weeks} wk avg</th>
                <th className="num">Hours to go</th>
                <th>Ends</th>
                <th className="num">In view</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.projects.length === 0 && <tr><td colSpan={8} className="empty-state">No current work: nothing logged in the last {data.finished_after_weeks} weeks.</td></tr>}
              {data.projects.map((p) => (
                <ProjectRow
                  key={`${p.id}-${p.method}-${p.hours_to_go}-${p.end_date}-${p.hours_to_go_changed}-${p.end_date_changed}`}
                  project={p}
                  horizon={data.weeks.length}
                  onChanged={reload}
                  onOpen={onOpenProject}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <HistoryPanel data={data} />
    </>
  )
}

export default ForecastOverview
