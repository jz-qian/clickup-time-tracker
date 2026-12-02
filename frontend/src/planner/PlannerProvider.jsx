import { useCallback, useEffect, useMemo, useState } from "react"
import { PlannerContext, plannerApi } from "./plannerData.js"

// Loads the lists every planner page shares and lets pages refresh them
function PlannerProvider({ children }) {
  const [data, setData] = useState({ roles: [], people: [], projects: [], clients: [], types: [] })
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)

  const reload = useCallback(async (...names) => {
    const wanted = names.length ? names : ["roles", "people", "projects", "clients", "types"]
    try {
      const results = await Promise.all(wanted.map((name) => plannerApi(`/${name}`)))
      setData((current) => ({ ...current, ...Object.fromEntries(wanted.map((name, i) => [name, results[i]])) }))
      setError(null)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    // Load the shared lists once on open
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload()
  }, [reload])

  const value = useMemo(() => ({ ...data, loaded, error, reload }), [data, loaded, error, reload])
  return <PlannerContext.Provider value={value}>{children}</PlannerContext.Provider>
}

export default PlannerProvider
