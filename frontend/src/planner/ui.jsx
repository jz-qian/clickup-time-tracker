import { readFileText } from "./csv.js"

// Small building blocks shared by the planner pages

export function SubTabs({ tabs, value, onChange, label }) {
  return (
    <nav className="subtabs" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" aria-pressed={value === tab.id} onClick={() => onChange(tab.id)}>
          {tab.no && <span className="no">{tab.no}</span>}
          {tab.label}
        </button>
      ))}
    </nav>
  )
}

export function Notice({ error, message }) {
  if (error) return <p className="notice bad" role="alert">{error}</p>
  if (message) return <p className="notice good" role="status">{message}</p>
  return null
}

export function Tile({ label, value, tone }) {
  return (
    <div className={tone ? `tile ${tone}` : "tile"}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

export function FileButton({ label, onText, accept = ".csv,text/csv" }) {
  return (
    <label className="btn sm">
      {label}
      <input
        type="file"
        accept={accept}
        hidden
        onChange={async (event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) onText(await readFileText(file))
        }}
      />
    </label>
  )
}

export function RoleSelect({ roles, value, onChange, allowBlank = true, blankLabel = "-", id }) {
  return (
    <select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      {allowBlank && <option value="">{blankLabel}</option>}
      {roles.map((role) => (
        <option key={role.id} value={role.id}>{role.code ? `${role.code} · ${role.name}` : role.name}</option>
      ))}
    </select>
  )
}

export function ProjectSelect({ projects, value, onChange, filter, blankLabel = "Pick a project", id }) {
  const shown = filter ? projects.filter(filter) : projects
  return (
    <select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{blankLabel}</option>
      {shown.map((p) => <option key={p.id} value={p.id}>{p.label || `${p.id} · ${p.name}`}</option>)}
    </select>
  )
}
