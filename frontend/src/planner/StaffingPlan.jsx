import { Fragment, useEffect, useMemo, useState } from "react"
import { downloadCsv, parseCsvObjects } from "./csv.js"
import { FTE_HOURS, fmtHours, fmtPct, fmtWeek, plannerApi, roleLabel, useAction, usePlanner } from "./plannerData.js"
import { FileButton, Notice, Tile } from "./ui.jsx"

const SETTING_FIELDS = [
  ["max_hours", "Max hours per person per week", "number"],
  ["max_projects", "Max projects per person per week", "number"],
  ["gap_weeks", "Keep people on a project through gaps of up to (weeks)", "number"],
  ["min_assignment", "Smallest weekly assignment (hours)", "number"],
  ["shortage_fte", "Flag a shortage above (FTE)", "number"],
  ["band", "Keep the staffing level within (fraction of the curve)", "number"],
  ["use_also_roles", "Use \"also can do\" roles when needed", "checkbox"],
]

function cellKey(c) {
  return `${c.person_id}|${c.project_id}|${c.role_id}|${c.week}`
}

function StaffingSettings({ settings, onSaved }) {
  const { projects } = usePlanner()
  const [form, setForm] = useState(settings)
  const action = useAction()
  const prospective = projects.filter((p) => p.status === "prospective")

  return (
    <details className="card">
      <summary><b>Settings</b> <span className="sub">(saved for every run)</span></summary>
      <Notice error={action.error} message={action.message} />
      <div className="form-grid">
        {SETTING_FIELDS.map(([key, label, type]) => (
          <label key={key} className={type === "checkbox" ? "check" : undefined}>
            {type === "checkbox" ? (
              <><input type="checkbox" checked={!!form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} /> {label}</>
            ) : (
              <>{label}<input type="number" step="any" min="0" value={form[key]} onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })} /></>
            )}
          </label>
        ))}
        <fieldset className="wide">
          <legend>Prospective projects to include</legend>
          {prospective.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={form.prospective_ids.includes(p.id)} onChange={(e) => setForm({
                ...form,
                prospective_ids: e.target.checked ? [...form.prospective_ids, p.id] : form.prospective_ids.filter((id) => id !== p.id),
              })} /> {p.label}
            </label>
          ))}
          {!prospective.length && <span className="sub">No prospective projects.</span>}
        </fieldset>
      </div>
      <button type="button" className="btn primary" onClick={() => action.run(async () => {
        await plannerApi("/staffing/settings", { method: "PUT", body: { values: form } })
        await onSaved()
      }, "Settings saved; run the allocation to use them.")}>Save settings</button>
    </details>
  )
}

function AssignPicker({ row, people, roles, onAssign, onClose }) {
  const sorted = [...people].sort((a, b) =>
    (a.role_id !== row.role_id) - (b.role_id !== row.role_id) || a.name.localeCompare(b.name)
  )
  return (
    <div className="popover" role="dialog" aria-label="Assign">
      <b>Assign {roleLabel(roles, row.role_id)} on {row.project_id}</b>
      <p className="sub">Adds up to the unfilled hours each week to the chosen person, within their free hours.</p>
      <select size={8} onChange={(e) => onAssign(e.target.value)} aria-label="Person">
        {sorted.filter((p) => !["Inactive", "On leave"].includes(p.status)).map((p) => (
          <option key={p.id} value={p.id}>{p.name} — {roleLabel(roles, p.role_id)}</option>
        ))}
      </select>
      <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
    </div>
  )
}

