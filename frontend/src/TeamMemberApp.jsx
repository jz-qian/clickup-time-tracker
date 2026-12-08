import { useCallback, useEffect, useRef, useState } from "react"
import { apiFetch } from "./api.js"
import AppBar from "./AppBar.jsx"
import Calendar from "./Calendar.jsx"
import { useLiveRefresh } from "./liveRefresh.js"

// The ClickUp tasks assigned to this member, oldest first. Ticking one
// marks it complete in ClickUp; it stays here, crossed out, with an undo
// until the page reloads.
function AssignedTasks({ tasks, error, completed, onComplete, onUndo }) {
  // What's in flight per task ("complete" or "undo"), and the last error
  const [pending, setPending] = useState({})
  const [taskErrors, setTaskErrors] = useState({})

  const run = async (taskId, kind, action) => {
    setPending((current) => ({ ...current, [taskId]: kind }))
    setTaskErrors((current) => ({ ...current, [taskId]: null }))
    try {
      await action()
    } catch (requestError) {
      setTaskErrors((current) => ({ ...current, [taskId]: requestError.message }))
    } finally {
      setPending((current) => ({ ...current, [taskId]: null }))
    }
  }

  const [search, setSearch] = useState("")
  const openCount = tasks ? tasks.filter((task) => !completed[task.id]).length : 0
  // Every word has to appear in the task's name, space, list or status
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = (tasks || []).filter((task) => {
    const text = `${task.name} ${task.space || ""} ${task.list || ""} ${task.status || ""}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })

  return (
    <section className="member-card member-tasks panel" aria-labelledby="tasks-title">
      <div className="member-tasks-header">
        <div>
          <p className="section-kicker">CLICKUP</p>
          <h2 id="tasks-title">Assigned tasks</h2>
        </div>
        {tasks && <span className="entry-count">{openCount}</span>}
      </div>

      {error && <p className="member-card-note">{error}</p>}
      {!error && !tasks && <p className="member-card-note">Loading tasks…</p>}
      {tasks?.length === 0 && (
        <p className="member-card-note">No open tasks are assigned to you.</p>
      )}

      {tasks?.length > 0 && (
        <input
          type="search"
          className="member-task-search"
          placeholder="Search tasks"
          aria-label="Search your tasks"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {tasks?.length > 0 && words.length > 0 && !shown.length && (
        <p className="member-card-note">No tasks match “{search.trim()}”.</p>
      )}

      {shown.length > 0 && (
        <ol className="member-task-list">
          {shown.map((task) => {
            const isDone = Boolean(completed[task.id])
            // Tick or untick straight away while ClickUp is updated
            const showDone = pending[task.id] ? pending[task.id] === "complete" : isDone
            const checkboxId = `task-done-${task.id}`

            return (
              <li key={task.id} className={showDone ? "done" : undefined}>
                <input
                  id={checkboxId}
                  type="checkbox"
                  className="member-task-check"
                  checked={showDone}
                  disabled={Boolean(pending[task.id])}
                  aria-label={`Mark ${task.name} complete`}
                  onChange={() =>
                    isDone
                      ? run(task.id, "undo", () => onUndo(task))
                      : run(task.id, "complete", () => onComplete(task))
                  }
                />
                <div className="member-task-body">
                  <label htmlFor={checkboxId} className="member-task-name">
                    {task.name}
                  </label>
                  <span className="member-task-meta">
                    {task.space && <span>{task.space}</span>}
                    {task.list && <span>{task.list}</span>}
                    <span>{isDone ? completed[task.id].status : task.status}</span>
                    {task.url && (
                      <a href={task.url} target="_blank" rel="noreferrer">
                        Open in ClickUp
                      </a>
                    )}
                  </span>
                  {isDone && (
                    <button
                      type="button"
                      className="link-button member-task-undo"
                      disabled={Boolean(pending[task.id])}
                      onClick={() => run(task.id, "undo", () => onUndo(task))}
                    >
                      Undo
                    </button>
                  )}
                  {taskErrors[task.id] && (
                    <span className="member-task-error" role="alert">
                      {taskErrors[task.id]}
                    </span>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

// Non-admin app for individual team members
function TeamMemberApp({ session, onSignOut }) {
  const { token, user } = session
  const [tasks, setTasks] = useState(null)
  const [tasksError, setTasksError] = useState(null)
  // Tasks completed from this page: id → { status, previous_status }
  const [completed, setCompleted] = useState({})

  const taskRequest = async (path, body) => {
    try {
      return await apiFetch(path, { token, method: "POST", body })
    } catch (error) {
      if (error.status === 401) onSignOut()
      throw error
    }
  }

  const completeTask = async (task) => {
    const result = await taskRequest(`/me/tasks/${task.id}/complete`)
    setCompleted((current) => ({ ...current, [task.id]: result }))
  }

  const undoComplete = async (task) => {
    const previous = completed[task.id]?.previous_status || task.status
    await taskRequest(`/me/tasks/${task.id}/reopen`, { status: previous })
    setCompleted((current) => {
      const next = { ...current }
      delete next[task.id]
      return next
    })
  }

  // Completed tasks drop out of the time-entry task picker
  const openTasks = (tasks || []).filter((task) => !completed[task.id])

  const completedRef = useRef(completed)
  useEffect(() => {
    completedRef.current = completed
  })

  // Load tasks now and keep them live: deadlines, new assignments and
  // tasks closed in ClickUp show up without reloading the page
  const loadTasks = useCallback(() => {
    apiFetch("/me/tasks", { token })
      .then((data) => {
        setTasks((current) => {
          // Tasks ticked off here stay listed (crossed out, with undo)
          // even though ClickUp no longer returns them as open
          const ticked = (current || []).filter(
            (task) =>
              completedRef.current[task.id] &&
              !data.tasks.some((fresh) => fresh.id === task.id)
          )
          return [...data.tasks, ...ticked].sort(
            (a, b) => Number(a.date_created || 0) - Number(b.date_created || 0)
          )
        })
        setTasksError(null)
      })
      .catch((error) => {
        if (error.status === 401) onSignOut()
        setTasksError(error.message)
      })
  }, [token, onSignOut])

  useEffect(loadTasks, [loadTasks])
  useLiveRefresh(loadTasks)

  return (
    <>
      <AppBar tabs={[{ id: "day", label: "My day" }]} active="day" label="Team member">
        <span>{user.name}</span>
        <button className="sign-out-button" onClick={onSignOut}>
          Sign out
        </button>
      </AppBar>
      <main className="app-main member-dashboard">
      <div className="member-layout">
        <Calendar token={token} tasks={openTasks} onUnauthorized={onSignOut} />

        <aside className="member-sidebar">
          <AssignedTasks
            tasks={tasks}
            error={tasksError}
            completed={completed}
            onComplete={completeTask}
            onUndo={undoComplete}
          />
        </aside>
      </div>
      </main>
    </>
  )
}

export default TeamMemberApp
