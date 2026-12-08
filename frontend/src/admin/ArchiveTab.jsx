import { Fragment, useEffect, useState } from "react"
import { apiFetch } from "../api.js"
import { useSync } from "./adminData.js"
import { fmtDate, fmtHours, fmtPct, ratio } from "./format.js"
import { HoursBar, Loading, Notice, Stat } from "./ui.jsx"

const SORTS = [
  { id: "recent", label: "Most recent", by: (c) => c.last_activity || "", dir: -1 },
  { id: "hours", label: "Most hours", by: (c) => c.hours, dir: -1 },
  { id: "moved", label: "Most moved deadlines", by: (c) => c.moved_deadline_count, dir: -1 },
  { id: "name", label: "Name", by: (c) => c.name.toLowerCase(), dir: 1 },
]

function weeksBetween(first, last) {
  if (!first || !last) return null
  return Math.max(1, Math.round((new Date(last) - new Date(first)) / (7 * 86_400_000)))
}

// Archived clients load slowly (every task and entry), so the backend keeps
// a copy it rebuilds after each ClickUp sync. Reload when a sync finishes.
function useArchive() {
  const { syncedAt } = useSync()
  const [state, setState] = useState({ data: null, error: null })
  useEffect(() => {
    let cancelled = false
    apiFetch("/archive-dashboard")
      .then((data) => !cancelled && setState({ data, error: null }))
      .catch((error) => !cancelled && setState((current) => ({ ...current, error: error.message })))
    return () => { cancelled = true }
  }, [syncedAt])
  return state
}

