import { Fragment, useMemo, useState } from "react"
import { downloadCsv, fmtDate, fmtHours } from "./format.js"
import { SortHeader } from "./ui.jsx"

// What an open task should have filled in. Each missing one is a flag.
const FLAGS = [
  { id: "assignee", label: "No assignee", missing: (t) => !t.assignees?.length },
  { id: "due", label: "No due date", missing: (t) => !t.due_date },
  { id: "estimate", label: "No estimate", missing: (t) => !t.estimate_hours },
]
const NOT_SYNCED = "Not in ClickUp's task list"

const SHOW = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
]

const today = () => new Date().toISOString().slice(0, 10)

function flagsOf(task) {
  if (task.closed || task.synthetic) return task.synthetic ? [task.synthetic] : []
  return FLAGS.filter((flag) => flag.missing(task)).map((flag) => flag.label)
}

/**
 * Every synced ClickUp task: with or without hours, with or without an
 * assignee. Subtasks sit under their parent task. Open tasks missing an
 * assignee, due date or estimate are flagged.
 */
function TaskTable({ tasks, hourRows, people, matchesPlace, needle, personId }) {
  const [show, setShow] = useState("open")
  const [flagFilter, setFlagFilter] = useState("any-or-none")
  const [withHours, setWithHours] = useState(false)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [sort, setSort] = useState({ key: "due", dir: "asc" })

  // Hours per task in the date range (and for the chosen person, if any)
  const hours = useMemo(() => {
    const byTask = new Map()
    hourRows.forEach((row) => {
      const current = byTask.get(row.task_id) || { hours: 0, billable: 0, people: new Set(), row }
      current.hours += row.hours
      current.billable += row.billable_hours
      current.people.add(row.person_id)
      byTask.set(row.task_id, current)
    })
    return byTask
  }, [hourRows])

  // Synced tasks, plus time logged on tasks the sync didn't list (deleted,
  // in an archived space) or on no task at all, so no hours go missing
  const all = useMemo(() => {
    const known = new Map(tasks.map((task) => [task.id, {
      ...task,
      name: task.name || "Untitled task",
      assignees: task.assignees || [],
    }]))
    hours.forEach((entry, taskId) => {
      if (known.has(taskId)) return
      const { row } = entry
      known.set(taskId, {
        id: taskId,
        name: taskId === "none" ? "Time not logged on a task" : row.task || "Untitled task",
        parent_id: null,
        status: null,
        closed: false,
        assignees: [],
        client_id: row.client_id,
        client: row.client,
        project_id: row.project_id,
        project: row.project,
        synthetic: taskId === "none" ? "No task" : NOT_SYNCED,
      })
    })
    return known
  }, [tasks, hours])

  const children = useMemo(() => {
    const map = new Map()
    all.forEach((task) => {
      const parent = task.parent_id && all.has(task.parent_id) ? task.parent_id : null
      if (!map.has(parent)) map.set(parent, [])
      map.get(parent).push(task)
    })
    return map
  }, [all])

  const matchesSelf = (task) => {
    const logged = hours.get(task.id)
    if (!matchesPlace(task)) return false
    if (show === "open" && task.closed) return false
    if (show === "closed" && !task.closed) return false
    if (withHours && !logged) return false
    if (personId !== "all" && !task.assignees.includes(personId) && !logged) return false
    const flags = flagsOf(task)
    if (flagFilter === "flagged" && !flags.length) return false
    if (flagFilter !== "flagged" && flagFilter !== "any-or-none" && !flags.includes(flagFilter)) return false
    if (needle) {
      const names = task.assignees.map((id) => people[id]?.name)
      if (![task.name, task.project, task.client, task.status, ...names].some((t) => t?.toLowerCase().includes(needle))) return false
    }
    return true
  }

  // A task shows if it matches, or one of its subtasks does (to give context)
  const visible = new Map()
  const isVisible = (task) => {
    if (visible.has(task.id)) return visible.get(task.id)
    visible.set(task.id, false) // guards against loops
    const result = matchesSelf(task) || (children.get(task.id) || []).some(isVisible)
    visible.set(task.id, result)
    return result
  }

  // Sorted by the chosen column; a parent's hours include its subtasks'
  const totalHours = (task) => (hours.get(task.id)?.hours || 0) + (children.get(task.id) || []).reduce((s, c) => s + totalHours(c), 0)
  const sortValue = (task) => ({
    name: task.name.toLowerCase(),
    due: task.due_date || "9999",
    estimate: task.estimate_hours ?? -1,
    hours: totalHours(task),
    flags: flagsOf(task).length,
  }[sort.key])
  const sorted = (list) => {
    const dir = sort.dir === "asc" ? 1 : -1
    return [...list].sort((a, b) => (sortValue(a) > sortValue(b) ? dir : sortValue(a) < sortValue(b) ? -dir : a.name.localeCompare(b.name)))
  }
  const onSort = (key) => setSort((current) => ({ key, dir: current.key === key ? (current.dir === "asc" ? "desc" : "asc") : key === "hours" || key === "flags" ? "desc" : "asc" }))

  // Flattened rows, parents first, then their subtasks indented
  const lines = []
  const walk = (list, depth) => sorted(list.filter(isVisible)).forEach((task) => {
    const kids = (children.get(task.id) || []).filter(isVisible)
    lines.push({ task, depth, kids: kids.length, context: !matchesSelf(task) })
    if (kids.length && !collapsed.has(task.id)) walk(kids, depth + 1)
  })
  walk(children.get(null) || [], 0)

  // Flag counts over the tasks in view (ignoring the flag filter itself)
  const counts = { flagged: 0 }
  all.forEach((task) => {
    if (!matchesPlace(task) || task.closed) return
    if (personId !== "all" && !task.assignees.includes(personId) && !hours.get(task.id)) return
    const flags = flagsOf(task)
    if (flags.length) counts.flagged += 1
    flags.forEach((flag) => { counts[flag] = (counts[flag] || 0) + 1 })
  })

  const toggle = (id) => setCollapsed((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const parents = lines.filter((line) => line.kids).map((line) => line.task.id)

  const names = (task) => task.assignees.map((id) => people[id]?.name || `Former member ${id}`).join(", ")
  const exportCsv = () => {
    const header = ["Task", "Parent task", "Client", "Project", "Assignees", "Status", "Due", "Estimate h", "Hours", "Billable h", "Missing"]
    downloadCsv(`tasks-${show}.csv`, [header, ...lines.map(({ task }) => {
      const logged = hours.get(task.id)
      return [
        task.name, task.parent_id ? all.get(task.parent_id)?.name || "" : "", task.client, task.project, names(task),
        task.status || "", task.due_date || "", task.estimate_hours ?? "", (logged?.hours || 0).toFixed(2),
        (logged?.billable || 0).toFixed(2), flagsOf(task).join("; "),
      ]
    })])
  }

  const now = today()
  return (
    <>
      <div className="task-flags" role="group" aria-label="Missing details">
        <span className="toolbar-label">Missing details</span>
        <button type="button" className={flagFilter === "any-or-none" ? "flag-chip active" : "flag-chip"} aria-pressed={flagFilter === "any-or-none"} onClick={() => setFlagFilter("any-or-none")}>
          All tasks
        </button>
        <button type="button" className={flagFilter === "flagged" ? "flag-chip warn active" : "flag-chip warn"} aria-pressed={flagFilter === "flagged"} onClick={() => setFlagFilter("flagged")}>
          ⚑ Any missing <b>{counts.flagged}</b>
        </button>
        {FLAGS.map((flag) => (
          <button key={flag.id} type="button" className={flagFilter === flag.label ? "flag-chip warn active" : "flag-chip warn"} aria-pressed={flagFilter === flag.label} onClick={() => setFlagFilter(flag.label)}>
            {flag.label} <b>{counts[flag.label] || 0}</b>
          </button>
        ))}
        <span className="task-flags-note muted small">Flags count open tasks only.</span>
      </div>

      <div className="toolbar task-toolbar">
        <span className="segmented" role="group" aria-label="Which tasks">
          {SHOW.map((option) => (
            <button key={option.id} type="button" aria-pressed={show === option.id} onClick={() => setShow(option.id)}>{option.label}</button>
          ))}
        </span>
        <label className="checkbox small">
          <input type="checkbox" checked={withHours} onChange={(e) => setWithHours(e.target.checked)} />
          Only tasks with hours in these dates
        </label>
        {parents.length > 0 && (
          <span className="small">
            <button type="button" className="link-button" onClick={() => setCollapsed(new Set())}>Show all subtasks</button>
            {" · "}
            <button type="button" className="link-button" onClick={() => setCollapsed(new Set(parents))}>Hide subtasks</button>
          </span>
        )}
        <button type="button" className="secondary-button" onClick={exportCsv} disabled={!lines.length}>Export CSV</button>
      </div>

      <div className="table-scroll">
        <table className="data-table task-table">
          <thead>
            <tr>
              <SortHeader id="name" sort={sort} onSort={onSort}>Task</SortHeader>
              <th>Assignees</th>
              <th>Status</th>
              <SortHeader id="due" sort={sort} onSort={onSort}>Due</SortHeader>
              <SortHeader id="estimate" sort={sort} onSort={onSort} numeric>Estimate</SortHeader>
              <SortHeader id="hours" sort={sort} onSort={onSort} numeric>Hours</SortHeader>
              <SortHeader id="flags" sort={sort} onSort={onSort}>Missing</SortHeader>
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && <tr><td colSpan={7} className="empty-state">No tasks match these filters.</td></tr>}
            {lines.map(({ task, depth, kids, context }) => {
              const logged = hours.get(task.id)
              const flags = flagsOf(task)
              const ownHours = logged?.hours || 0
              const withKids = totalHours(task)
              const overdue = !task.closed && task.due_date && task.due_date < now
              return (
                <Fragment key={task.id}>
                  <tr className={[context && "row-muted", flags.length && "row-flagged"].filter(Boolean).join(" ") || undefined}>
                    <td>
                      <span className="task-name" style={{ paddingLeft: depth * 20 }}>
                        {kids ? (
                          <button type="button" className="caret-button" aria-expanded={!collapsed.has(task.id)} aria-label={`${collapsed.has(task.id) ? "Show" : "Hide"} subtasks of ${task.name}`} onClick={() => toggle(task.id)}>
                            {collapsed.has(task.id) ? "▸" : "▾"}
                          </button>
                        ) : <span className="caret-space">{depth ? "↳" : ""}</span>}
                        <span>
                          {task.url ? <a href={task.url} target="_blank" rel="noreferrer">{task.name}</a> : <span className="cell-name">{task.name}</span>}
                          {kids > 0 && <span className="muted small"> · {kids} subtask{kids === 1 ? "" : "s"}</span>}
                          {depth === 0 && <span className="cell-detail">{task.client} › {task.project}</span>}
                        </span>
                      </span>
                    </td>
                    <td className={task.assignees.length ? undefined : "muted"}>{names(task) || "–"}</td>
                    <td>{task.status ? <span className={task.closed ? "tag" : "tag tag-open"}>{task.status}</span> : "–"}</td>
                    <td className={overdue ? "overdue" : undefined}>{fmtDate(task.due_date)}{overdue && <span className="cell-detail">Overdue</span>}</td>
                    <td className="num">{fmtHours(task.estimate_hours)}</td>
                    <td className="num">
                      {ownHours ? fmtHours(ownHours) : "–"}
                      {withKids > ownHours && <span className="cell-detail">{fmtHours(withKids)} with subtasks</span>}
                    </td>
                    <td>
                      {flags.map((flag) => <span key={flag} className="flag">⚑ {flag}</span>)}
                    </td>
                  </tr>
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

export default TaskTable
