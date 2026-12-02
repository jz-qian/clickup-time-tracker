// CSV export (opens in Excel) and import, shared by every planner table.

function cell(value) {
  if (value === null || value === undefined) return ""
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")
}

// Download rows as a .csv file; Excel opens it directly
export function downloadCsv(filename, headers, rows) {
  // The byte-order mark makes Excel read the file as UTF-8
  const blob = new Blob(["\ufeff" + toCsv(headers, rows)], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Parse CSV text into rows of strings (handles quotes, commas and newlines)
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ""
  let quoted = false
  const input = text.replace(/^\ufeff/, "")

  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ",") {
      row.push(field)
      field = ""
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else {
      field += char
    }
  }
  if (field !== "" || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((value) => value.trim() !== ""))
}

// Rows as objects keyed by normalized header names ("Change #" -> "change")
export function parseCsvObjects(text) {
  const [headers = [], ...rows] = parseCsv(text)
  const keys = headers.map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""))
  return { headers, keys, rows: rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()]))) }
}

export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error("Could not read the file."))
    reader.readAsText(file)
  })
}
