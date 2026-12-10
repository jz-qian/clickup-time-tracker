import { Fragment, useMemo, useState } from "react"
import { useAdminData } from "./adminData.js"
import {
  BILLABLE_TARGET, DATE_RANGES, downloadCsv, fmtDate, fmtHours, fmtPct, rangeDates, ratio,
} from "./format.js"
import TaskTable from "./TaskTable.jsx"
import { HoursBar, Legend, Loading, Notice, Segmented, SortHeader, Stat } from "./ui.jsx"

const GROUPS = [
  { id: "person", label: "Person" },
  { id: "project", label: "Project" },
  { id: "client", label: "Client" },
  { id: "department", label: "Department" },
  { id: "task", label: "Task" },
]
// What each grouping breaks down into when a row is opened
const DEFAULT_THEN = { person: "project", project: "person", client: "project", department: "project", task: "person" }

const BILLING = [
  { id: "all", label: "All hours" },
  { id: "billable", label: "Billable" },
  { id: "non", label: "Non-billable" },
]

// The group a row of hours belongs to, for each grouping
function keyOf(row, group, people) {
  switch (group) {
    case "person":
      return [row.person_id, people[row.person_id]?.name || "Unknown person", null]
    case "project":
      return [row.project_id, row.project, row.client]
    case "client":
      return [row.client_id, row.client, null]
    case "department":
      return row.department ? [`${row.client_id}|${row.department}`, row.department, row.client] : ["none", "No department", "New setup, or no folder"]
    default:
      return [row.task_id, row.task, `${row.client} › ${row.project}`]
  }
}

function groupRows(rows, group, people) {
  const groups = new Map()
  rows.forEach((row) => {
    const [id, name, detail] = keyOf(row, group, people)
    if (!groups.has(id)) groups.set(id, { id, name, detail, hours: 0, billable: 0, rows: [] })
    const current = groups.get(id)
    current.hours += row.hours
    current.billable += row.billable_hours
    current.rows.push(row)
  })
  return [...groups.values()]
}

function sortGroups(groups, sort) {
  const value = (g) => ({
    name: String(g.name ?? "").toLowerCase(),
    hours: g.hours,
    billable: g.billable,
    non: g.hours - g.billable,
    pct: ratio(g.billable, g.hours) ?? -1,
  }[sort.key])
  const dir = sort.dir === "asc" ? 1 : -1
  return [...groups].sort((a, b) => (value(a) > value(b) ? dir : value(a) < value(b) ? -dir : 0))
}

