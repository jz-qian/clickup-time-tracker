import { useEffect, useMemo, useRef, useState } from "react"
import { downloadCsv } from "./csv.js"

const OVERSCAN = 12

function displayValue(column, row) {
  const raw = column.value ? column.value(row) : row[column.key]
  return column.format ? column.format(raw, row) : raw ?? ""
}

function sortValue(column, row) {
  return column.value ? column.value(row) : row[column.key]
}

function compare(a, b) {
  if (a === b) return 0
  if (a === null || a === undefined || a === "") return 1
  if (b === null || b === undefined || b === "") return -1
  if (typeof a === "number" && typeof b === "number") return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true })
}

// Excel-style filter: tick values or search the list
function FilterMenu({ values, selected, onApply, onClose }) {
  const [search, setSearch] = useState("")
  const [ticked, setTicked] = useState(() => new Set(selected ?? values))
  const shown = values.filter((v) => String(v).toLowerCase().includes(search.toLowerCase()))

  return (
    <div className="dt-filter" role="dialog" aria-label="Filter" onClick={(event) => event.stopPropagation()}>
      <input autoFocus placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="dt-filter-actions">
        <button type="button" className="linkbtn" onClick={() => setTicked(new Set([...ticked, ...shown]))}>Select shown</button>
        <button type="button" className="linkbtn" onClick={() => setTicked(new Set([...ticked].filter((v) => !shown.includes(v))))}>Clear shown</button>
      </div>
      <div className="dt-filter-list">
        {shown.slice(0, 500).map((value) => (
          <label key={String(value)}>
            <input
              type="checkbox"
              checked={ticked.has(value)}
              onChange={() => {
                const next = new Set(ticked)
                if (next.has(value)) next.delete(value)
                else next.add(value)
                setTicked(next)
              }}
            />
            {value === "" ? "(blank)" : String(value)}
          </label>
        ))}
        {shown.length > 500 && <p className="sub">Showing the first 500; search to narrow.</p>}
      </div>
      <div className="dt-filter-actions">
        <button type="button" className="btn sm primary" onClick={() => onApply(ticked.size === values.length ? null : ticked)}>OK</button>
        <button type="button" className="btn sm" onClick={() => onApply(null)}>Reset</button>
        <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
      </div>
    </div>
  )
}

/**
 * Sortable, filterable, resizable table with totals and CSV export.
 * Only the rows in view are rendered, so tens of thousands stay fast.
 *
 * columns: [{ key, label, numeric, format(value, row), value(row), width,
 *             optional (hidden until "Show all columns"), total }]
 */
