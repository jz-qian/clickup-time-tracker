import { Fragment, useEffect, useMemo, useState } from "react"
import { downloadCsv } from "./csv.js"
import DataTable from "./DataTable.jsx"
import LineChart from "./LineChart.jsx"
import {
  FTE_HOURS, fmtHours, fmtPct, fmtRatio, fmtWeek, mondayOf, plannerApi, roleLabel, usePlanner, weekRange,
} from "./plannerData.js"
import { useAction } from "./plannerData.js"
import { Notice, ProjectSelect, SubTabs, Tile } from "./ui.jsx"

// Actual hours, reloaded whenever a ClickUp sync finishes
function useActuals() {
  const { syncedAt } = usePlanner()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const reload = () => plannerApi("/actuals").then(setData).catch((err) => setError(err.message))
  useEffect(() => {
    plannerApi("/actuals").then(setData).catch((err) => setError(err.message))
  }, [syncedAt])
  return { data, error, reload }
}

// 4.1 Actual hours table, with adjustment lines
function ActualHours() {
  const { projects, people, syncedAt } = usePlanner()
  const { data, error, reload } = useActuals()
  const action = useAction()
  const [adj, setAdj] = useState({ project_id: "", person_id: "", week: "", hours: "", billable: true, reason: "" })
  const [adjustments, setAdjustments] = useState([])

  useEffect(() => {
    plannerApi("/adjustments").then(setAdjustments).catch(() => {})
  }, [syncedAt])

  const columns = [
    { key: "project", label: "Project ID · name", width: 220, format: (v, r) => <>{r.adjustment && <span className="tag adj" title="Admin adjustment line">adj</span>} {v}</>, value: (r) => r.project },
    { key: "role_code", label: "Role code", width: 90 },
    { key: "role", label: "Role" },
    { key: "group1", label: "Group level 1" },
    { key: "group2", label: "Group level 2", optional: true },
    { key: "group3", label: "Group level 3", optional: true },
    { key: "person", label: "Person" },
    { key: "client", label: "Client" },
    { key: "week", label: "Week starting", width: 120 },
    { key: "billable_hours", label: "Billable h", numeric: true, total: true, format: (v) => fmtHours(v, 2) },
    { key: "nonbillable_hours", label: "Non-billable h", numeric: true, total: true, format: (v) => fmtHours(v, 2) },
    { key: "total_hours", label: "Total h", numeric: true, total: true, format: (v) => fmtHours(v, 2) },
  ]

  const rows = useMemo(() => (data?.rows || []).map((r, i) => ({ ...r, _key: i })), [data])

  return (
    <div className="stack">
      <section className="card">
        <h2>Actual hours</h2>
        <p className="sub">
          One row per project × role × person × week, from ClickUp. ClickUp stays the source of truth: to correct
          something, add an adjustment line below (marked "adj").
        </p>
        <Notice error={error} />
        {data ? <DataTable columns={columns} rows={rows} exportName="actual-hours" height={520} /> : <p className="sub">Loading…</p>}
      </section>

      <section className="card">
        <h3>Adjustment lines</h3>
        <Notice error={action.error} message={action.message} />
        <div className="field-row">
          <ProjectSelect projects={projects} value={adj.project_id} onChange={(id) => setAdj({ ...adj, project_id: id || "" })} />
          <select aria-label="Person" value={adj.person_id} onChange={(e) => setAdj({ ...adj, person_id: e.target.value })}>
            <option value="">Person</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label>Week of <input type="date" value={adj.week} onChange={(e) => setAdj({ ...adj, week: e.target.value })} /></label>
          <label>± hours <input type="number" value={adj.hours} onChange={(e) => setAdj({ ...adj, hours: e.target.value })} /></label>
          <label className="check"><input type="checkbox" checked={adj.billable} onChange={(e) => setAdj({ ...adj, billable: e.target.checked })} /> Billable</label>
          <input placeholder="Reason" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
          <button type="button" className="btn primary" disabled={!adj.project_id || !adj.person_id || !adj.week || adj.hours === "" || !adj.reason.trim()}
            onClick={() => action.run(async () => {
              setAdjustments(await plannerApi("/adjustments", { method: "POST", body: { ...adj, week: mondayOf(adj.week), hours: Number(adj.hours) } }))
              setAdj({ ...adj, hours: "", reason: "" })
              await reload()
            }, "Adjustment added.")}>Add line</button>
        </div>
        {adjustments.length > 0 && (
          <table className="edit-table compact">
            <thead><tr><th>Project</th><th>Person</th><th>Week</th><th className="n">Hours</th><th>Billable</th><th>Reason</th><th>Added</th><th /></tr></thead>
            <tbody>
              {adjustments.map((a) => (
                <tr key={a.id}>
                  <td>{a.project_id}</td>
                  <td>{people.find((p) => p.id === a.person_id)?.name || a.person_id}</td>
                  <td>{a.week}</td>
                  <td className="n">{fmtHours(a.hours, 2)}</td>
                  <td>{a.billable ? "Yes" : "No"}</td>
                  <td>{a.reason}</td>
                  <td>{a.created_at}</td>
                  <td><button type="button" className="btn sm" onClick={() => action.run(async () => {
                    setAdjustments(await plannerApi(`/adjustments/${a.id}`, { method: "DELETE" }))
                    await reload()
                  })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}

// 4.2 Drill-down: Project → Role group → Role → Person, weeks as columns
const LEVELS = ["Project", "Role group", "Role", "Person"]

// Project names come with a prefix when there's no project record yet;
// show the plain name with a small tag instead
function projectName(label) {
  if (label.startsWith("Not set up · ")) return { name: label.slice(13), tag: "not set up" }
  if (label.startsWith("Legacy · ")) return { name: label.slice(9), tag: "legacy" }
  return { name: label, tag: null }
}

function rowName(level, label) {
  if (level === 0) return projectName(label)
  if (level === 1 && label === "Other") return { name: "No role group", tag: null }
  if (level === 2 && label === "Unassigned") return { name: "No role set", tag: null }
  return { name: label, tag: null }
}

// "Jun 8" with the year above the first week and wherever it changes
function WeekHeader({ week, previous }) {
  const [y, m, d] = week.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  const showYear = !previous || previous.slice(0, 4) !== week.slice(0, 4)
  return (
    <th className="n week-head" title={`Week starting ${fmtWeek(week)}`}>
      <span className="week-year">{showYear ? y : "\u00a0"}</span>
      {date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
    </th>
  )
}

function DrillDown() {
  const { clients } = usePlanner()
  const { data, error } = useActuals()
  const [client, setClient] = useState("all")
  const [billable, setBillable] = useState("all")
  const [unit, setUnit] = useState("hours")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [open, setOpen] = useState({})

  const rows = useMemo(() => (data?.rows || []).filter((r) =>
    (client === "all" || r.client_id === client) && (!from || r.week >= mondayOf(from)) && (!to || r.week <= mondayOf(to))
  ), [data, client, from, to])

  if (error) return <Notice error={error} />
  if (!data) return <p className="sub">Loading…</p>

  const hoursOf = (r) => (billable === "billable" ? r.billable_hours : billable === "nonbillable" ? r.nonbillable_hours : r.total_hours)
  const allWeeks = [...new Set(rows.map((r) => r.week))].sort()
  const weeks = allWeeks.length ? weekRange(allWeeks[0], allWeeks[allWeeks.length - 1]) : []

  // Nested totals: project > group1 > role > person, each with per-week hours
  const tree = new Map()
  const node = (map, key, label, extra = {}) => {
    if (!map.has(key)) map.set(key, { label, weeks: {}, total: 0, children: new Map(), ...extra })
    return map.get(key)
  }
  for (const r of rows) {
    const h = hoursOf(r)
    const levels = [
      node(tree, r.project, r.project),
      null, null, null,
    ]
    levels[1] = node(levels[0].children, r.group1, r.group1)
    levels[2] = node(levels[1].children, r.role, r.role_code ? `${r.role_code} · ${r.role}` : r.role)
    levels[3] = node(levels[2].children, r.person, r.person, { hoursPerWeek: r.person_hours_per_week })
    for (const level of levels) {
      level.weeks[r.week] = (level.weeks[r.week] || 0) + h
      level.total += h
    }
  }

  // FTE = hours ÷ the person's hours per week, or 40 for a role or group total
  const show = (value, n) => (unit === "fte" ? fmtHours(value / (n.hoursPerWeek || FTE_HOURS), 2) : fmtHours(value, 1))

  // Open or close every row at once
  const allIds = []
  const collect = (map, path) => map.forEach((n, key) => {
    const id = `${path}/${key}`
    if (n.children.size) {
      allIds.push(id)
      collect(n.children, id)
    }
  })
  collect(tree, "")
  const openAll = () => setOpen(Object.fromEntries(allIds.map((id) => [id, true])))

  const render = (map, depth, path) => [...map.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([key, n]) => {
    const id = `${path}/${key}`
    const expanded = open[id]
    const { name, tag } = rowName(depth, n.label)
    const label = (
      <>
        <span className="drill-name">{name}</span>
        {tag && <span className="drill-tag" title={tag === "not set up" ? "This ClickUp List has no record in Projects & Baseline yet" : "From the old ClickUp layout"}>{tag}</span>}
        {depth > 0 && <span className="drill-level">{LEVELS[depth]}</span>}
      </>
    )
    return (
      <Fragment key={id}>
        <tr className={`depth-${depth}`}>
          <td className="sticky" style={{ paddingLeft: 8 + depth * 18 }}>
            {n.children.size ? (
              <button
                type="button"
                className="linkbtn tree"
                aria-expanded={!!expanded}
                title={expanded ? "Close" : `Open: hours by ${LEVELS[depth + 1].toLowerCase()}`}
                onClick={() => setOpen({ ...open, [id]: !expanded })}
              >
                <span className="tree-arrow" aria-hidden="true">{expanded ? "▾" : "▸"}</span> {label}
              </button>
            ) : <span className="tree-leaf">{label}</span>}
          </td>
          <td className="n total-col"><b>{show(n.total / (unit === "fte" ? Math.max(weeks.length, 1) : 1), n)}</b></td>
          {weeks.map((w) => <td key={w} className="n">{n.weeks[w] ? show(n.weeks[w], n) : ""}</td>)}
        </tr>
        {expanded && render(n.children, depth + 1, id)}
      </Fragment>
    )
  })

  const grand = rows.reduce((s, r) => s + hoursOf(r), 0)
  const anyOpen = Object.values(open).some(Boolean)

  return (
    <section className="card">
      <h2>Drill-down: hours by project, week by week</h2>
      <p className="sub">
        Each project opens into its role groups, then roles, then the people who logged the hours.
        Columns are weeks, starting on Monday; a blank cell means no hours that week.
      </p>
      <div className="field-row drill-filters">
        <label>Client
          <select value={client} onChange={(e) => setClient(e.target.value)}>
            <option value="all">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label>Hours
          <span className="seg" role="group" aria-label="Which hours">
            {[["all", "All"], ["billable", "Billable"], ["nonbillable", "Non-billable"]].map(([v, l]) => (
              <button key={v} type="button" aria-pressed={billable === v} onClick={() => setBillable(v)}>{l}</button>
            ))}
          </span>
        </label>
        <label>From week <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To week <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Show as
          <span className="seg" role="group" aria-label="Show as">
            <button type="button" aria-pressed={unit === "hours"} onClick={() => setUnit("hours")}>Hours</button>
            <button type="button" aria-pressed={unit === "fte"} onClick={() => setUnit("fte")} title="Full-time equivalents: hours divided by a full week">Full-time people (FTE)</button>
          </span>
        </label>
      </div>
      <div className="toolbar drill-toolbar">
        <p className="sub">
          {unit === "fte"
            ? "FTE: hours ÷ that person's hours per week (40 for a role or group), so 1.0 is one person full time. The Total column is the weekly average."
            : "Click ▸ to open a row. The Total column adds up every week shown."}
        </p>
        {allIds.length > 0 && (
          <button type="button" className="btn sm" onClick={anyOpen ? () => setOpen({}) : openAll}>
            {anyOpen ? "Close all" : "Open all"}
          </button>
        )}
      </div>
      <div className="tablewrap grid-wrap">
        <table className="grid-table drill-table">
          <thead>
            <tr>
              <th className="sticky">Project ▸ Role group ▸ Role ▸ Person</th>
              <th className="n total-col">{unit === "fte" ? "Avg FTE" : "Total h"}</th>
              {weeks.map((w, i) => <WeekHeader key={w} week={w} previous={weeks[i - 1]} />)}
            </tr>
          </thead>
          <tbody>
            {render(tree, 0, "")}
            <tr className="total-row">
              <td className="sticky">All projects</td>
              <td className="n total-col">{show(grand / (unit === "fte" ? Math.max(weeks.length, 1) : 1), {})}</td>
              {weeks.map((w) => {
                const total = rows.filter((r) => r.week === w).reduce((s, r) => s + hoursOf(r), 0)
                return <td key={w} className="n">{total ? show(total, {}) : ""}</td>
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

// 4.3 Manhour report
const REPORT_FIELDS = [
  ["original", "Original budget h"],
  ["approved", "Approved change h"],
  ["current", "Current budget h"],
  ["period_change", "Period budget change h"],
  ["period_actual", "Period actual h"],
  ["actual_to_date", "Actual h to date"],
  ["plan_to_date", "Plan % to date"],
  ["period_plan", "Period plan %"],
  ["actual_pct", "Actual % to date (hours spent)"],
  ["period_actual_pct", "Period actual % (hours spent)"],
  ["spend_vs_plan", "Spend vs plan"],
  ["fac", "FAC h"],
  ["last_fac", "Last period FAC h"],
  ["fac_change", "FAC change h"],
  ["variance", "Variance h"],
  ["billable_pct", "Billable %"],
]
const PCT_FIELDS = new Set(["plan_to_date", "period_plan", "actual_pct", "period_actual_pct", "billable_pct"])
const FIELDS_KEY = "planner-report-fields"

function loadFields() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(FIELDS_KEY))
    if (Array.isArray(saved) && saved.length) return saved
  } catch {
    // Storage blocked or empty: use the defaults
  }
  return ["original", "approved", "current", "period_actual", "actual_to_date", "plan_to_date", "actual_pct", "spend_vs_plan", "fac", "variance"]
}

// Ratios come from summed hours at every level, never from averaging rows' ratios
function reportValues(sum) {
  const ratio = (a, b) => (b ? a / b : null)
  const planToDate = ratio(sum.baseline_to_finish, sum.baseline_total)
  const actualPct = ratio(sum.actual_to_date, sum.fac)
  return {
    ...sum,
    plan_to_date: planToDate,
    period_plan: ratio(sum.baseline_to_finish - sum.baseline_before_start, sum.baseline_total),
    actual_pct: actualPct,
    period_actual_pct: ratio(sum.actual_to_date - sum.actual_before_start, sum.fac),
    spend_vs_plan: planToDate ? ratio(actualPct, planToDate) : null,
    fac_change: sum.fac - sum.last_fac,
    variance: sum.current - sum.fac,
    billable_pct: ratio(sum.billable_period, sum.period_actual),
  }
}

const SUM_KEYS = ["original", "approved", "current", "period_change", "period_actual", "actual_to_date", "actual_before_start",
  "billable_period", "baseline_total", "baseline_to_finish", "baseline_before_start", "fac", "last_fac"]

function sumRows(rows) {
  return Object.fromEntries(SUM_KEYS.map((k) => [k, rows.reduce((s, r) => s + (r[k] || 0), 0)]))
}

function ManhourReport({ projectId, setProjectId }) {
  const { projects } = usePlanner()
  const [period, setPeriod] = useState({ start: "", finish: "" })
  const [billable, setBillable] = useState("all")
  const [grouping, setGrouping] = useState("role")
  const [fields, setFields] = useState(loadFields)
  const [title, setTitle] = useState("Manhour report")
  const [comment, setComment] = useState("")
  const [report, setReport] = useState(null)
  const [favorites, setFavorites] = useState([])
  const [dragging, setDragging] = useState(null)
  const action = useAction()

  useEffect(() => {
    plannerApi("/report-favorites").then(setFavorites).catch(() => {})
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(FIELDS_KEY, JSON.stringify(fields))
    } catch {
      // Storage blocked: the choice lasts for this visit only
    }
  }, [fields])

  const run = (settings = { projectId, period, billable }) => action.run(async () => {
    const params = new URLSearchParams({ billable: settings.billable })
    if (settings.period.start) params.set("start", settings.period.start)
    if (settings.period.finish) params.set("finish", settings.period.finish)
    const result = await plannerApi(`/projects/${settings.projectId}/report?${params}`)
    setReport(result)
    setPeriod({ start: result.start_week, finish: result.finish_week })
  })

  const levelKey = { group1: "group1", group2: "group2", group3: "group3" }
  const below = { group1: "role", group2: "group1", group3: "group2" }

  // Lines for the chosen grouping, each group ending with its subtotal
  const lines = useMemo(() => {
    if (!report) return []
    const roleLine = (r) => ({ label: r.role_code ? `${r.role_code} · ${r.role}` : r.role, values: reportValues(r), depth: 1 })
    if (grouping === "summary") return [{ label: report.project, values: reportValues(sumRows(report.rows)), depth: 0, total: true }]
    if (grouping === "role") return [...report.rows.map(roleLine), { label: "Total", values: reportValues(sumRows(report.rows)), depth: 0, total: true }]
    const groupLines = (rows, level) => {
      const groups = [...new Set(rows.map((r) => r[levelKey[level]]))].sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b))
      return groups.flatMap((g) => {
        const inGroup = rows.filter((r) => r[levelKey[level]] === g)
        const inner = below[level] === "role" ? inGroup.map(roleLine) : groupLines(inGroup, below[level]).map((l) => ({ ...l, depth: l.depth + 1 }))
        return [...inner, { label: `${g} subtotal`, values: reportValues(sumRows(inGroup)), depth: 0, subtotal: true }]
      })
    }
    return [...groupLines(report.rows, grouping), { label: "Total", values: reportValues(sumRows(report.rows)), depth: 0, total: true }]
  }, [report, grouping]) // eslint-disable-line react-hooks/exhaustive-deps

  const cell = (key, v) => (v === null || v === undefined ? "-" : PCT_FIELDS.has(key) ? fmtPct(v) : key === "spend_vs_plan" ? fmtRatio(v) : fmtHours(v))
  const fieldLabel = (key) => REPORT_FIELDS.find(([k]) => k === key)?.[1]

  const exportReport = () => downloadCsv(
    `${title || "manhour-report"}`,
    ["Line", ...fields.map(fieldLabel)],
    [[title], [comment], [`${report.project}, weeks ${report.start_week} to ${report.finish_week}, ${billable} hours`], [],
      ...lines.map((l) => [l.label, ...fields.map((k) => {
        const v = l.values[k]
        return v === null || v === undefined ? "" : PCT_FIELDS.has(k) ? (v * 100).toFixed(1) + "%" : Number(v.toFixed(2))
      })])].map((r) => r)
  )

  return (
    <section className="card report">
      <h2 className="no-print">Manhour report</h2>
      <Notice error={action.error} message={action.message} />
      <div className="field-row no-print">
        <ProjectSelect projects={projects.filter((p) => p.has_baseline || p.actual_hours)} value={projectId} onChange={setProjectId} />
        <label>From week <input type="date" value={period.start} onChange={(e) => setPeriod({ ...period, start: e.target.value })} /></label>
        <label>To week <input type="date" value={period.finish} onChange={(e) => setPeriod({ ...period, finish: e.target.value })} /></label>
        <div className="seg" role="group" aria-label="Billable">
          {[["all", "All"], ["billable", "Billable"], ["nonbillable", "Non-billable"]].map(([v, l]) => (
            <button key={v} type="button" aria-pressed={billable === v} onClick={() => setBillable(v)}>{l}</button>
          ))}
        </div>
        <select aria-label="Grouping" value={grouping} onChange={(e) => setGrouping(e.target.value)}>
          <option value="summary">Project summary</option>
          <option value="role">Role report</option>
          <option value="group1">Group level 1</option>
          <option value="group2">Group level 2</option>
          <option value="group3">Group level 3</option>
        </select>
        <button type="button" className="btn primary" disabled={!projectId || action.busy} onClick={() => run()}>Run report</button>
      </div>
      <details className="no-print">
        <summary>Fields ({fields.length}) — tick to show; drag column headers to reorder</summary>
        <div className="checklist cols">
          {REPORT_FIELDS.map(([key, label]) => (
            <label key={key}>
              <input type="checkbox" checked={fields.includes(key)} onChange={(e) => setFields(e.target.checked ? [...fields, key] : fields.filter((f) => f !== key))} />
              {label}
            </label>
          ))}
        </div>
      </details>
      <div className="field-row no-print">
        <input aria-label="Report title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <input aria-label="Comment" placeholder="Comment" className="grow" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>

      {report && (
        <>
          <div className="report-head">
            <h2>{title}</h2>
            <p>{report.project} · weeks {fmtWeek(report.start_week)} to {fmtWeek(report.finish_week)} · {billable === "all" ? "all" : billable} hours</p>
            {comment && <p className="sub">{comment}</p>}
          </div>
          <div className="tablewrap">
            <table className="report-table">
              <thead>
                <tr>
                  <th>{grouping === "summary" ? "Project" : "Role / group"}</th>
                  {fields.map((key) => (
                    <th
                      key={key}
                      className={`n ${dragging === key ? "dragging" : ""}`}
                      draggable
                      onDragStart={() => setDragging(key)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (!dragging || dragging === key) return
                        const next = fields.filter((f) => f !== dragging)
                        next.splice(next.indexOf(key), 0, dragging)
                        setFields(next)
                        setDragging(null)
                      }}
                    >
                      {fieldLabel(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => (
                  <tr key={i} className={line.total ? "total-row" : line.subtotal ? "subtotal-row" : undefined}>
                    <td style={{ paddingLeft: 8 + line.depth * 16 }}>{line.label}</td>
                    {fields.map((key) => <td key={key} className={`n ${key === "variance" && line.values[key] < 0 ? "bad-text" : ""}`}>{cell(key, line.values[key])}</td>)}
                  </tr>
                ))}
                {report.pending_in_forecast > 0 && (
                  <tr className="muted"><td colSpan={fields.length + 1}>Pending changes marked "Include in forecast" add {fmtHours(report.pending_in_forecast)} h to the project FAC.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="sub">"Actual %" measures hours spent, not work done. Spend vs plan above 1 means spending faster than planned.</p>
          <div className="btnrow no-print">
            <button type="button" className="btn" onClick={exportReport}>Export to Excel (CSV)</button>
            <button type="button" className="btn" onClick={() => window.print()}>Print / Save as PDF</button>
            <button type="button" className="btn" onClick={() => {
              const name = window.prompt("Favorite name", title)
              if (name) action.run(async () => setFavorites(await plannerApi("/report-favorites", { method: "POST", body: { name, payload: { projectId, period, billable, grouping, fields, title, comment } } })), "Saved as favorite.")
            }}>Save as favorite</button>
          </div>
        </>
      )}

      {favorites.length > 0 && (
        <div className="no-print">
          <h3>Favorites</h3>
          <ul className="plain">
            {favorites.map((f) => (
              <li key={f.id}>
                <button type="button" className="linkbtn" onClick={() => {
                  const p = f.payload
                  setProjectId(p.projectId); setBillable(p.billable); setGrouping(p.grouping); setFields(p.fields); setTitle(p.title); setComment(p.comment)
                  run({ projectId: p.projectId, period: p.period, billable: p.billable })
                }}>{f.name}</button>{" "}
                <button type="button" className="linkbtn" onClick={() => action.run(async () => setFavorites(await plannerApi(`/report-favorites/${f.id}`, { method: "DELETE" })))}>Remove</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// 4.4 Charts and Step 5 forecast page
function cumulative(values) {
  let running = 0
  return values.map((v) => {
    if (v === null) return null
    running += v
    return Math.round(running * 100) / 100
  })
}

function ForecastCharts({ chart }) {
  if (!chart?.weeks.length) return <p className="sub">No hours or baseline to chart yet.</p>
  // Cumulative forecast continues from the actual total at the last actual week
  const actualCum = cumulative(chart.actual.map((v) => v ?? 0)).map((v, i) => (chart.actual[i] === null ? null : v))
  const forecastCum = []
  for (let i = 0, total = 0; i < chart.weeks.length; i++) {
    if (chart.weeks[i] === chart.last_actual_week) {
      total = actualCum[i]
      forecastCum.push(total)
    } else if (chart.forecast[i] === null) {
      forecastCum.push(null)
    } else {
      total += chart.forecast[i]
      forecastCum.push(Math.round(total * 100) / 100)
    }
  }
  const series = (b, a, f) => [
    { name: "Original baseline", color: "var(--s-target)", dashed: true, values: b },
    { name: "Actual", color: "var(--c1)", values: a },
    { name: "Forecast", color: "var(--c2)", values: f },
  ]
  return (
    <div className="chart-pair">
      <LineChart title="Weekly hours" weeks={chart.weeks} series={series(chart.baseline, chart.actual, chart.forecast)} />
      <LineChart title="Cumulative hours" weeks={chart.weeks} series={series(cumulative(chart.baseline), actualCum, forecastCum)} />
    </div>
  )
}

function Forecast({ projectId, setProjectId }) {
  const { projects, roles, reload, syncedAt } = usePlanner()
  const [result, setResult] = useState(null)
  const [settings, setSettings] = useState(null)
  const [chart, setChart] = useState(null)
  const action = useAction()

  const load = async (id) => {
    const fc = await plannerApi(`/projects/${id}/forecast`)
    setResult(fc)
    setSettings({ method: 1, typed: {}, typed_total: null, left_out: [], status_week: null, finish_week: null, ...(fc.saved_settings || {}),
      // The old "staffing plan" method is gone; those fall back to remaining budget
      ...(fc.saved_settings?.method === 3 ? { method: 1 } : {}) })
    setChart(await plannerApi(`/projects/${id}/chart`))
  }

  useEffect(() => {
    if (!projectId) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load(projectId).catch((err) => action.setError(err.message))
  }, [projectId, syncedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const preview = (next) => {
    setSettings(next)
    action.run(async () => setResult(await plannerApi(`/projects/${projectId}/forecast/preview`, { method: "POST", body: { settings: next } })))
  }

  const apply = () => action.run(async () => {
    const previousFinish = result.saved_settings?.finish_week || result.baseline_finish_week
    const applied = await plannerApi(`/projects/${projectId}/forecast/apply`, { method: "POST", body: { settings } })
    setResult(applied)
    // 3.5: a moved forecast finish can be logged as a pending change
    if (previousFinish && applied.finish_week !== previousFinish && window.confirm(`The forecast finish moved from ${previousFinish} to ${applied.finish_week}. Add to change log?`)) {
      await plannerApi(`/projects/${projectId}/change-notice`, { method: "POST", body: { old_finish: previousFinish, new_finish: applied.finish_week } })
    }
    setChart(await plannerApi(`/projects/${projectId}/chart`))
    await reload("projects")
  }, "Forecast applied; the project list and reports now use it.")

  const exportWeekly = () => {
    const weeks = [...new Set(Object.values(result.weekly).flatMap((w) => Object.keys(w)))].sort()
    downloadCsv(`${projectId}-forecast`, ["Role code", "Role", ...weeks], Object.entries(result.weekly).map(([roleId, w]) => {
      const role = roles.find((r) => String(r.id) === roleId)
      return [role?.code || "", role?.name || "Unassigned", ...weeks.map((week) => w[week] ?? 0)]
    }))
  }

  const included = result?.rows.filter((r) => !r.left_out) || []
  const leftOut = result?.rows.filter((r) => r.left_out) || []
  const toggleOut = (roleId, out) => preview({
    ...settings,
    left_out: out ? [...(settings.left_out || []), roleId] : (settings.left_out || []).filter((r) => String(r) !== String(roleId)),
  })

  return (
    <div className="stack">
      <section className="card">
        <div className="field-row">
          <ProjectSelect projects={projects.filter((p) => p.status !== "completed")} value={projectId} onChange={setProjectId} />
          <button type="button" className="btn" onClick={() => action.run(async () => {
            const res = await plannerApi("/forecast/reforecast-all", { method: "POST" })
            if (projectId) await load(projectId)
            return res
          }, (res) => res.log.join(" ") || "Nothing to re-forecast.")}>Re-forecast all</button>
        </div>
        <Notice error={action.error} message={action.message} />
      </section>

      {result && settings && (
        <>
          {!result.has_baseline && <p className="notice warn">This project has no baseline yet, so the forecast has no shape to follow. Build one under Projects → Baseline.</p>}
          <div className="tiles">
            <Tile label="Current budget" value={`${fmtHours(result.totals.current_budget)} h`} />
            <Tile label="Actual to date" value={`${fmtHours(result.totals.actual)} h`} />
            <Tile label="Still needed" value={`${fmtHours(result.totals.still_needed)} h`} />
            <Tile label="Forecast at completion" value={`${fmtHours(result.totals.at_completion)} h`} />
            <Tile label="Variance" value={`${fmtHours(result.totals.variance)} h`} tone={result.totals.variance < 0 ? "bad" : "good"} />
          </div>

          <section className="card">
            <div className="field-row">
              <label>Status week
                <input type="date" value={settings.status_week || result.status_week} onChange={(e) => preview({ ...settings, status_week: e.target.value ? mondayOf(e.target.value) : null })} />
              </label>
              <label>Forecast finish
                <input type="date" value={settings.finish_week || result.finish_week} onChange={(e) => preview({ ...settings, finish_week: e.target.value ? mondayOf(e.target.value) : null })} />
              </label>
              <label>Still needed from
                <select value={settings.method} onChange={(e) => preview({ ...settings, method: Number(e.target.value) })}>
                  <option value={1}>1 · Remaining budget</option>
                  <option value={2}>2 · Typed hours to go</option>
                </select>
              </label>
              {settings.method === 2 && (
                <label>Project total to go
                  <input type="number" min="0" value={settings.typed_total ?? ""} placeholder="Or type per role below"
                    onChange={(e) => preview({ ...settings, typed_total: e.target.value === "" ? null : Number(e.target.value) })} />
                </label>
              )}
              <span className="sub">{result.applied ? `Applied ${result.applied_at}` : "Not applied: the plan uses the baseline."}</span>
            </div>

            <div className="tablewrap">
              <table className="edit-table">
                <thead>
                  <tr><th>Role code</th><th>Role</th><th className="n">Current budget h</th><th className="n">Actual h</th><th className="n">Remaining budget h</th><th>Still needed from</th><th className="n">Still needed h</th><th className="n">At completion h</th><th className="n">Variance h</th><th /></tr>
                </thead>
                <tbody>
                  {included.map((row) => {
                    const role = roles.find((r) => r.id === row.role_id)
                    return (
                      <tr key={String(row.role_id)}>
                        <td>{role?.code || ""}</td>
                        <td>{role?.name || "Unassigned"}</td>
                        <td className="n">{fmtHours(row.current_budget)}</td>
                        <td className="n">{fmtHours(row.actual)}</td>
                        <td className="n">{fmtHours(row.remaining_budget)}</td>
                        <td>{fmtWeek(row.still_needed_from)}</td>
                        <td className="n">
                          {settings.method === 2 && row.role_id !== null ? (
                            <input className="cell" type="number" min="0" aria-label={`${role?.name} hours to go`}
                              defaultValue={settings.typed?.[row.role_id] ?? ""} placeholder={fmtHours(row.still_needed)}
                              key={`${row.role_id}-${settings.typed?.[row.role_id]}`}
                              onBlur={(e) => {
                                const typed = { ...settings.typed }
                                if (e.target.value === "") delete typed[row.role_id]
                                else typed[row.role_id] = Number(e.target.value)
                                preview({ ...settings, typed })
                              }} />
                          ) : fmtHours(row.still_needed)}
                        </td>
                        <td className="n">{fmtHours(row.at_completion)}</td>
                        <td className={`n ${row.variance < 0 ? "bad-text" : ""}`}>{fmtHours(row.variance)}</td>
                        <td><button type="button" className="btn sm" title="Leave this role out of the forecast, its totals and charts" onClick={() => toggleOut(row.role_id, true)}>×</button></td>
                      </tr>
                    )
                  })}
                  {result.pending_in_forecast > 0 && (
                    <tr className="muted">
                      <td colSpan={7}>Pending changes marked "Include in forecast"</td>
                      <td className="n">{fmtHours(result.pending_in_forecast)}</td><td colSpan={2} />
                    </tr>
                  )}
                  <tr className="total-row">
                    <td colSpan={2}>Total</td>
                    <td className="n">{fmtHours(result.totals.current_budget)}</td>
                    <td className="n">{fmtHours(result.totals.actual)}</td>
                    <td className="n">{fmtHours(result.totals.remaining_budget)}</td>
                    <td />
                    <td className="n">{fmtHours(result.totals.still_needed)}</td>
                    <td className="n">{fmtHours(result.totals.at_completion)}</td>
                    <td className={`n ${result.totals.variance < 0 ? "bad-text" : ""}`}>{fmtHours(result.totals.variance)}</td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
            {leftOut.length > 0 && (
              <p className="sub">
                Left out: {leftOut.map((row) => (
                  <span key={String(row.role_id)} className="tag">
                    {roleLabel(roles, row.role_id)} <button type="button" className="linkbtn" onClick={() => toggleOut(row.role_id, false)}>undo</button>
                  </span>
                ))}
              </p>
            )}
            <div className="btnrow">
              <button type="button" className="btn primary" disabled={action.busy} onClick={apply}>Apply forecast</button>
              <button type="button" className="btn" disabled={!result.applied} onClick={() => action.run(async () => {
                setResult(await plannerApi(`/projects/${projectId}/forecast`, { method: "DELETE" }))
                setSettings({ method: 1, typed: {}, typed_total: null, left_out: [], status_week: null, finish_week: null })
                setChart(await plannerApi(`/projects/${projectId}/chart`))
                await reload("projects")
              }, "Back to the original plan.")}>Back to original plan</button>
              <button type="button" className="btn" onClick={exportWeekly}>Export weekly forecast (CSV)</button>
            </div>
          </section>
          <ForecastCharts chart={chart} />
        </>
      )}
    </div>
  )
}

const TABS = [
  { id: "actuals", no: "3a", label: "Actual hours" },
  { id: "drill", no: "3b", label: "Drill-down" },
  { id: "report", no: "3c", label: "Manhour report" },
  { id: "forecast", no: "3d", label: "Forecast & charts" },
]

function HoursForecast() {
  const [tab, setTab] = useState("actuals")
  const [projectId, setProjectId] = useState(null)
  return (
    <div className="stack">
      <SubTabs tabs={TABS} value={tab} onChange={setTab} label="Hours and forecast" />
      {tab === "actuals" && <ActualHours />}
      {tab === "drill" && <DrillDown />}
      {tab === "report" && <ManhourReport projectId={projectId} setProjectId={setProjectId} />}
      {tab === "forecast" && <Forecast projectId={projectId} setProjectId={setProjectId} />}
    </div>
  )
}

export default HoursForecast
