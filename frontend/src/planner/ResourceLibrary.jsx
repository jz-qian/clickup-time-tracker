import { useEffect, useState } from "react"
import { fmtHours, plannerApi, roleLabel, useAction, usePlanner } from "./plannerData.js"
import { Notice, RoleSelect, SubTabs } from "./ui.jsx"

const PERSON_STATUSES = ["", "Active", "On leave", "Inactive"]

// A copy of an object without one key
function without(object, key) {
  const copy = { ...object }
  delete copy[key]
  return copy
}

// 1.1 Roles
function RolesPage() {
  const { roles, reload } = usePlanner()
  const action = useAction()
  const blank = { name: "", code: "", group1: "", group2: "", group3: "" }
  const [draft, setDraft] = useState(blank)
  const [edits, setEdits] = useState({})

  const save = (role) => action.run(async () => {
    await plannerApi(`/roles/${role.id}`, { method: "PUT", body: { ...role, ...edits[role.id] } })
    setEdits((all) => without(all, role.id))
    await reload("roles", "people")
  }, "Role saved; the new name shows everywhere.")

  const field = (role, key) => (
    <input
      aria-label={key}
      value={edits[role.id]?.[key] ?? role[key]}
      onChange={(e) => setEdits((all) => ({ ...all, [role.id]: { ...all[role.id], [key]: e.target.value } }))}
    />
  )

  return (
    <section className="card">
      <h2>Roles</h2>
      <p className="sub">Every kind of work people do. Group levels give report subtotals; anything not grouped reports as "Other".</p>
      <Notice error={action.error} message={action.message} />
      <div className="tablewrap">
        <table className="edit-table">
          <thead><tr><th>Role name</th><th>Code</th><th>Group level 1</th><th>Group level 2</th><th>Group level 3</th><th /></tr></thead>
          <tbody>
            {roles.map((role) => (
              <tr key={role.id}>
                <td>{field(role, "name")}</td>
                <td className="narrow">{field(role, "code")}</td>
                <td>{field(role, "group1")}</td>
                <td>{field(role, "group2")}</td>
                <td>{field(role, "group3")}</td>
                <td className="actions">
                  <button type="button" className="btn sm primary" disabled={!edits[role.id] || action.busy} onClick={() => save(role)}>Save</button>
                  <button
                    type="button"
                    className="btn sm danger"
                    onClick={() => window.confirm(`Delete ${role.name}? Its baseline and budget lines go too.`) &&
                      action.run(async () => { await plannerApi(`/roles/${role.id}`, { method: "DELETE" }); await reload() })}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            <tr className="add-row">
              {["name", "code", "group1", "group2", "group3"].map((key) => (
                <td key={key}>
                  <input
                    aria-label={`New role ${key}`}
                    placeholder={key === "name" ? "New role name" : ""}
                    value={draft[key]}
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  />
                </td>
              ))}
              <td className="actions">
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={!draft.name.trim() || action.busy}
                  onClick={() => action.run(async () => {
                    await plannerApi("/roles", { method: "POST", body: draft })
                    setDraft(blank)
                    await reload("roles")
                  })}
                >
                  Add
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

// The role dropdown on each person. Picking a role saves it straight away;
// "+ New role…" lets you type a role that doesn't exist yet.
const NEW_ROLE = "__new__"

function RolePicker({ person, roles, action, onSaved }) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState("")
  // With only a since-the-start role, picking another corrects it; once the
  // role has changed over time, a new pick applies from today
  const dated = person.role_history.some((row) => row.effective_from)
  const effectiveFrom = dated ? new Date().toLocaleDateString("en-CA") : null

  const setRole = (roleId) => action.run(async () => {
    await plannerApi(`/people/${person.id}/roles`, { method: "POST", body: { role_id: roleId, effective_from: effectiveFrom } })
    await onSaved()
  }, `${person.name}'s role saved.`)

  const addRole = () => {
    const typed = name.trim()
    if (!typed) return
    // Typing a role that already exists just picks it
    const match = roles.find((r) => r.name.toLowerCase() === typed.toLowerCase())
    action.run(async () => {
      const role = match || (await plannerApi("/roles", { method: "POST", body: { name: typed } }))
      await plannerApi(`/people/${person.id}/roles`, { method: "POST", body: { role_id: role.id, effective_from: effectiveFrom } })
      setAdding(false)
      setName("")
      await onSaved()
    }, match ? `${person.name}'s role saved.` : `Added the ${typed} role and gave it to ${person.name}.`)
  }

  if (adding) {
    return (
      <div className="role-new">
        <input
          autoFocus
          aria-label={`New role for ${person.name}`}
          placeholder="Type a role, e.g. Copywriter"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") addRole()
            if (e.key === "Escape") setAdding(false)
          }}
        />
        <button type="button" className="btn sm primary" disabled={!name.trim() || action.busy} onClick={addRole}>Add</button>
        <button type="button" className="linkbtn" onClick={() => setAdding(false)}>Cancel</button>
      </div>
    )
  }

  return (
    <select
      aria-label={`${person.name}'s role`}
      className={person.role_id ? undefined : "bad-select"}
      value={person.role_id ?? ""}
      disabled={action.busy}
      onChange={(e) => {
        if (e.target.value === NEW_ROLE) setAdding(true)
        else if (e.target.value) setRole(Number(e.target.value))
      }}
    >
      {!person.role_id && <option value="">No role yet</option>}
      {roles.map((r) => <option key={r.id} value={r.id}>{r.code ? `${r.code} · ${r.name}` : r.name}</option>)}
      <option value={NEW_ROLE}>+ New role…</option>
    </select>
  )
}

// 1.2 People, one record per ClickUp user
function PersonRow({ person, roles, suggestion, onSaved, action }) {
  const [form, setForm] = useState(() => ({ status: person.status, hours_per_week: person.hours_per_week }))
  const [newRole, setNewRole] = useState({ role_id: null, effective_from: "" })
  const [open, setOpen] = useState(false)
  const dirty = form.status !== person.status || Number(form.hours_per_week) !== Number(person.hours_per_week)

  const addRole = (roleId, effectiveFrom) => action.run(async () => {
    await plannerApi(`/people/${person.id}/roles`, { method: "POST", body: { role_id: roleId, effective_from: effectiveFrom || null } })
    setNewRole({ role_id: null, effective_from: "" })
    await onSaved()
  })

  return (
    <>
      <tr className={person.role_id ? undefined : "warn-row"}>
        <td>
          <strong>{person.name}</strong>
          {!person.in_clickup && <span className="tag">left ClickUp</span>}
          <div>
            <button type="button" className="linkbtn small" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? "Hide role history" : "Role history"}
            </button>
          </div>
        </td>
        <td>
          <RolePicker person={person} roles={roles} action={action} onSaved={onSaved} />
          {suggestion && !person.role_id && (
            <div className="sub">
              Suggested from legacy team "{suggestion.list_name}" ({fmtHours(suggestion.hours)} h)
              {suggestion.role_id ? (
                <button type="button" className="linkbtn" onClick={() => addRole(suggestion.role_id, null)}>
                  Confirm {roleLabel(roles, suggestion.role_id)}
                </button>
              ) : " — map that team to a role under Clients & legacy data."}
            </div>
          )}
        </td>
        <td>
          <select aria-label={`${person.name}'s status`} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            {PERSON_STATUSES.map((s) => <option key={s} value={s}>{s || "(Active)"}</option>)}
          </select>
        </td>
        <td className="narrow">
          <input type="number" min="1" aria-label={`${person.name}'s hours per week`} value={form.hours_per_week}
            onChange={(e) => setForm({ ...form, hours_per_week: e.target.value })} />
        </td>
        <td className="n">{fmtHours(person.hours)}</td>
        <td className="actions">
          <button type="button" className="btn sm primary" disabled={!dirty || action.busy}
            onClick={() => action.run(async () => {
              await plannerApi(`/people/${person.id}`, { method: "PUT", body: { ...form, hours_per_week: Number(form.hours_per_week) } })
              await onSaved()
            }, `${person.name} saved.`)}>
            Save
          </button>
        </td>
      </tr>
      {open && (
        <tr className="detail-row">
          <td colSpan={6}>
            <b>Role history</b> <span className="sub">Only needed when someone's role changed: each hour is booked to the role that applied on its date, so a promotion doesn't move old hours.</span>
            <ul className="plain">
              {person.role_history.map((row) => (
                <li key={row.id}>
                  {roleLabel(roles, row.role_id)} from {row.effective_from || "the start"}{" "}
                  <button type="button" className="linkbtn" onClick={() => action.run(async () => {
                    await plannerApi(`/people/${person.id}/roles/${row.id}`, { method: "DELETE" })
                    await onSaved()
                  })}>Remove</button>
                </li>
              ))}
              {!person.role_history.length && <li className="sub">No role yet; their hours show as Unassigned.</li>}
            </ul>
            <div className="field-row">
              <RoleSelect roles={roles} value={newRole.role_id} blankLabel="Pick a role" onChange={(id) => setNewRole({ ...newRole, role_id: id })} />
              <label>Effective from <input type="date" value={newRole.effective_from} onChange={(e) => setNewRole({ ...newRole, effective_from: e.target.value })} /></label>
              <button type="button" className="btn sm" disabled={!newRole.role_id} onClick={() => addRole(newRole.role_id, newRole.effective_from)}>
                {person.role_history.length ? "Change role" : "Set role"}
              </button>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function PeoplePage() {
  const { people, roles, reload } = usePlanner()
  const action = useAction()
  const [suggestions, setSuggestions] = useState([])
  const [search, setSearch] = useState("")

  useEffect(() => {
    plannerApi("/overview").then((o) => setSuggestions(o.role_suggestions)).catch(() => {})
  }, [people])

  const shown = people.filter((p) => p.name.toLowerCase().includes(search.toLowerCase()))

  return (
    <section className="card">
      <div className="toolbar">
        <h2>People</h2>
        <input type="search" placeholder="Search people" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="sub">
        Filled from the ClickUp member list on every sync (one record per ClickUp user). Pick a role from the list, or choose
        “+ New role…” to type your own. Status On leave or Inactive means not available from today on.
      </p>
      <Notice error={action.error} message={action.message} />
      <div className="tablewrap">
        <table className="edit-table">
          <thead>
            <tr><th>Person</th><th>Role</th><th>Status</th><th>Hours / week</th><th className="n">Hours logged</th><th /></tr>
          </thead>
          <tbody>
            {shown.map((person) => (
              <PersonRow
                key={`${person.id}-${JSON.stringify(person.role_history)}-${person.status}-${person.hours_per_week}`}
                person={person}
                roles={roles}
                suggestion={suggestions.find((s) => s.person_id === person.id)}
                onSaved={() => reload("people", "roles")}
                action={action}
              />
            ))}
            {!people.length && <tr><td colSpan={6} className="sub">No people yet. Run a ClickUp sync from the Needs attention panel.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

// 2.0 Types
function TypesPage() {
  const { types, reload } = usePlanner()
  const action = useAction()
  const [draft, setDraft] = useState({ name: "", description: "" })
  const [edits, setEdits] = useState({})
  const [mergeInto, setMergeInto] = useState({})

  return (
    <section className="card">
      <h2>Project types</h2>
      <p className="sub">
        What makes a campaign's work shape distinct. Past completed campaigns of a type, ticked "Use as history", set the
        baseline for new ones; a type needs at least 2 to be useful.
      </p>
      <Notice error={action.error} message={action.message} />
      <div className="tablewrap">
        <table className="edit-table">
          <thead><tr><th>Type</th><th>Description</th><th className="n">History projects</th><th className="n">Avg weeks</th><th className="n">Avg hours</th><th>Role mix</th><th /></tr></thead>
          <tbody>
            {types.map((type) => {
              const edit = edits[type.id] || {}
              return (
                <tr key={type.id}>
                  <td><input aria-label="Type name" value={edit.name ?? type.name} onChange={(e) => setEdits({ ...edits, [type.id]: { ...edit, name: e.target.value } })} /></td>
                  <td><input aria-label="Description" value={edit.description ?? type.description} onChange={(e) => setEdits({ ...edits, [type.id]: { ...edit, description: e.target.value } })} /></td>
                  <td className="n">
                    {type.history_count}
                    {type.warning && <div className={type.history_count ? "warn-text" : "sub"}>{type.warning}</div>}
                  </td>
                  <td className="n">{type.avg_weeks ?? "-"}</td>
                  <td className="n">{type.avg_hours === null ? "-" : fmtHours(type.avg_hours, 0)}</td>
                  <td className="sub">{type.role_shares.map((r) => `${r.role} ${(r.share * 100).toFixed(0)}%`).join(", ") || "-"}</td>
                  <td className="actions">
                    <button type="button" className="btn sm primary" disabled={!edits[type.id]} onClick={() => action.run(async () => {
                      await plannerApi(`/types/${type.id}`, { method: "PUT", body: { name: edit.name ?? type.name, description: edit.description ?? type.description } })
                      setEdits((all) => without(all, type.id))
                      await reload("types", "projects")
                    })}>Save</button>
                    <select aria-label="Merge into" value={mergeInto[type.id] ?? ""} onChange={(e) => setMergeInto({ ...mergeInto, [type.id]: e.target.value })}>
                      <option value="">Merge into…</option>
                      {types.filter((t) => t.id !== type.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                    <button type="button" className="btn sm" disabled={!mergeInto[type.id]} onClick={() => action.run(async () => {
                      await plannerApi(`/types/${type.id}/merge`, { method: "POST", body: { into_id: mergeInto[type.id] } })
                      await reload("types", "projects")
                    }, "Types merged.")}>Merge</button>
                  </td>
                </tr>
              )
            })}
            <tr className="add-row">
              <td><input placeholder="New type name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></td>
              <td colSpan={5}><input placeholder="One line on what makes the work shape distinct" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></td>
              <td className="actions">
                <button type="button" className="btn sm primary" disabled={!draft.name.trim()} onClick={() => action.run(async () => {
                  await plannerApi("/types", { method: "POST", body: draft })
                  setDraft({ name: "", description: "" })
                  await reload("types")
                })}>Add</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

// 1.6 Clients, cutover dates and legacy data
function ClientsPage() {
  const { clients, roles, types, reload } = usePlanner()
  const action = useAction()
  const [edits, setEdits] = useState({})
  const [teams, setTeams] = useState([])
  const [range, setRange] = useState({ client_id: "", start: "", end: "", type_id: "", name: "" })

  useEffect(() => {
    plannerApi("/legacy-teams").then(setTeams).catch(() => {})
  }, [])

  const legacyOnly = clients.filter((c) => !c.folder_id && c.legacy_space_id)

  return (
    <div className="stack">
      <section className="card">
        <h2>Clients</h2>
        <p className="sub">
          New layout: one ClickUp Folder per client, one List per campaign. Legacy: one Space per client, one List per team.
          Entries before a client's cutover date are read with the legacy layout.
        </p>
        <Notice error={action.error} message={action.message} />
        <div className="tablewrap">
          <table className="edit-table">
            <thead><tr><th>Client</th><th>ClickUp Folder</th><th>Legacy Space</th><th>Cutover date</th><th /></tr></thead>
            <tbody>
              {clients.map((client) => {
                const edit = edits[client.id] || {}
                return (
                  <tr key={client.id}>
                    <td><input aria-label="Client name" value={edit.name ?? client.name} onChange={(e) => setEdits({ ...edits, [client.id]: { ...edit, name: e.target.value } })} /></td>
                    <td>{client.folder_id || "-"}</td>
                    <td>
                      {client.legacy_space_id || (
                        legacyOnly.length > 0 && client.folder_id ? (
                          <select aria-label="Link a legacy Space" value="" onChange={(e) => e.target.value && action.run(async () => {
                            await plannerApi(`/clients/${client.id}/link-legacy`, { method: "POST", body: { legacy_client_id: e.target.value } })
                            await reload("clients", "projects")
                          }, "Legacy Space linked.")}>
                            <option value="">Link a legacy Space…</option>
                            {legacyOnly.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                        ) : "-"
                      )}
                    </td>
                    <td><input type="date" aria-label="Cutover date" value={edit.cutover_date ?? client.cutover_date ?? ""} onChange={(e) => setEdits({ ...edits, [client.id]: { ...edit, cutover_date: e.target.value } })} /></td>
                    <td className="actions">
                      <button type="button" className="btn sm primary" disabled={!edits[client.id]} onClick={() => action.run(async () => {
                        await plannerApi(`/clients/${client.id}`, { method: "PUT", body: { name: edit.name ?? client.name, cutover_date: (edit.cutover_date ?? client.cutover_date) || null } })
                        setEdits((all) => without(all, client.id))
                        await reload("clients")
                      })}>Save</button>
                    </td>
                  </tr>
                )
              })}
              {!clients.length && <tr><td colSpan={5} className="sub">Clients appear after the first ClickUp sync.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Create history project from dates</h2>
        <p className="sub">
          Legacy hours can't be split by campaign on their own. Pick a client and a date range covering one known campaign;
          its hours become a completed project marked "Use as history".
        </p>
        <div className="field-row">
          <select aria-label="Client" value={range.client_id} onChange={(e) => setRange({ ...range, client_id: e.target.value })}>
            <option value="">Client</option>
            {clients.filter((c) => c.legacy_space_id)
              .map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <label>From <input type="date" value={range.start} onChange={(e) => setRange({ ...range, start: e.target.value })} /></label>
          <label>To <input type="date" value={range.end} onChange={(e) => setRange({ ...range, end: e.target.value })} /></label>
          <select aria-label="Type" value={range.type_id} onChange={(e) => setRange({ ...range, type_id: e.target.value })}>
            <option value="">Type</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input placeholder="Campaign name" value={range.name} onChange={(e) => setRange({ ...range, name: e.target.value })} />
          <button type="button" className="btn primary" disabled={!range.client_id || !range.start || !range.end || !range.type_id}
            onClick={() => action.run(async () => {
              await plannerApi("/projects/history-from-dates", { method: "POST", body: { ...range, type_id: Number(range.type_id) } })
              setRange({ client_id: "", start: "", end: "", type_id: "", name: "" })
              await reload("projects", "types")
            }, "History project created.")}>
            Create
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Legacy team Lists → roles</h2>
        <p className="sub">Legacy Lists were teams. Map each to a role; people without a role get it suggested from the team they logged most legacy hours to.</p>
        <div className="tablewrap">
          <table className="edit-table">
            <thead><tr><th>Legacy team List</th><th className="n">Hours</th><th>Role</th></tr></thead>
            <tbody>
              {teams.map((team) => (
                <tr key={team.list_id}>
                  <td>{team.list_name}</td>
                  <td className="n">{fmtHours(team.hours)}</td>
                  <td>
                    <RoleSelect roles={roles} value={team.role_id} onChange={(roleId) => action.run(async () => {
                      await plannerApi(`/legacy-teams/${team.list_id}`, { method: "PUT", body: { list_name: team.list_name, role_id: roleId } })
                      setTeams(await plannerApi("/legacy-teams"))
                      await reload("people")
                    })} />
                  </td>
                </tr>
              ))}
              {!teams.length && <tr><td colSpan={3} className="sub">No legacy hours found.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

const TABS = [
  { id: "roles", no: "1a", label: "Roles" },
  { id: "people", no: "1b", label: "People" },
  { id: "types", no: "1c", label: "Project types" },
  { id: "clients", no: "1d", label: "Clients & legacy data" },
]

function ResourceLibrary() {
  const [tab, setTab] = useState("roles")
  return (
    <div className="stack">
      <SubTabs tabs={TABS} value={tab} onChange={setTab} label="Resource library" />
      {tab === "roles" && <RolesPage />}
      {tab === "people" && <PeoplePage />}
      {tab === "types" && <TypesPage />}
      {tab === "clients" && <ClientsPage />}
    </div>
  )
}

export default ResourceLibrary
