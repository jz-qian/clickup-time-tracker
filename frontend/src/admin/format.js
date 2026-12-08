// Number and date helpers for the admin pages

export const BILLABLE_TARGET = 0.8

export function fmtHours(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return "–"
  return `${Number(value).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: digits })} h`
}

export function fmtPct(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–"
  return `${(value * 100).toFixed(digits)}%`
}

export function ratio(part, whole) {
  return whole ? part / whole : null
}

export function isoDate(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-")
}

export function parseISO(value) {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number)
  return new Date(y, m - 1, d)
}

export function mondayOf(date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day
}

export function addDays(date, days) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

// "2026-03-02" -> "2 Mar 2026" (or "2 Mar" with short)
export function fmtDate(value, { short = false } = {}) {
  if (!value) return "–"
  return parseISO(value).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(short ? {} : { year: "numeric" }),
  })
}

export function fmtWeek(week) {
  return `Week of ${fmtDate(week, { short: true })}`
}

export function timeAgo(iso) {
  if (!iso) return null
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

// Date range presets for the Hours tab. Each returns [start, end] (inclusive)
// as ISO dates, or [null, null] for all time.
export const DATE_RANGES = [
  { id: "this-week", label: "This week" },
  { id: "last-week", label: "Last week" },
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "last-30", label: "Last 30 days" },
  { id: "last-90", label: "Last 90 days" },
  { id: "this-quarter", label: "This quarter" },
  { id: "last-quarter", label: "Last quarter" },
  { id: "this-year", label: "This year" },
  { id: "last-year", label: "Last year" },
  { id: "all", label: "All time" },
  { id: "custom", label: "Custom…" },
]

export function rangeDates(id, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const y = today.getFullYear()
  const m = today.getMonth()
  const q = Math.floor(m / 3) * 3
  const span = (start, end) => [isoDate(start), isoDate(end)]
  switch (id) {
    case "this-week": {
      const start = mondayOf(today)
      return span(start, addDays(start, 6))
    }
    case "last-week": {
      const start = addDays(mondayOf(today), -7)
      return span(start, addDays(start, 6))
    }
    case "this-month":
      return span(new Date(y, m, 1), new Date(y, m + 1, 0))
    case "last-month":
      return span(new Date(y, m - 1, 1), new Date(y, m, 0))
    case "last-30":
      return span(addDays(today, -29), today)
    case "last-90":
      return span(addDays(today, -89), today)
    case "this-quarter":
      return span(new Date(y, q, 1), new Date(y, q + 3, 0))
    case "last-quarter":
      return span(new Date(y, q - 3, 1), new Date(y, q, 0))
    case "this-year":
      return span(new Date(y, 0, 1), new Date(y, 11, 31))
    case "last-year":
      return span(new Date(y - 1, 0, 1), new Date(y - 1, 11, 31))
    default:
      return [null, null]
  }
}

// CSV download of rows (array of arrays)
export function downloadCsv(filename, rows) {
  const text = rows
    .map((row) => row.map((cell) => {
      const value = cell === null || cell === undefined ? "" : String(cell)
      return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
    }).join(","))
    .join("\n")
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }))
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
