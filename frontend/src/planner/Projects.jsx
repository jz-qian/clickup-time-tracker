import { useCallback, useEffect, useState } from "react"
import { downloadCsv, parseCsvObjects } from "./csv.js"
import DataTable from "./DataTable.jsx"
import LineChart from "./LineChart.jsx"
import { fmtHours, fmtWeek, plannerApi, roleLabel, useAction, usePlanner, weekRange } from "./plannerData.js"
import { FileButton, Notice, RoleSelect, SubTabs } from "./ui.jsx"

const STATUS_LABELS = { existing: "Existing", prospective: "Prospective", completed: "Completed" }

function emptyProject(overrides = {}) {
  return {
    id: "", clickup_list_id: null, client_id: "", name: "", description: "", type_id: null,
    status: "existing", use_as_history: false, start_date: "", finish_date: "", budget_hours: null, ...overrides,
  }
}

// 1.3 project record form (type is required whenever a campaign is created or confirmed)
function ProjectForm({ initial, isNew, onSaved, onCancel }) {
  const { clients, types } = usePlanner()
  const [form, setForm] = useState(initial)
  const action = useAction()
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value })

  const submit = () => action.run(async () => {
    const body = {
      ...form,
      type_id: form.type_id ? Number(form.type_id) : null,
      budget_hours: form.budget_hours === "" || form.budget_hours === null ? null : Number(form.budget_hours),
    }
    if (isNew) {
      await plannerApi("/projects", { method: "POST", body })
      return onSaved(body)
    }
    const result = await plannerApi(`/projects/${initial.id}`, { method: "PUT", body })
    // 2.6: the budget changed on a project with a baseline
    if (result.ask_scale_baseline && window.confirm(
      `Scale the baseline to the new budget of ${body.budget_hours} h, keeping its shape, dates and role split?`
    )) {
      await plannerApi(`/projects/${initial.id}/baseline/scale`, { method: "POST", body: { total: body.budget_hours } })
    }
    return onSaved(body)
  })

  return (
    <div className="form-grid">
      <Notice error={action.error} />
      <label>Project ID
        <input value={form.id || form.clickup_list_id || ""} disabled={!isNew} onChange={set("id")} placeholder="Default: the ClickUp List ID" />
      </label>
      <label>Name <input value={form.name} onChange={set("name")} /></label>
      <label className="wide">Short description <input value={form.description} onChange={set("description")} /></label>
      <label>Client
        <select value={form.client_id || ""} onChange={set("client_id")}>
          <option value="">Pick a client</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label>Type
        <select value={form.type_id || ""} onChange={set("type_id")}>
          <option value="">Pick a type (use the client's brief)</option>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label>Status
        <select value={form.status} onChange={set("status")}>
          {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={form.use_as_history} onChange={set("use_as_history")} /> Use as history (a fair example of its type)</label>
      <label>Start <input type="date" value={form.start_date || ""} onChange={set("start_date")} /></label>
      <label>Planned finish <input type="date" value={form.finish_date || ""} onChange={set("finish_date")} /></label>
      <label>Budget hours <input type="number" min="0" value={form.budget_hours ?? ""} onChange={set("budget_hours")} placeholder="Blank: suggested from history" /></label>
      <div className="btnrow wide">
        <button type="button" className="btn primary" disabled={action.busy} onClick={submit}>{isNew ? "Add project" : "Save project"}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  )
}

// 2.3–2.6 baseline: build from history or shapes, preview, save, edit
function BaselinePanel({ project }) {
  const { roles, types } = usePlanner()
  const [data, setData] = useState(null)
  const [source, setSource] = useState({ kind: "type", total_hours: "", project_ids: [], rows: [] })
  const [preview, setPreview] = useState(null)
  const action = useAction()

  const load = useCallback(async () => {
    const result = await plannerApi(`/projects/${project.id}/baseline`)
    setData(result)
    setSource((s) => ({ ...s, kind: s.kind === "type" && result.sources.recommended !== "type" ? result.sources.recommended : s.kind }))
  }, [project.id])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((err) => action.setError(err.message))
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <p className="sub">Loading baseline…</p>
  const { sources } = data
  const typeName = types.find((t) => t.id === project.type_id)?.name

  const buildPreview = () => action.run(async () => {
    const body = { ...source, start: project.start_date, finish: project.finish_date, total_hours: source.total_hours === "" ? null : Number(source.total_hours) }
    setPreview(await plannerApi(`/projects/${project.id}/baseline/preview`, { method: "POST", body: { source: body } }))
  })

  const save = (mode) => action.run(async () => {
    setData(await plannerApi(`/projects/${project.id}/baseline/save`, { method: "POST", body: { plan: preview.plan, mode } }))
    setPreview(null)
  }, mode === "roles" ? "Saved; other roles kept their baseline." : "Baseline replaced.")

  const planRoles = Object.keys(data.plan)
  const planWeeks = Object.keys(data.weekly)
  const weeks = planWeeks.length ? weekRange(planWeeks[0], planWeeks[planWeeks.length - 1]) : []

  const addRoleRow = () => setSource({
    ...source,
    rows: [...source.rows, { role_id: roles[0]?.id ?? null, start: project.start_date || "", end: project.finish_date || "", hours: "", shape: "s_curve" }],
  })

  const loadTable = (text) => {
    const { rows } = parseCsvObjects(text)
    setSource({ ...source, kind: "table", rows: rows.map((r) => ({ role: r.role, week: r.week, hours: r.hours })) })
  }

  return (
    <div className="stack">
      <Notice error={action.error} message={action.message} />
      <section className="card">
        <h3>Build baseline</h3>
        <div className="seg" role="radiogroup" aria-label="Baseline source">
          {[
            ["type", `Type${typeName ? `: ${typeName}` : ""} (${sources.type_projects.length} past)`],
            ["client", `Client's past campaigns (${sources.client_projects.length})`],
            ["projects", "Pick past projects"],
            ["roles", "Estimate by role"],
            ["table", "Spreadsheet (Role, Week, Hours)"],
          ].map(([kind, label]) => (
            <button key={kind} type="button" aria-pressed={source.kind === kind} onClick={() => setSource({ ...source, kind })}>
              {label}{sources.recommended === kind ? " ★" : ""}
            </button>
          ))}
        </div>
        {source.kind === "type" && sources.type_projects.length < 2 && (
          <p className="warn-text">
            This type has {sources.type_projects.length} completed history project{sources.type_projects.length === 1 ? "" : "s"};
            the client's past campaigns or standard shapes may fit better.
          </p>
        )}
        {["type", "client", "projects"].includes(source.kind) && (
          <div className="field-row">
            <span className="sub">From {project.start_date || "?"} to {project.finish_date || "?"} (the project's dates).</span>
            <label>Total hours
              <input type="number" min="0" value={source.total_hours} placeholder="Blank: past average, scaled by duration"
                onChange={(e) => setSource({ ...source, total_hours: e.target.value })} />
            </label>
          </div>
        )}
        {source.kind === "projects" && (
          <div className="checklist">
            {sources.all_history.map((p) => (
              <label key={p.id}>
                <input type="checkbox" checked={source.project_ids.includes(p.id)} onChange={(e) => setSource({
                  ...source,
                  project_ids: e.target.checked ? [...source.project_ids, p.id] : source.project_ids.filter((id) => id !== p.id),
                })} />
                {p.id} · {p.name}
              </label>
            ))}
            {!sources.all_history.length && <p className="sub">No completed projects are ticked "Use as history" yet.</p>}
          </div>
        )}
        {source.kind === "roles" && (
          <div className="tablewrap">
            <table className="edit-table">
              <thead><tr><th>Role</th><th>Start</th><th>End</th><th>Hours</th><th>Shape</th><th /></tr></thead>
              <tbody>
                {source.rows.map((row, i) => {
                  const update = (patch) => setSource({ ...source, rows: source.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
                  return (
                    <tr key={i}>
                      <td><RoleSelect roles={roles} value={row.role_id} allowBlank={false} onChange={(id) => update({ role_id: id })} /></td>
                      <td><input type="date" value={row.start} onChange={(e) => update({ start: e.target.value })} /></td>
                      <td><input type="date" value={row.end} onChange={(e) => update({ end: e.target.value })} /></td>
                      <td><input type="number" min="0" value={row.hours} onChange={(e) => update({ hours: e.target.value })} /></td>
                      <td>
                        <select value={row.shape} onChange={(e) => update({ shape: e.target.value })}>
                          {sources.shapes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </td>
                      <td><button type="button" className="btn sm" onClick={() => setSource({ ...source, rows: source.rows.filter((_, j) => j !== i) })}>Remove</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <p className="sub">Several rows for one role give it separate phases.</p>
            <button type="button" className="btn sm" onClick={addRoleRow}>Add row</button>
          </div>
        )}
        {source.kind === "table" && (
          <div className="field-row">
            <FileButton label="Load CSV (Role, Week, Hours)" onText={loadTable} />
            <button type="button" className="btn sm" onClick={() => downloadCsv("baseline-template", ["Role", "Week", "Hours"], [[roles[0]?.name || "Civil Engineer", project.start_date || "2026-01-05", 40]])}>Download template</button>
            <span className="sub">{source.rows.length ? `${source.rows.length} rows loaded.` : "Roles match by name or code; weeks by any date in the week."}</span>
          </div>
        )}
        <div className="btnrow">
          <button type="button" className="btn primary" disabled={action.busy} onClick={buildPreview}>Build preview</button>
        </div>
      </section>

      {preview && (
        <section className="card">
          <h3>Preview</h3>
          {preview.info?.from_projects && <p className="sub">Built from {preview.info.from_projects.join(", ")}: {fmtHours(preview.info.total_hours, 0)} h over {preview.info.weeks} weeks.</p>}
          <table className="edit-table compact">
            <thead><tr><th>Role</th><th className="n">Current h</th><th className="n">New h</th></tr></thead>
            <tbody>
              {preview.roles.map((r) => (
                <tr key={String(r.role_id)}><td>{roleLabel(roles, r.role_id)}</td><td className="n">{fmtHours(r.current)}</td><td className="n">{fmtHours(r.new)}</td></tr>
              ))}
            </tbody>
          </table>
          {(() => {
            const all = Object.keys({ ...preview.current_weekly, ...preview.new_weekly }).sort()
            const span = all.length ? weekRange(all[0], all[all.length - 1]) : []
            return (
              <LineChart
                title="Weekly hours: current vs new baseline"
                weeks={span}
                series={[
                  { name: "Current", color: "var(--s-target)", dashed: true, values: span.map((w) => preview.current_weekly[w] ?? 0) },
                  { name: "New", color: "var(--accent)", values: span.map((w) => preview.new_weekly[w] ?? 0) },
                ]}
              />
            )
          })()}
          <div className="btnrow">
            <button type="button" className="btn primary" onClick={() => save("all")}>Replace all</button>
            <button type="button" className="btn" onClick={() => save("roles")}>Replace only these roles</button>
            <button type="button" className="btn" onClick={() => setPreview(null)}>Discard</button>
          </div>
        </section>
      )}

      <section className="card">
        <div className="toolbar">
          <h3>Current baseline</h3>
          {planRoles.length > 0 && (
            <button type="button" className="btn sm danger" onClick={() => window.confirm("Delete this project's baseline?") && action.run(async () => {
              await plannerApi(`/projects/${project.id}/baseline`, { method: "DELETE" })
              await load()
            })}>Delete baseline</button>
          )}
        </div>
        {!planRoles.length ? (
          <p className="sub">None yet. Projects without a baseline are left out of the forecast and the staffing plan.</p>
        ) : (
          <>
            <p className="sub">Edit any week, or a role's total (its weeks are scaled to keep the shape).</p>
            <div className="tablewrap grid-wrap">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th className="sticky">Role</th>
                    <th className="n">Total</th>
                    {weeks.map((w) => <th key={w} className="n">{fmtWeek(w)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {planRoles.map((roleId) => (
                    <tr key={roleId}>
                      <td className="sticky">{roleLabel(roles, roleId)}</td>
                      <td className="n">
                        <input
                          className="cell"
                          type="number"
                          defaultValue={data.role_totals[roleId]}
                          key={`t-${roleId}-${data.role_totals[roleId]}`}
                          aria-label={`${roleLabel(roles, roleId)} total`}
                          onBlur={(e) => Number(e.target.value) !== data.role_totals[roleId] && action.run(async () => {
                            setData(await plannerApi(`/projects/${project.id}/baseline/role-total`, { method: "PUT", body: { role_id: Number(roleId), total: Number(e.target.value) } }))
                          })}
                        />
                      </td>
                      {weeks.map((w) => (
                        <td key={w} className="n">
                          <input
                            className="cell"
                            type="number"
                            defaultValue={data.plan[roleId][w] ?? ""}
                            key={`${roleId}-${w}-${data.plan[roleId][w]}`}
                            aria-label={`${roleLabel(roles, roleId)} ${w}`}
                            onBlur={(e) => {
                              const value = e.target.value === "" ? null : Number(e.target.value)
                              if (value === (data.plan[roleId][w] ?? null)) return
                              action.run(async () => setData(await plannerApi(`/projects/${project.id}/baseline/week`, {
                                method: "PUT", body: { role_id: Number(roleId), week: w, hours: value },
                              })))
                            }}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr className="total-row">
                    <td className="sticky">Total</td>
                    <td className="n">{fmtHours(Object.values(data.role_totals).reduce((a, b) => a + b, 0))}</td>
                    {weeks.map((w) => <td key={w} className="n">{fmtHours(data.weekly[w] ?? 0)}</td>)}
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  )
}

// 3.1–3.3 budget summary
function BudgetPanel({ project }) {
  const { roles } = usePlanner()
  const [data, setData] = useState(null)
  const action = useAction()

  useEffect(() => {
    plannerApi(`/projects/${project.id}/budget`).then(setData).catch((err) => action.setError(err.message))
  }, [project.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <p className="sub">Loading budget…</p>
  const total = (key) => data.rows.reduce((sum, r) => sum + r[key], 0)

  return (
    <section className="card">
      <h3>Budget</h3>
      <p className="sub">Original budget defaults to each role's baseline total; type over it to change it. Current = original + approved changes. Pending changes are shown apart and never added in.</p>
      <Notice error={action.error} />
      <table className="edit-table">
        <thead><tr><th>Role</th><th className="n">Original budget h</th><th className="n">Approved changes h</th><th className="n">Current budget h</th><th className="n">Pending changes h</th></tr></thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={String(row.role_id)}>
              <td>{roleLabel(roles, row.role_id)}</td>
              <td className="n">
                <input
                  className="cell"
                  type="number"
                  defaultValue={row.original}
                  key={`${row.role_id}-${row.original}`}
                  aria-label={`${roleLabel(roles, row.role_id)} original budget`}
                  onBlur={(e) => Number(e.target.value) !== row.original && action.run(async () => setData(
                    await plannerApi(`/projects/${project.id}/budget/${row.role_id}`, { method: "PUT", body: { original_hours: e.target.value === "" ? null : Number(e.target.value) } })
                  ))}
                />
              </td>
              <td className="n">{fmtHours(row.approved)}</td>
              <td className="n"><b>{fmtHours(row.current)}</b></td>
              <td className="n">{fmtHours(row.pending)}</td>
            </tr>
          ))}
          <tr className="total-row">
            <td>Total</td>
            <td className="n">{fmtHours(total("original"))}</td>
            <td className="n">{fmtHours(total("approved"))}</td>
            <td className="n">{fmtHours(total("current"))}</td>
            <td className="n">{fmtHours(total("pending"))}</td>
          </tr>
        </tbody>
      </table>
    </section>
  )
}

// 3.2 change log
function ChangeOrdersPanel({ project }) {
  const { roles } = usePlanner()
  const [data, setData] = useState(null)
  const [editing, setEditing] = useState(null)
  const action = useAction()

  useEffect(() => {
    plannerApi(`/projects/${project.id}/budget`).then(setData).catch((err) => action.setError(err.message))
  }, [project.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <p className="sub">Loading changes…</p>

  const startNew = () => setEditing({ number: data.next_number, date: new Date().toISOString().slice(0, 10), description: "", status: "Pending", include_in_forecast: false, lines: [] })

  const saveChange = () => action.run(async () => {
    const path = editing.id ? `/projects/${project.id}/changes/${editing.id}` : `/projects/${project.id}/changes`
    setData(await plannerApi(path, { method: editing.id ? "PUT" : "POST", body: editing }))
    setEditing(null)
  }, "Change saved; the forecast and reports use it right away.")

  const exportLog = () => downloadCsv(
    `${project.id}-change-log`,
    ["Change #", "Date", "Description", "Status", "Include in forecast", "Role", "Hours"],
    data.changes.flatMap((c) => (c.lines.length ? c.lines : [{ role_id: null, hours: "" }]).map((line) => [
      c.number, c.date, c.description, c.status, c.include_in_forecast ? "Yes" : "No",
      line.role_id ? roles.find((r) => r.id === line.role_id)?.name : "", line.hours,
    ]))
  )

  const importLog = (text) => action.run(async () => {
    const { rows } = parseCsvObjects(text)
    const result = await plannerApi(`/projects/${project.id}/changes/import`, { method: "POST", body: { rows } })
    setData(result)
    return result
  }, (result) => `${result.imported} changes loaded.`)

  return (
    <section className="card">
      <div className="toolbar">
        <h3>Change orders</h3>
        <div className="left">
          <button type="button" className="btn sm primary" onClick={startNew}>Add change</button>
          <button type="button" className="btn sm" onClick={exportLog}>Download Excel (CSV)</button>
          <FileButton label="Upload Excel (CSV)" onText={importLog} />
        </div>
      </div>
      <Notice error={action.error} message={action.message} />
      <table className="edit-table">
        <thead><tr><th>Change #</th><th>Date</th><th>Description</th><th>Status</th><th>Include in forecast</th><th className="n">Total h</th></tr></thead>
        <tbody>
          {data.changes.map((c) => (
            <tr key={c.id} className={`clickable ${c.status === "Rejected" ? "muted" : ""}`} onClick={() => setEditing(structuredClone(c))}>
              <td>{c.number}</td><td>{c.date}</td><td>{c.description}</td>
              <td><span className={`tag ${c.status.toLowerCase()}`}>{c.status}</span></td>
              <td>{c.status === "Pending" ? (c.include_in_forecast ? "Yes" : "No") : "-"}</td>
              <td className="n">{fmtHours(c.total)}</td>
            </tr>
          ))}
          {!data.changes.length && <tr><td colSpan={6} className="sub">No changes yet.</td></tr>}
        </tbody>
      </table>

      {editing && (
        <div className="editor">
          <h4>{editing.id ? `Edit ${editing.number}` : "New change"}</h4>
          <div className="form-grid">
            <label>Change # <input value={editing.number} onChange={(e) => setEditing({ ...editing, number: e.target.value })} /></label>
            <label>Date <input type="date" value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} /></label>
            <label className="wide">Description <input value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></label>
            <label>Status
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option>Pending</option><option>Approved</option><option>Rejected</option>
              </select>
            </label>
            {editing.status === "Pending" && (
              <label className="check"><input type="checkbox" checked={editing.include_in_forecast} onChange={(e) => setEditing({ ...editing, include_in_forecast: e.target.checked })} /> Include in forecast</label>
            )}
          </div>
          <table className="edit-table compact">
            <thead><tr><th>Role</th><th>Hours (negative for a reduction)</th><th /></tr></thead>
            <tbody>
              {editing.lines.map((line, i) => (
                <tr key={i}>
                  <td><RoleSelect roles={roles} value={line.role_id} allowBlank={false} onChange={(id) => setEditing({ ...editing, lines: editing.lines.map((l, j) => (j === i ? { ...l, role_id: id } : l)) })} /></td>
                  <td><input type="number" value={line.hours} onChange={(e) => setEditing({ ...editing, lines: editing.lines.map((l, j) => (j === i ? { ...l, hours: e.target.value } : l)) })} /></td>
                  <td><button type="button" className="btn sm" onClick={() => setEditing({ ...editing, lines: editing.lines.filter((_, j) => j !== i) })}>Remove</button></td>
                </tr>
              ))}
              <tr className="total-row"><td>Change total</td><td>{fmtHours(editing.lines.reduce((s, l) => s + (Number(l.hours) || 0), 0))}</td><td /></tr>
            </tbody>
          </table>
          <div className="btnrow">
            <button type="button" className="btn sm" onClick={() => setEditing({ ...editing, lines: [...editing.lines, { role_id: roles[0]?.id, hours: "" }] })}>Add line</button>
            <button type="button" className="btn primary" onClick={saveChange}>Save change</button>
            {editing.id && <button type="button" className="btn danger" onClick={() => window.confirm(`Delete ${editing.number}?`) && action.run(async () => {
              setData(await plannerApi(`/projects/${project.id}/changes/${editing.id}`, { method: "DELETE" }))
              setEditing(null)
            })}>Delete</button>}
            <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  )
}

function ProjectDetail({ project, onBack }) {
  const { reload } = usePlanner()
  const [tab, setTab] = useState("project")
  return (
    <div className="stack">
      <div className="toolbar">
        <h2>{project.label}</h2>
        <button type="button" className="btn" onClick={onBack}>← All projects</button>
      </div>
      <SubTabs
        label="Project"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "project", no: "2a", label: "Project" },
          { id: "baseline", no: "2b", label: "Baseline" },
          { id: "budget", no: "2c", label: "Budget" },
          { id: "changes", no: "2d", label: "Change orders" },
        ]}
      />
      {tab === "project" && (
        <section className="card">
          <ProjectForm key={project.id} initial={{ ...project }} onSaved={() => reload("projects", "types")} />
        </section>
      )}
      {tab === "baseline" && <BaselinePanel project={project} />}
      {tab === "budget" && <BudgetPanel project={project} />}
      {tab === "changes" && <ChangeOrdersPanel project={project} />}
    </div>
  )
}

function Projects({ openProjectId, onOpenProject }) {
  const { projects, reload } = usePlanner()
  const [adding, setAdding] = useState(null)
  const [unrecorded, setUnrecorded] = useState([])
  const action = useAction()

  useEffect(() => {
    plannerApi("/projects/unrecorded").then(setUnrecorded).catch(() => {})
  }, [projects])

  const open = projects.find((p) => p.id === openProjectId)
  if (open) return <ProjectDetail project={open} onBack={() => onOpenProject(null)} />

  const setStatus = (project, status) => action.run(async () => {
    await plannerApi(`/projects/${project.id}`, { method: "PUT", body: { ...project, status } })
    await reload("projects")
  }, `${project.label} is now ${STATUS_LABELS[status].toLowerCase()}.`)

  const columns = [
    { key: "label", label: "Project", width: 220, format: (v, row) => <button type="button" className="linkbtn" onClick={() => onOpenProject(row.id)}>{v}</button>, value: (r) => r.label },
    { key: "client", label: "Client" },
    { key: "type", label: "Type" },
    { key: "status", label: "Status", width: 110, format: (v) => STATUS_LABELS[v] },
    { key: "start_date", label: "Start", width: 105 },
    { key: "finish_date", label: "Planned finish", width: 120 },
    { key: "budget_hours", label: "Budget h", numeric: true, format: (v) => fmtHours(v), total: true },
    { key: "actual_hours", label: "Actual h", numeric: true, format: (v) => fmtHours(v), total: true },
    { key: "has_baseline", label: "Baseline", width: 95, format: (v) => (v ? "Yes" : "none yet") },
    { key: "actual_start", label: "Actual start", width: 110, format: (v) => fmtWeek(v) },
    { key: "forecast_finish", label: "Forecast finish", width: 125, format: (v) => fmtWeek(v) },
    { key: "at_completion", label: "FAC h", numeric: true, format: (v) => fmtHours(v), total: true },
    { key: "variance", label: "Variance h", numeric: true, format: (v) => (v === undefined ? "-" : <span className={v < 0 ? "bad-text" : undefined}>{fmtHours(v)}</span>), total: true },
    { key: "avg_fte", label: "Avg FTE", numeric: true, optional: true, format: (v) => fmtHours(v, 2) },
    { key: "peak_fte", label: "Peak FTE", numeric: true, optional: true, format: (v) => fmtHours(v, 2) },
    { key: "use_as_history", label: "History", optional: true, width: 85, format: (v) => (v ? "Yes" : "") },
    {
      key: "actions", label: "", filter: false, width: 170,
      format: (_, row) => row.status === "prospective"
        ? <button type="button" className="btn sm" onClick={() => setStatus(row, "existing")}>Won → Existing</button>
        : row.status === "existing" ? <button type="button" className="btn sm" onClick={() => setStatus(row, "prospective")}>Move to prospective</button> : null,
    },
  ]

  return (
    <div className="stack">
      <Notice error={action.error} message={action.message} />
      {adding ? (
        <section className="card">
          <h2>Add a project</h2>
          <ProjectForm
            initial={adding}
            isNew
            onCancel={() => setAdding(null)}
            onSaved={async () => {
              setAdding(null)
              await reload("projects", "types")
            }}
          />
        </section>
      ) : (
        <section className="card">
          <div className="toolbar">
            <h2>Project library</h2>
            <button type="button" className="btn primary" onClick={() => setAdding(emptyProject())}>Add project by hand</button>
          </div>
          {unrecorded.length > 0 && (
            <div className="callout">
              <b>ClickUp campaigns with hours but no project record</b>
              <ul className="plain">
                {unrecorded.map((u) => (
                  <li key={u.list_id}>
                    {u.list_name} <span className="sub">({u.folder_name}, {fmtHours(u.hours)} h, {u.first_date} to {u.last_date})</span>{" "}
                    <button type="button" className="btn sm" onClick={() => setAdding(emptyProject({
                      id: u.list_id, clickup_list_id: u.list_id, client_id: u.client_id || "", name: u.list_name,
                      start_date: u.first_date, finish_date: u.last_date,
                    }))}>Set up</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <DataTable columns={columns} rows={projects.map((p) => ({ ...p, _key: p.id }))} exportName="projects" height={460} />
        </section>
      )}
    </div>
  )
}

export default Projects
