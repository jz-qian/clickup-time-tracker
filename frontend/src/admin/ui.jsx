// Small building blocks shared by the admin tabs

export function Stat({ label, value, note, tone }) {
  return (
    <div className={tone ? `stat ${tone}` : "stat"}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {note && <span className="stat-note">{note}</span>}
    </div>
  )
}

export function Segmented({ options, value, onChange, label }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Notice({ error }) {
  return error ? <p className="notice bad" role="alert">{error}</p> : null
}

export function Loading({ what }) {
  return <p className="empty-state">Loading {what}…</p>
}

// A horizontal bar: billable and non-billable parts of the largest total
export function HoursBar({ billable, total, max }) {
  if (!max) return null
  return (
    <span className="hours-bar" aria-hidden="true">
      <span className="hours-bar-billable" style={{ width: `${(billable / max) * 100}%` }} />
      <span className="hours-bar-non" style={{ width: `${((total - billable) / max) * 100}%` }} />
    </span>
  )
}

export function Legend({ items }) {
  return (
    <span className="legend">
      {items.map((item) => (
        <span key={item.label}>
          <i className={item.className} style={item.color ? { background: item.color } : undefined} />
          {item.label}
        </span>
      ))}
    </span>
  )
}

// A clickable table header that sorts by its column
export function SortHeader({ id, sort, onSort, children, numeric }) {
  const active = sort.key === id
  return (
    <th className={numeric ? "num" : undefined} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className="sort-button" onClick={() => onSort(id)}>
        {children}
        <span className="sort-mark" aria-hidden="true">{active ? (sort.dir === "asc" ? "▲" : "▼") : ""}</span>
      </button>
    </th>
  )
}

