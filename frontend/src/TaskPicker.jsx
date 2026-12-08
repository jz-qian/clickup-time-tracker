import { useId, useMemo, useRef, useState } from "react"

// How a task matches a search: every word must appear in its name, space
// or list, in any order ("acme email" finds "Write launch email · Acme")
function matches(task, words) {
  const text = `${task.name} ${task.space || ""} ${task.list || ""}`.toLowerCase()
  return words.every((word) => text.includes(word))
}

// A search box for picking one of the member's ClickUp tasks. Type to
// filter, use the arrow keys and Enter, or click a result. With nothing
// typed it lists every task.
function TaskPicker({ id, tasks, value, onChange, autoFocus, placeholder }) {
  const listId = useId()
  const inputRef = useRef(null)
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const selected = tasks.find((task) => task.id === value)
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const results = useMemo(
    () => (words.length ? tasks.filter((task) => matches(task, words)) : tasks),
    // words is derived from query
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, query]
  )

  const pick = (task) => {
    onChange(task.id)
    setQuery("")
    setOpen(false)
  }

  const onKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      const step = event.key === "ArrowDown" ? 1 : -1
      setActive((current) => (current + step + results.length) % Math.max(results.length, 1))
    } else if (event.key === "Enter") {
      // Pick the highlighted task rather than submitting the form
      if (open && results[active]) {
        event.preventDefault()
        pick(results[active])
      }
    } else if (event.key === "Escape" && open) {
      // Close the list, not the whole popover
      event.stopPropagation()
      setOpen(false)
      setQuery("")
    }
  }

  return (
    <div className="task-picker">
      <input
        ref={inputRef}
        id={id}
        type="search"
        role="combobox"
        autoComplete="off"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[active] ? `${listId}-${results[active].id}` : undefined}
        autoFocus={autoFocus}
        placeholder={selected ? selected.name : placeholder}
        // While the list is closed the box shows the chosen task
        value={open ? query : selected?.name ?? ""}
        onFocus={() => {
          setOpen(true)
          setActive(Math.max(results.findIndex((task) => task.id === value), 0))
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          setQuery("")
        }}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
          setOpen(true)
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul id={listId} className="task-picker-list" role="listbox" aria-label="Your tasks">
          {results.map((task, index) => (
            <li
              key={task.id}
              id={`${listId}-${task.id}`}
              role="option"
              aria-selected={task.id === value}
              className={index === active ? "active" : undefined}
              // Keep focus in the box so the click isn't lost to blur
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(task)}
            >
              <span className="task-picker-name">{task.name}</span>
              {(task.space || task.list) && (
                <span className="task-picker-meta">{[task.space, task.list].filter(Boolean).join(" · ")}</span>
              )}
            </li>
          ))}
          {!results.length && (
            <li className="task-picker-empty" role="presentation">
              {tasks.length ? `No tasks match “${query.trim()}”` : "No tasks assigned to you"}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

export default TaskPicker