function StaffingPlan() {
  const { people, roles, projects, reload: reloadShared, syncedAt } = usePlanner()
  const [data, setData] = useState(null)
  const [groupBy, setGroupBy] = useState("project")
  const [unit, setUnit] = useState("hours")
  const [assigning, setAssigning] = useState(null)
  const [toGo, setToGo] = useState({})
  const action = useAction()

  const load = () => plannerApi("/staffing").then(setData)
  useEffect(() => {
    // Reload after each ClickUp sync, which also re-runs the allocation
    plannerApi("/staffing").then(setData).catch((err) => action.setError(err.message))
  }, [syncedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const plan = data?.working
  const peopleById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people])
  const projectLabel = (id) => projects.find((p) => p.id === id)?.label || id

  const changed = useMemo(() => new Set((plan?.changes?.cells || []).map(cellKey)), [plan])
  const actualWeeks = useMemo(() => [...new Set((data?.actual_cells || []).map((c) => c.week))].sort(), [data])
  const weeks = plan?.weeks || []

  // Rows: person × project × role, with actual and plan cells
  const rows = useMemo(() => {
    if (!plan) return []
    const map = new Map()
    const add = (c, kind) => {
      const key = `${c.person_id}|${c.project_id}|${c.role_id}`
      if (!map.has(key)) map.set(key, { person_id: c.person_id, project_id: c.project_id, role_id: c.role_id, actual: {}, plan: {} })
      map.get(key)[kind][c.week] = c
    }
    data.actual_cells.forEach((c) => add(c, "actual"))
    plan.cells.forEach((c) => add(c, "plan"))
    return [...map.values()]
  }, [plan, data])

  // A person's planned hours per week, to flag cells over their weekly hours
  const load_ = useMemo(() => {
    const totals = {}
    for (const c of plan?.cells || []) totals[`${c.person_id}|${c.week}`] = (totals[`${c.person_id}|${c.week}`] || 0) + c.hours
    return totals
  }, [plan])

  if (!data) return <><Notice error={action.error} /><p className="sub">Loading…</p></>

  const show = (hours, person) => (unit === "fte" ? fmtHours(hours / (person?.hours_per_week || FTE_HOURS), 2) : fmtHours(hours, 1))
  const runPlan = (minimum) => action.run(async () => setData(await plannerApi("/staffing/run", { method: "POST", body: { minimum_changes: minimum } })),
    minimum ? "Re-run done; changed cells are outlined." : "Working plan built.")

  const setCell = (row, week, value) => action.run(async () => setData(await plannerApi("/staffing/cell", {
    method: "PUT", body: { person_id: row.person_id, project_id: row.project_id, role_id: row.role_id, week, hours: value },
  })))

  const exportPlan = () => downloadCsv("staffing-plan", ["Person", "Person ID", "Project ID", "Project", "Role", ...actualWeeks, ...weeks],
    rows.map((r) => [peopleById[r.person_id]?.name || r.person_id, r.person_id, r.project_id, projectLabel(r.project_id),
      roles.find((x) => x.id === r.role_id)?.name || "",
      ...actualWeeks.map((w) => r.actual[w]?.hours ?? ""), ...weeks.map((w) => (r.plan[w] && !r.plan[w].standby ? r.plan[w].hours : ""))]))

  const importPlan = (text) => action.run(async () => {
    const { headers, keys, rows: parsed } = parseCsvObjects(text)
    const weekCols = headers.map((h, i) => [h.trim(), keys[i]]).filter(([h]) => /^\d{4}-\d{2}-\d{2}$/.test(h))
    const body = parsed.map((r) => ({
      person_id: r.person_id, person: r.person, project_id: r.project_id, role: r.role,
      weeks: Object.fromEntries(weekCols.map(([week, key]) => [week, r[key]]).filter(([, v]) => v !== "")),
    }))
    const result = await plannerApi("/staffing/import", { method: "POST", body: { rows: body } })
    setData(result)
    return result
  }, (result) => `${result.imported} plan cells loaded as hand-typed cells (actual weeks always come from ClickUp).`)

  // Groups for the grid
  const groupKey = (r) => (groupBy === "person" ? r.person_id : groupBy === "role" ? String(r.role_id) : r.project_id)
  const groupLabel = (key) => (groupBy === "person" ? peopleById[key]?.name || key : groupBy === "role" ? roleLabel(roles, key === "null" ? null : key) : projectLabel(key))
  const unfilledFor = (key) => (plan?.unfilled || []).filter((u) => groupBy === "project" ? u.project_id === key : groupBy === "role" ? String(u.role_id) === key : false)
  const groups = [...new Set([...rows.map(groupKey), ...(groupBy !== "person" ? (plan?.unfilled || []).map((u) => (groupBy === "role" ? String(u.role_id) : u.project_id)) : [])])]
    .sort((a, b) => groupLabel(a).localeCompare(groupLabel(b)))

  const renderRow = (r) => {
    const person = peopleById[r.person_id]
    return (
      <tr key={`${r.person_id}|${r.project_id}|${r.role_id}`}>
        <td className="sticky">
          {groupBy !== "person" && <b>{person?.name || r.person_id}</b>}
          {groupBy !== "project" && <div>{projectLabel(r.project_id)}</div>}
          {groupBy !== "role" && <div className="sub">{roleLabel(roles, r.role_id)}</div>}
        </td>
        {actualWeeks.map((w) => <td key={w} className="n actual">{r.actual[w] ? show(r.actual[w].hours, person) : ""}</td>)}
        {weeks.map((w) => {
          const c = r.plan[w]
          const over = (load_[`${r.person_id}|${w}`] || 0) > (person?.hours_per_week || FTE_HOURS) + 0.01
          const classes = ["n", c?.manual && "manual", c?.standby && "standby", over && c && "over", changed.has(`${r.person_id}|${r.project_id}|${r.role_id}|${w}`) && "changed"].filter(Boolean).join(" ")
          return (
            <td key={w} className={classes} title={c?.manual ? "manual" : c?.standby ? "standby (held through a short gap)" : over ? "over their weekly hours" : undefined}>
              {unit === "hours" ? (
                <input
                  className="cell"
                  type="number"
                  min="0"
                  aria-label={`${person?.name} ${r.project_id} ${w}`}
                  defaultValue={c && !c.standby ? c.hours : ""}
                  key={`${w}-${c?.hours}-${c?.manual}`}
                  onBlur={(e) => {
                    const value = e.target.value === "" ? null : Number(e.target.value)
                    if (value === (c && !c.standby ? c.hours : null)) return
                    setCell(r, w, value)
                  }}
                />
              ) : c ? show(c.hours, person) : ""}
            </td>
          )
        })}
      </tr>
    )
  }

  const renderUnfilled = (u) => (
    <tr key={`u|${u.project_id}|${u.role_id}`} className="unfilled-row">
      <td className="sticky">
        <b>Unfilled</b> {groupBy !== "project" && projectLabel(u.project_id)} {groupBy !== "role" && <span className="sub">{roleLabel(roles, u.role_id)}</span>}
        <button type="button" className="btn sm" onClick={() => setAssigning(u)}>Assign</button>
        {assigning === u && (
          <AssignPicker row={u} people={people} roles={roles} onClose={() => setAssigning(null)} onAssign={(personId) => action.run(async () => {
            setData(await plannerApi("/staffing/assign", { method: "POST", body: { project_id: u.project_id, role_id: u.role_id, person_id: personId } }))
            setAssigning(null)
          })} />
        )}
      </td>
      {actualWeeks.map((w) => <td key={w} className="actual" />)}
      {weeks.map((w) => <td key={w} className="n bad-text">{u.weeks[w] ? show(u.weeks[w]) : ""}</td>)}
    </tr>
  )

  return (
    <div className="stack">
      <StaffingSettings key={JSON.stringify(data.settings)} settings={data.settings} onSaved={load} />
      <section className="card">
        <div className="btnrow">
          <button type="button" className="btn primary" disabled={action.busy} onClick={() => runPlan(false)}>Run allocation</button>
          <button type="button" className="btn" disabled={!plan || action.busy} onClick={() => action.run(async () => setData(await plannerApi("/staffing/save", { method: "POST" })), "Saved as the staffing plan.")}>Save as staffing plan</button>
          <button type="button" className="btn" disabled={!data.saved || action.busy} onClick={() => runPlan(true)}>Re-run with minimum changes</button>
          <button type="button" className="btn" disabled={!plan} onClick={exportPlan}>Export plan (CSV)</button>
          <FileButton label="Load edited copy" onText={importPlan} />
        </div>
        <p className="sub">
          {data.saved ? `Saved plan: ${data.saved.saved_at.replace("T", " ")}, ${fmtHours(data.saved.tiles.unfilled_hours)} h unfilled.` : "No saved plan yet."}{" "}
          {plan ? `Working plan built ${plan.created_at.replace("T", " ")}.` : "Run the allocation to build a working plan."}
        </p>
        <Notice error={action.error} message={action.message} />
      </section>

      {plan && (
        <>
          <div className="tiles">
            <Tile label="Coverage" value={fmtPct(plan.tiles.coverage)} tone={plan.tiles.coverage < 0.95 ? "warn" : "good"} />
            <Tile label="Unfilled hours" value={fmtHours(plan.tiles.unfilled_hours)} tone={plan.tiles.unfilled_hours > 0 ? "bad" : undefined} />
            <Tile label="Idle hours" value={fmtHours(plan.tiles.idle_hours)} />
            <Tile label="Standby hours" value={fmtHours(plan.tiles.standby_hours)} />
            <Tile label="Re-mobilizations" value={plan.tiles.remobilizations} />
          </div>

          <section className="card">
            <h3>What to do</h3>
            {!plan.advice.length && <p className="sub">Nothing urgent.</p>}
            <ol className="advice">
              {plan.advice.map((item, i) => (
                <li key={i} className={`advice-${item.kind}`}>
                  {item.message}
                  {item.kind === "takeover" && (
                    <button type="button" className="btn sm" onClick={() => action.run(async () => setData(await plannerApi("/staffing/takeover", {
                      method: "POST", body: { project_id: item.project_id, role_id: item.role_id, from_person: item.from_person, to_person: item.to_person, week_from: item.week },
                    })), "Take-over approved; it applies from that week on.")}>Approve take-over</button>
                  )}
                </li>
              ))}
            </ol>
          </section>

          <section className="card">
            <div className="toolbar">
              <h3>Staffing plan</h3>
              <div className="left">
                <div className="seg" role="group" aria-label="Group by">
                  {[["person", "Person"], ["project", "Project"], ["role", "Role"]].map(([v, l]) => (
                    <button key={v} type="button" aria-pressed={groupBy === v} onClick={() => setGroupBy(v)}>{l}</button>
                  ))}
                </div>
                <div className="seg" role="group" aria-label="Units">
                  <button type="button" aria-pressed={unit === "hours"} onClick={() => setUnit("hours")}>Hours</button>
                  <button type="button" aria-pressed={unit === "fte"} onClick={() => setUnit("fte")}>FTE</button>
                </div>
              </div>
            </div>
            <p className="sub">
              Grey weeks are actual hours from ClickUp (read-only). Type in a cell to fix it by hand (outlined, "manual"); red cells are over the person's weekly hours.
              {plan.changes && ` Re-run changed ${plan.changes.cells.length} cells for ${plan.changes.people.length} people on ${plan.changes.projects.length} projects (outlined).`}
            </p>
            <div className="tablewrap grid-wrap tall">
              <table className="grid-table staffing">
                <thead>
                  <tr>
                    <th className="sticky">{groupBy === "person" ? "Project / role" : groupBy === "project" ? "Person / role" : "Person / project"}</th>
                    {actualWeeks.map((w) => <th key={w} className="n actual">{fmtWeek(w)}</th>)}
                    {weeks.map((w) => <th key={w} className="n">{fmtWeek(w)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => {
                    const groupRows = rows.filter((r) => groupKey(r) === g)
                    const unfilled = unfilledFor(g)
                    const hasGap = unfilled.some((u) => Object.values(u.weeks).some((h) => h > 0))
                    return (
                      <Fragment key={g}>
                        <tr className="group-row">
                          <td className="sticky">{hasGap && <span className="dot" title="Some weeks have unfilled hours" />} {groupLabel(g)}</td>
                          {actualWeeks.map((w) => <td key={w} className="n actual">{(() => { const t = groupRows.reduce((sum, r) => sum + (r.actual[w]?.hours || 0), 0); return t ? fmtHours(t, 1) : "" })()}</td>)}
                          {weeks.map((w) => {
                            const total = groupRows.reduce((s, r) => s + (r.plan[w] && !r.plan[w].standby ? r.plan[w].hours : 0), 0)
                            return <td key={w} className="n">{total ? show(total, groupBy === "person" ? peopleById[g] : null) : ""}</td>
                          })}
                        </tr>
                        {groupRows.map(renderRow)}
                        {unfilled.map(renderUnfilled)}
                      </Fragment>
                    )
                  })}
                  {groupBy === "person" && plan.unfilled.map(renderUnfilled)}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <h3>Plan vs forecast</h3>
            <p className="sub">
              Forecast hours remaining, planned hours and the gap per project × role. Type hours to go ("Manual") to make them that project's
              method 2 forecast.
            </p>
            <table className="edit-table">
              <thead><tr><th>Project</th><th>Role</th><th className="n">Forecast h</th><th className="n">Planned h</th><th className="n">Gap h</th><th>Manual hours to go</th></tr></thead>
              <tbody>
                {data.plan_vs_forecast.map((row) => {
                  const key = `${row.project_id}|${row.role_id}`
                  return (
                    <tr key={key}>
                      <td>{projectLabel(row.project_id)}</td>
                      <td>{roleLabel(roles, row.role_id)}</td>
                      <td className="n">{fmtHours(row.forecast)}</td>
                      <td className="n">{fmtHours(row.planned)}</td>
                      <td className={`n ${Math.abs(row.gap) > 0.5 ? "bad-text" : ""}`}>{fmtHours(row.gap)}</td>
                      <td>
                        <input className="cell" type="number" min="0" value={toGo[key] ?? ""} onChange={(e) => setToGo({ ...toGo, [key]: e.target.value })} aria-label="Manual hours to go" />
                        <button type="button" className="btn sm" disabled={toGo[key] === undefined || toGo[key] === ""} onClick={() => action.run(async () => {
                          const typed = Object.fromEntries(Object.entries(toGo)
                            .filter(([k, v]) => k.startsWith(`${row.project_id}|`) && v !== "")
                            .map(([k, v]) => [k.split("|")[1], Number(v)]))
                          setData(await plannerApi("/staffing/manual-to-go", { method: "POST", body: { project_id: row.project_id, typed } }))
                          await reloadShared("projects")
                        }, "Applied as the project's method 2 forecast. Run the allocation again to use it.")}>Use</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  )
}

export default StaffingPlan