function DataTable({
  columns,
  rows,
  exportName = "table",
  height = 520,
  rowHeight = 34,
  rowClassName,
  onRowClick,
  toolbar,
  emptyText = "Nothing to show.",
}) {
  const [sort, setSort] = useState(null)
  const [filters, setFilters] = useState({})
  const [openFilter, setOpenFilter] = useState(null)
  const [widths, setWidths] = useState({})
  const [showAll, setShowAll] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const scroller = useRef(null)

  const visibleColumns = columns.filter((c) => showAll || !c.optional)
  const hasOptional = columns.some((c) => c.optional)

  useEffect(() => {
    const close = () => setOpenFilter(null)
    window.addEventListener("click", close)
    return () => window.removeEventListener("click", close)
  }, [])

  const filtered = useMemo(() => {
    const active = Object.entries(filters).filter(([, values]) => values)
    let result = rows
    if (active.length) {
      const byKey = Object.fromEntries(columns.map((c) => [c.key, c]))
      result = rows.filter((row) =>
        active.every(([key, values]) => values.has(String(displayValue(byKey[key], row))))
      )
    }
    if (sort) {
      const column = columns.find((c) => c.key === sort.key)
      result = [...result].sort((a, b) => compare(sortValue(column, a), sortValue(column, b)) * (sort.dir === "asc" ? 1 : -1))
    }
    return result
  }, [rows, filters, sort, columns])

  const totals = useMemo(() => {
    const result = {}
    for (const column of columns) {
      if (column.total) {
        result[column.key] = filtered.reduce((sum, row) => sum + (Number(sortValue(column, row)) || 0), 0)
      }
    }
    return result
  }, [filtered, columns])

  // Click once: ascending, twice: descending, three times: original order
  const toggleSort = (key) => {
    setSort((current) => {
      if (!current || current.key !== key) return { key, dir: "asc" }
      if (current.dir === "asc") return { key, dir: "desc" }
      return null
    })
  }

  const startResize = (event, key) => {
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = event.target.parentElement.getBoundingClientRect().width
    const move = (e) => setWidths((w) => ({ ...w, [key]: Math.max(50, startWidth + e.clientX - startX) }))
    const up = () => {
      window.removeEventListener("mousemove", move)
      window.removeEventListener("mouseup", up)
    }
    window.addEventListener("mousemove", move)
    window.addEventListener("mouseup", up)
  }

  const exportRows = () => {
    downloadCsv(
      exportName,
      visibleColumns.map((c) => c.label),
      filtered.map((row) => visibleColumns.map((c) => {
        const value = sortValue(c, row)
        return c.numeric && typeof value === "number" ? value : displayValue(c, row)
      }))
    )
  }

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN)
  const count = Math.ceil(height / rowHeight) + OVERSCAN * 2
  const slice = filtered.slice(first, first + count)
  const anyFilter = Object.values(filters).some(Boolean)

  return (
    <div className="dt">
      <div className="toolbar">
        <div className="left">
          {toolbar}
          <span className="sub">
            {filtered.length.toLocaleString()} of {rows.length.toLocaleString()} rows
          </span>
          {anyFilter && <button type="button" className="linkbtn" onClick={() => setFilters({})}>Clear filters</button>}
        </div>
        <div className="left">
          {hasOptional && (
            <button type="button" className="btn sm" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Fewer columns" : "Show all columns"}
            </button>
          )}
          <button type="button" className="btn sm" onClick={exportRows}>Export CSV</button>
        </div>
      </div>
      <div
        className="tablewrap dt-scroll"
        ref={scroller}
        style={{ maxHeight: height }}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <table className="dt-table">
          <colgroup>
            {visibleColumns.map((c) => <col key={c.key} style={{ width: widths[c.key] || c.width || (c.numeric ? 110 : 160) }} />)}
          </colgroup>
          <thead>
            <tr>
              {visibleColumns.map((c) => {
                const sorted = sort?.key === c.key ? sort.dir : null
                return (
                  <th
                    key={c.key}
                    className={c.numeric ? "n" : undefined}
                    aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"}
                  >
                    <button type="button" className="dt-sort" onClick={() => toggleSort(c.key)} title="Sort">
                      {c.label}
                      <span aria-hidden="true">{sorted === "asc" ? " ▲" : sorted === "desc" ? " ▼" : ""}</span>
                    </button>
                    {c.filter !== false && (
                      <button
                        type="button"
                        className={filters[c.key] ? "dt-funnel on" : "dt-funnel"}
                        title="Filter"
                        aria-label={`Filter ${c.label}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          setOpenFilter(openFilter === c.key ? null : c.key)
                        }}
                      >
                        ▾
                      </button>
                    )}
                    {openFilter === c.key && (
                      <FilterMenu
                        values={[...new Set(rows.map((row) => String(displayValue(c, row))))].sort((a, b) => compare(a, b))}
                        selected={filters[c.key]}
                        onClose={() => setOpenFilter(null)}
                        onApply={(values) => {
                          setFilters((f) => ({ ...f, [c.key]: values }))
                          setOpenFilter(null)
                        }}
                      />
                    )}
                    <span className="dt-resize" onMouseDown={(event) => startResize(event, c.key)} aria-hidden="true" />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {first > 0 && <tr style={{ height: first * rowHeight }} aria-hidden="true"><td colSpan={visibleColumns.length} /></tr>}
            {slice.map((row, index) => (
              <tr
                key={row._key ?? first + index}
                style={{ height: rowHeight }}
                className={rowClassName ? rowClassName(row) : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {visibleColumns.map((c) => (
                  <td key={c.key} className={c.numeric ? "n" : undefined}>{displayValue(c, row)}</td>
                ))}
              </tr>
            ))}
            {first + count < filtered.length && (
              <tr style={{ height: (filtered.length - first - count) * rowHeight }} aria-hidden="true">
                <td colSpan={visibleColumns.length} />
              </tr>
            )}
            {filtered.length === 0 && (
              <tr><td colSpan={visibleColumns.length} className="sub">{emptyText}</td></tr>
            )}
          </tbody>
          {Object.keys(totals).length > 0 && (
            <tfoot>
              <tr>
                {visibleColumns.map((c, i) => (
                  <td key={c.key} className={c.numeric ? "n" : undefined}>
                    {c.total ? (c.format ? c.format(totals[c.key]) : totals[c.key].toFixed(2)) : i === 0 ? "Total" : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  )
}

export default DataTable
