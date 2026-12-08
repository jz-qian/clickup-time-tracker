import { useState } from "react"
import { API_URL } from "./api.js"

async function postJson(path, body) {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({}))

  if (!response.ok) {
    throw new Error(data.detail || `Request failed (${response.status})`)
  }

  return data
}

function formatHours(hours) {
  return hours === null || hours === undefined ? "—" : `${hours}h`
}

function sumHours(values) {
  return Math.round(values.reduce((total, value) => total + value, 0) * 100) / 100
}

// AI tab: estimates a new task's hours from similar completed tasks, and adds
// the estimate to a running total for a project.
function AiEstimator() {
  // The key stays in this component's memory; it's sent with each request
  // and never saved.
  const [apiKey, setApiKey] = useState("")
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)

  // The company the key belongs to, and the agents that key can run
  const [providerName, setProviderName] = useState("")
  const [agents, setAgents] = useState([])
  const [agentId, setAgentId] = useState("")

  const [projects, setProjects] = useState([])
  const [historySize, setHistorySize] = useState(null)
  const [projectId, setProjectId] = useState("")

  const [taskName, setTaskName] = useState("")
  const [taskDescription, setTaskDescription] = useState("")
  const [estimating, setEstimating] = useState(false)
  const [estimate, setEstimate] = useState(null)

  // New tasks added to each project's total, keyed by project id
  const [addedTasks, setAddedTasks] = useState({})

  const [error, setError] = useState(null)

  const connect = async () => {
    setConnecting(true)
    setError(null)

    try {
      const connection = await postJson("/ai/connect", { api_key: apiKey })

      const response = await fetch(`${API_URL}/ai/projects`)
      if (!response.ok) {
        throw new Error("Could not load project history")
      }
      const data = await response.json()

      setProjects(data.projects)
      setHistorySize(data.completed_task_count)
      setProjectId((current) => current || data.projects[0]?.id || "")
      setProviderName(connection.provider_name)
      setAgents(connection.agents)
      setAgentId(connection.agents[0]?.id || "")
      setConnected(true)
    } catch (error) {
      setError(error.message)
    } finally {
      setConnecting(false)
    }
  }

  const runEstimate = async () => {
    setEstimating(true)
    setEstimate(null)
    setError(null)

    try {
      setEstimate(
        await postJson("/ai/run", {
          api_key: apiKey,
          agent_id: agentId,
          task_name: taskName,
          task_description: taskDescription,
        })
      )
    } catch (error) {
      setError(error.message)
    } finally {
      setEstimating(false)
    }
  }

  const addToProject = () => {
    setAddedTasks((current) => ({
      ...current,
      [projectId]: [
        ...(current[projectId] || []),
        {
          id: crypto.randomUUID(),
          name: estimate.task_name,
          hours: estimate.projection.average_hours,
        },
      ],
    }))
    setEstimate(null)
    setTaskName("")
    setTaskDescription("")
  }

  const removeFromProject = (taskId) => {
    setAddedTasks((current) => ({
      ...current,
      [projectId]: current[projectId].filter((task) => task.id !== taskId),
    }))
  }

  const project = projects.find((current) => current.id === projectId)
  const projectAdded = addedTasks[projectId] || []
  const addedHours = sumHours(projectAdded.map((task) => task.hours))

  return (
    <div className="ai-estimator">
      <section className="panel">
        <div className="panel-header">
          <h2><span className="step-no">1</span>Connect</h2>
          {connected && (
            <span className="muted small">
              Connected to {providerName} · {historySize} completed tasks with tracked time
            </span>
          )}
        </div>
        <div className="panel-body">
          <div className="form-row">
            <label className="field grow">
              <span>Anthropic or Gemini API key</span>
              <input
                id="ai-key"
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="Leave blank to use the server's key"
              />
            </label>
            <button className="primary-button" onClick={connect} disabled={connecting}>
              {connecting ? "Connecting…" : connected ? "Reconnect" : "Connect"}
            </button>
          </div>
          <p className="muted small">
            Supported: Anthropic (sk-ant-…) and Gemini (AIza…). The key is only
            kept while this page is open.
          </p>
          {error && <p className="notice bad" role="alert">{error}</p>}
        </div>
      </section>

      {connected && (
        <>
          <section className="panel">
            <div className="panel-header">
              <h2><span className="step-no">2</span>Describe the new task</h2>
            </div>
            <div className="panel-body">
              <div className="form-row">
                <label className="field">
                  <span>Agent</span>
                  <select
                    value={agentId}
                    onChange={(event) => {
                      setAgentId(event.target.value)
                      setEstimate(null)
                    }}
                  >
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Project</span>
                  <select
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    {projects.map((current) => (
                      <option key={current.id} value={current.id}>
                        {current.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="muted small">
                {agents.find((agent) => agent.id === agentId)?.description}
              </p>
              <div className="form-row">
                <label className="field grow">
                  <span>Task name</span>
                  <input
                    id="ai-task-name"
                    value={taskName}
                    onChange={(event) => setTaskName(event.target.value)}
                  />
                </label>
              </div>
              <div className="form-row">
                <label className="field grow">
                  <span>Description (optional)</span>
                  <textarea
                    id="ai-task-description"
                    rows={3}
                    value={taskDescription}
                    onChange={(event) => setTaskDescription(event.target.value)}
                  />
                </label>
              </div>
              <button
                className="primary-button"
                onClick={runEstimate}
                disabled={estimating || !agentId || !taskName.trim()}
              >
                {estimating ? "Estimating (this can take a minute)…" : "Estimate"}
              </button>
            </div>
          </section>

          {estimate && (
            <section className="panel">
              <div className="panel-header">
                <h2><span className="step-no">3</span>Estimate for “{estimate.task_name}”</h2>
                {estimate.projection.average_hours !== null && project && (
                  <button className="primary-button" onClick={addToProject}>
                    Add {formatHours(estimate.projection.average_hours)} to {project.name}
                  </button>
                )}
              </div>
              <div className="panel-body">
                {estimate.projection.sample_size === 0 ? (
                  <p>No similar completed tasks were found.</p>
                ) : (
                  <div className="stat-row flush">
                    <div className="stat">
                      <span className="stat-label">Average</span>
                      <span className="stat-value">{formatHours(estimate.projection.average_hours)}</span>
                      <span className="stat-note">from {estimate.projection.sample_size} similar tasks</span>
                    </div>
                    <div className="stat">
                      <span className="stat-label">Median</span>
                      <span className="stat-value">{formatHours(estimate.projection.median_hours)}</span>
                    </div>
                    <div className="stat">
                      <span className="stat-label">Range</span>
                      <span className="stat-value">
                        {formatHours(estimate.projection.min_hours)}–{formatHours(estimate.projection.max_hours)}
                      </span>
                    </div>
                    <div className="stat">
                      <span className="stat-label">Confidence</span>
                      <span className="stat-value">{estimate.confidence}</span>
                    </div>
                  </div>
                )}
                <p><strong>Reasoning.</strong> {estimate.reasoning}</p>
              </div>
              {estimate.similar_tasks.length > 0 && (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Similar completed task</th>
                        <th>Project</th>
                        <th className="num">Hours</th>
                        <th>Assigned</th>
                      </tr>
                    </thead>
                    <tbody>
                      {estimate.similar_tasks.map((task) => (
                        <tr key={task.id}>
                          <td>{task.name}</td>
                          <td className="muted">
                            {task.project}
                            {task.list && ` › ${task.list}`}
                          </td>
                          <td className="num">{formatHours(task.hours)}</td>
                          <td>
                            {task.assignees.length === 0
                              ? "Nobody"
                              : task.assignees
                                  .map((person) => `${person.name} (${person.role || "no role"})`)
                                  .join(", ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {project && (
            <section className="panel">
              <div className="panel-header">
                <h2>Projected total for {project.name}</h2>
              </div>
              <div className="panel-body">
                <div className="stat-row flush">
                  <div className="stat">
                    <span className="stat-label">Logged so far</span>
                    <span className="stat-value">{formatHours(project.logged_hours)}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">Open task estimates</span>
                    <span className="stat-value">{formatHours(project.open_remaining_estimate_hours)}</span>
                    <span className="stat-note">{project.open_task_count} open tasks</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">New tasks added here</span>
                    <span className="stat-value">{formatHours(addedHours)}</span>
                  </div>
                  <div className="stat good">
                    <span className="stat-label">Projected total</span>
                    <span className="stat-value">
                      {formatHours(
                        sumHours([
                          project.logged_hours,
                          project.open_remaining_estimate_hours,
                          addedHours,
                        ])
                      )}
                    </span>
                  </div>
                </div>
                {projectAdded.length > 0 && (
                  <ul className="plain-list">
                    {projectAdded.map((task) => (
                      <li key={task.id}>
                        {task.name}: {formatHours(task.hours)}{" "}
                        <button className="link-button" onClick={() => removeFromProject(task.id)}>
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}

export default AiEstimator