function HoursTab() {
  const [rangeId, setRangeId] = useState("this-month")
  const [custom, setCustom] = useState(() => rangeDates("this-month"))
  const [clientId, setClientId] = useState("all")
  const [projectId, setProjectId] = useState("all")
  const [personId, setPersonId] = useState("all")
  const [department, setDepartment] = useState("all")
  const [billing, setBilling] = useState("all")
  const [search, setSearch] = useState("")
  const [group, setGroup] = useState("project")
  const [then, setThen] = useState(DEFAULT_THEN.project)
  const [open, setOpen] = useState(() => new Set())
  const [sort, setSort] = useState({ key: "hours", dir: "desc" })

  const [start, end] = rangeId === "custom" ? custom : rangeDates(rangeId)
  const query = new URLSearchParams()
  if (start) query.set("start", start)
  if (end) query.set("end", end)
  const { data, error, loading } = useAdminData(`/hours?${query}`)

  const people = useMemo(() => data?.people || {}, [data])
  const allRows = useMemo(() => data?.rows || [], [data])

  // Filter choices come from the hours and the synced tasks
  const choices = useMemo(() => {
    const clients = new Map()
    const projects = new Map()
    const departments = new Set()
    ;[...allRows, ...(data?.tasks || [])].forEach((row) => {
      clients.set(row.client_id, row.client)
      if (row.department) departments.add(row.department)
      projects.set(row.project_id, { name: row.project, clientId: row.client_id, client: row.client })
    })
    const byName = (a, b) => a[1].localeCompare(b[1])
    return {
      clients: [...clients].sort(byName),
      projects: [...projects].map(([id, p]) => [id, p.name, p.clientId, p.client]).sort(byName),
      people: Object.entries(people).map(([id, p]) => [id, p.name]).sort(byName),
      departments: [...departments].sort((a, b) => a.localeCompare(b)),
    }
  }, [allRows, data, people])

  const needle = search.trim().toLowerCase()
  const matches = (row) =>
    (clientId === "all" || row.client_id === clientId) &&
    (projectId === "all" || row.project_id === projectId) &&
    (department === "all" || row.department === department) &&
    (!needle || [row.task, row.project, row.client, people[row.person_id]?.name]
      .some((text) => text?.toLowerCase().includes(needle)))

  const rows = allRows
    .filter((row) => matches(row) && (personId === "all" || row.person_id === personId))
    .map((row) => (billing === "all" ? row
      : billing === "billable" ? { ...row, hours: row.billable_hours }
        : { ...row, hours: row.hours - row.billable_hours, billable_hours: 0 }))
    .filter((row) => row.hours > 0)

  const total = rows.reduce((sum, row) => sum + row.hours, 0)
  const billable = rows.reduce((sum, row) => sum + row.billable_hours, 0)
  const billableShare = ratio(billable, total)

  const isTask = group === "task"
  const groups = isTask ? [] : sortGroups(groupRows(rows, group, people), sort)

  // The task list filters tasks by place and search itself, so it gets the
  // hours for the chosen person and billing only
  const taskHourRows = allRows
    .filter((row) => personId === "all" || row.person_id === personId)
    .map((row) => (billing === "all" ? row
      : billing === "billable" ? { ...row, hours: row.billable_hours }
        : { ...row, hours: row.hours - row.billable_hours, billable_hours: 0 }))
    .filter((row) => row.hours > 0)
  const matchesPlace = (task) =>
    (clientId === "all" || task.client_id === clientId) && (projectId === "all" || task.project_id === projectId) &&
    (department === "all" || task.department === department)
  const max = Math.max(0, ...groups.map((g) => g.hours))

  const onSort = (key) =>
    setSort((current) => ({ key, dir: current.key === key && current.dir === "desc" ? "asc" : key === "name" ? "asc" : "desc" }))

  const toggle = (id) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const changeGroup = (next) => {
    setGroup(next)
    setThen(DEFAULT_THEN[next])
    setOpen(new Set())
  }

  const exportCsv = () => {
    const header = [GROUPS.find((g) => g.id === group).label, "Total hours", "Billable hours", "Non-billable hours", "Billable %"]
    const lines = [header]
    groups.forEach((g) => {
      lines.push([g.name, g.hours.toFixed(2), g.billable.toFixed(2), (g.hours - g.billable).toFixed(2), fmtPct(ratio(g.billable, g.hours))])
      if (then !== "none") {
        groupRows(g.rows, then, people).forEach((sub) => {
          lines.push([`  ${sub.name}`, sub.hours.toFixed(2), sub.billable.toFixed(2), (sub.hours - sub.billable).toFixed(2), fmtPct(ratio(sub.billable, sub.hours))])
        })
      }
    })
    downloadCsv(`hours-by-${group}-${start || "all"}-to-${end || "now"}.csv`, lines)
  }

  const rangeLabel = start ? `${fmtDate(start)} – ${fmtDate(end)}` : "All time"
  const columns = 6

  return (
    <>
      <section className="panel filters" aria-label="Filters">
        <div className="filter-grid">
          <label className="field">
            <span>Dates</span>
            <select value={rangeId} onChange={(e) => {
              if (e.target.value === "custom") setCustom([start || rangeDates("this-month")[0], end || rangeDates("this-month")[1]])
              setRangeId(e.target.value)
            }}>
              {DATE_RANGES.map((range) => <option key={range.id} value={range.id}>{range.label}</option>)}
            </select>
          </label>
          {rangeId === "custom" && (
            <>
              <label className="field">
                <span>From</span>
                <input type="date" value={custom[0] || ""} max={custom[1] || undefined} onChange={(e) => setCustom([e.target.value, custom[1]])} />
              </label>
              <label className="field">
                <span>To</span>
                <input type="date" value={custom[1] || ""} min={custom[0] || undefined} onChange={(e) => setCustom([custom[0], e.target.value])} />
              </label>
            </>
          )}
          <label className="field">
            <span>Client</span>
            <select value={clientId} onChange={(e) => { setClientId(e.target.value); setProjectId("all") }}>
              <option value="all">All clients</option>
              {choices.clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Project</span>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="all">All projects</option>
              {choices.projects
                .filter(([, , client]) => clientId === "all" || client === clientId)
                .map(([id, name, , client]) => <option key={id} value={id}>{clientId === "all" ? `${client} › ${name}` : name}</option>)}
            </select>
          </label>
          {choices.departments.length > 0 && (
            <label className="field">
              <span>Department</span>
              <select value={department} onChange={(e) => setDepartment(e.target.value)}>
                <option value="all">All departments</option>
                {choices.departments.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
          )}
          <label className="field">
            <span>Person</span>
            <select value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="all">Everyone</option>
              {choices.people.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Hours</span>
            <select value={billing} onChange={(e) => setBilling(e.target.value)}>
              {BILLING.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <label className="field field-search">
            <span>Search</span>
            <input type="search" placeholder="Task, project, client or person" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        </div>
      </section>

      <Notice error={error} />

      <section className="stat-row" aria-label="Totals">
        <Stat label="Total hours" value={fmtHours(total)} note={rangeLabel} />
        <Stat label="Billable" value={fmtHours(billable)} note={`${fmtPct(billableShare)} of hours`} />
        <Stat label="Non-billable" value={fmtHours(total - billable)} note={`${fmtPct(billableShare === null ? null : 1 - billableShare)} of hours`} />
        <Stat
          label="Billable share"
          value={fmtPct(billableShare)}
          note={`Target ${fmtPct(BILLABLE_TARGET)}`}
          tone={billableShare === null ? undefined : billableShare >= BILLABLE_TARGET ? "good" : "warn"}
        />
        <Stat label="People" value={new Set(rows.map((r) => r.person_id)).size} note={`${new Set(rows.map((r) => r.project_id)).size} projects`} />
      </section>

      <section className="panel">
        <div className="panel-header">
          <div className="toolbar">
            <span className="toolbar-label">Group by</span>
            <Segmented options={GROUPS.filter((g) => g.id !== "department" || choices.departments.length)} value={group} onChange={changeGroup} label="Group by" />
            {!isTask && <label className="toolbar-label">
              then
              <select className="control inline" value={then} onChange={(e) => { setThen(e.target.value); setOpen(new Set()) }}>
                {GROUPS.filter((g) => g.id !== group && (g.id !== "department" || choices.departments.length)).map((g) => <option key={g.id} value={g.id}>{g.label.toLowerCase()}</option>)}
                <option value="none">nothing</option>
              </select>
            </label>}
          </div>
          {!isTask && <div className="toolbar">
            <Legend items={[{ label: "Billable", className: "swatch-billable" }, { label: "Non-billable", className: "swatch-non" }]} />
            <button type="button" className="secondary-button" onClick={exportCsv} disabled={!groups.length}>Export CSV</button>
          </div>}
        </div>

        {!data && !error ? <Loading what="hours" /> : isTask ? (
          <div className="panel-body task-panel" aria-busy={loading}>
            <TaskTable
              tasks={data?.tasks || []}
              hourRows={taskHourRows}
              people={people}
              matchesPlace={matchesPlace}
              needle={needle}
              personId={personId}
            />
          </div>
        ) : (
          <div className="table-scroll" aria-busy={loading}>
            <table className="data-table">
              <thead>
                <tr>
                  <SortHeader id="name" sort={sort} onSort={onSort}>{GROUPS.find((g) => g.id === group).label}</SortHeader>
                  <SortHeader id="hours" sort={sort} onSort={onSort} numeric>Total</SortHeader>
                  <SortHeader id="billable" sort={sort} onSort={onSort} numeric>Billable</SortHeader>
                  <SortHeader id="non" sort={sort} onSort={onSort} numeric>Non-billable</SortHeader>
                  <SortHeader id="pct" sort={sort} onSort={onSort} numeric>Billable %</SortHeader>
                  <th className="bar-col"><span className="visually-hidden">Share of hours</span></th>
                </tr>
              </thead>
              <tbody>
                {groups.length === 0 && (
                  <tr><td colSpan={columns} className="empty-state">No hours match these filters.</td></tr>
                )}
                {groups.map((g) => {
                  const expandable = then !== "none" && g.rows.length > 0
                  const isOpen = expandable && open.has(g.id)
                  const subs = isOpen ? sortGroups(groupRows(g.rows, then, people), { key: "hours", dir: "desc" }) : []
                  return (
                    <Fragment key={g.id}>
                      <tr className={isOpen ? "row-open" : undefined}>
                        <td>
                          {expandable ? (
                            <button type="button" className="expand-button" aria-expanded={isOpen} onClick={() => toggle(g.id)}>
                              <span className="caret" aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                              <span className="cell-name">{g.name}</span>
                            </button>
                          ) : (
                            <span className="expand-spacer"><span className="cell-name">{g.name}</span></span>
                          )}
                          {g.detail && <span className="cell-detail">{g.detail}</span>}
                        </td>
                        <td className="num strong">{fmtHours(g.hours)}</td>
                        <td className="num">{fmtHours(g.billable)}</td>
                        <td className="num">{fmtHours(g.hours - g.billable)}</td>
                        <td className="num">{fmtPct(ratio(g.billable, g.hours))}</td>
                        <td className="bar-col"><HoursBar billable={g.billable} total={g.hours} max={max} /></td>
                      </tr>
                      {subs.map((sub) => (
                        <tr key={`${g.id}-${sub.id}`} className="sub-row">
                          <td><span className="sub-name">{sub.name}</span>{sub.detail && group !== "client" && <span className="cell-detail">{sub.detail}</span>}</td>
                          <td className="num">{fmtHours(sub.hours)}</td>
                          <td className="num">{fmtHours(sub.billable)}</td>
                          <td className="num">{fmtHours(sub.hours - sub.billable)}</td>
                          <td className="num">{fmtPct(ratio(sub.billable, sub.hours))}</td>
                          <td className="bar-col"><HoursBar billable={sub.billable} total={sub.hours} max={max} /></td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
              {groups.length > 1 && (
                <tfoot>
                  <tr>
                    <td>Total · {groups.length} {GROUPS.find((g) => g.id === group).label.toLowerCase()}{groups.length === 1 ? "" : "s"}</td>
                    <td className="num">{fmtHours(total)}</td>
                    <td className="num">{fmtHours(billable)}</td>
                    <td className="num">{fmtHours(total - billable)}</td>
                    <td className="num">{fmtPct(billableShare)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </section>
    </>
  )
}

export default HoursTab