function ClientDetail({ client }) {
  const weeks = weeksBetween(client.first_activity, client.last_activity)
  const maxProject = Math.max(0, ...client.projects.map((p) => p.hours))
  const deadlines = [...client.deadline_changes].sort((a, b) => (b.days_moved ?? 0) - (a.days_moved ?? 0))

  return (
    <div className="client-detail">
      <div className="stat-row flush">
        <Stat label="Hours" value={fmtHours(client.hours)} note={`${fmtHours(client.billable_hours)} billable · ${fmtHours(client.non_billable_hours)} non-billable`} />
        <Stat label="Billable share" value={fmtPct(ratio(client.billable_hours, client.hours))} />
        <Stat label="Estimated" value={fmtHours(client.estimated_hours)} note={client.estimated_hours ? `Logged hours were ${fmtPct(ratio(client.hours, client.estimated_hours))} of it` : "No ClickUp estimates"} />
        <Stat label="Ran for" value={weeks ? `${weeks} weeks` : "–"} note={weeks ? `${fmtHours(client.hours / weeks)} per week` : undefined} />
        <Stat
          label="On time"
          value={fmtPct(client.on_time_rate)}
          note={`${client.late_task_count} of ${client.tasks_with_due_date} tasks with a deadline finished late`}
          tone={client.on_time_rate === null ? undefined : client.on_time_rate >= 0.9 ? "good" : "warn"}
        />
      </div>

      <div className="detail-grid">
        <div>
          <h3>Projects</h3>
          <table className="data-table compact">
            <thead>
              <tr><th>Project</th><th className="num">Tasks done</th><th className="num">Hours</th><th className="num">Billable</th><th className="num">Estimate</th><th className="bar-col" /></tr>
            </thead>
            <tbody>
              {client.projects.length === 0 && <tr><td colSpan={6} className="muted">None</td></tr>}
              {client.projects.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td className="num">{p.completed_task_count} / {p.task_count}</td>
                  <td className="num strong">{fmtHours(p.hours)}</td>
                  <td className="num">{fmtHours(p.billable_hours)}</td>
                  <td className="num">{fmtHours(p.estimated_hours || null)}</td>
                  <td className="bar-col"><HoursBar billable={p.billable_hours} total={p.hours} max={maxProject} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3>People</h3>
          <table className="data-table compact">
            <thead>
              <tr><th>Person</th><th>Role</th><th className="num">Tasks</th><th className="num">Hours</th><th className="num">Share</th></tr>
            </thead>
            <tbody>
              {client.people.length === 0 && <tr><td colSpan={5} className="muted">None</td></tr>}
              {client.people.map((person) => (
                <tr key={person.id}>
                  <td>{person.name}{person.is_top_contributor && <span className="tag tag-open">Top</span>}</td>
                  <td className="muted">{person.actual_role || person.workspace_role}</td>
                  <td className="num">{person.tasks_assigned}</td>
                  <td className="num strong">{fmtHours(person.hours)}</td>
                  <td className="num">{fmtPct(person.share_of_hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <h3>Deadlines that moved or were missed</h3>
      {deadlines.length === 0 ? <p className="muted small">Every deadline held.</p> : (
        <div className="table-scroll">
          <table className="data-table compact">
            <thead>
              <tr>
                <th>Task</th>
                <th>Project</th>
                <th>Original deadline</th>
                <th>Final deadline</th>
                <th className="num">Moved by</th>
                <th className="num">Times moved</th>
                <th>Finished</th>
              </tr>
            </thead>
            <tbody>
              {deadlines.map((d) => (
                <tr key={d.task_id}>
                  <td>{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.task_name}</a> : d.task_name}</td>
                  <td className="muted">{d.list_name || "–"}</td>
                  <td>{fmtDate(d.original_due_date)}</td>
                  <td>{fmtDate(d.current_due_date)}</td>
                  <td className="num">{d.days_moved === null ? "–" : `${d.days_moved > 0 ? "+" : ""}${d.days_moved} days`}</td>
                  <td className="num">{d.times_moved || "–"}</td>
                  <td>
                    {d.completed_date ? fmtDate(d.completed_date) : "Not finished"}
                    {d.finished_late && <span className="tag tag-bad">Late</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function ArchiveTab() {
  const { data, error } = useArchive()
  const [search, setSearch] = useState("")
  const [sortId, setSortId] = useState("recent")
  const [openId, setOpenId] = useState(null)

  if (!data) return error ? <Notice error={error} /> : <Loading what="archived clients (this can take a minute the first time)" />

  const { totals } = data
  const sort = SORTS.find((s) => s.id === sortId)
  const needle = search.trim().toLowerCase()
  const clients = data.clients
    .filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.people.some((p) => p.name.toLowerCase().includes(needle)))
    .sort((a, b) => (sort.by(a) > sort.by(b) ? sort.dir : sort.by(a) < sort.by(b) ? -sort.dir : 0))
  const maxHours = Math.max(0, ...clients.map((c) => c.hours))

  return (
    <>
      <Notice error={error} />
      {data.time_entries_scope === "current_user_only" && (
        <p className="notice">Hours only include the ClickUp token owner's own time. An Owner or Admin token is needed to see everyone's.</p>
      )}
      <section className="stat-row" aria-label="Totals">
        <Stat label="Archived clients" value={totals.clients} note={`Updated ${new Date(data.generated_at).toLocaleString()}`} />
        <Stat label="Hours" value={fmtHours(totals.hours)} note={`${fmtPct(ratio(totals.billable_hours, totals.hours))} billable`} />
        <Stat label="Tasks" value={totals.tasks.toLocaleString()} note={`${totals.people} people worked on them`} />
        <Stat label="Moved deadlines" value={totals.moved_deadlines} />
        <Stat label="Finished late" value={totals.late_tasks} tone={totals.late_tasks ? "warn" : undefined} />
      </section>

      <section className="panel">
        <div className="panel-header">
          <div className="toolbar">
            <label className="field inline-field">
              <span className="visually-hidden">Search</span>
              <input type="search" placeholder="Search clients or people" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <label className="toolbar-label">
              Sort by
              <select className="control inline" value={sortId} onChange={(e) => setSortId(e.target.value)}>
                {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
          </div>
          <span className="muted small">Open a client for its projects, people and deadlines</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Client</th>
                <th>Active</th>
                <th className="num">Tasks done</th>
                <th className="num">Hours</th>
                <th className="num">Billable</th>
                <th className="num">People</th>
                <th className="num">Moved deadlines</th>
                <th className="num">Late</th>
                <th className="bar-col" />
              </tr>
            </thead>
            <tbody>
              {clients.length === 0 && <tr><td colSpan={9} className="empty-state">No archived clients{needle ? " match" : ""}.</td></tr>}
              {clients.map((client) => {
                const isOpen = openId === client.id
                return (
                  <Fragment key={client.id}>
                    <tr className={isOpen ? "row-open" : undefined}>
                      <td>
                        <button type="button" className="expand-button" aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : client.id)}>
                          <span className="caret" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                          <span className="cell-name">{client.name}</span>
                        </button>
                      </td>
                      <td className="nowrap">{fmtDate(client.first_activity, { short: false })} – {fmtDate(client.last_activity)}</td>
                      <td className="num">{client.completed_task_count} / {client.task_count}</td>
                      <td className="num strong">{fmtHours(client.hours)}</td>
                      <td className="num">{fmtPct(ratio(client.billable_hours, client.hours))}</td>
                      <td className="num">{client.people.length}</td>
                      <td className="num">{client.moved_deadline_count || "–"}</td>
                      <td className={client.late_task_count ? "num bad-text" : "num"}>{client.late_task_count || "–"}</td>
                      <td className="bar-col"><HoursBar billable={client.billable_hours} total={client.hours} max={maxHours} /></td>
                    </tr>
                    {isOpen && (
                      <tr className="detail-row">
                        <td colSpan={9}><ClientDetail client={client} /></td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

export default ArchiveTab
