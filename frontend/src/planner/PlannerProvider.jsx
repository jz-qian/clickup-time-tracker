import { useCallback, useEffect, useMemo, useState } from "react"
import { PlannerContext, plannerApi } from "./plannerData.js"

// Loads the lists every planner page shares (roles, people, projects,
// clients, types) and the "Needs attention" overview. The admin page
// already watches the ClickUp sync, so this only reloads when `syncedAt`
// changes instead of polling on its own.
function PlannerProvider({ syncedAt, children }) {
  const [data, setData] = useState({ roles: [], people: [], projects: [], clients: [], types: [] })
  const [overview, setOverview] = useState(null)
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

  const refreshOverview = useCallback(async () => {
    try {
      const next = await plannerApi("/overview")
      setOverview(next)
      return next
    } catch (err) {
      setError(err.message)
      return null
    }
  }, [])

  // On open, and again after every ClickUp sync
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload()
    refreshOverview()
  }, [syncedAt, reload, refreshOverview])

  const value = useMemo(
    () => ({ ...data, loaded, error, reload, overview, refreshOverview, syncedAt: syncedAt ?? overview?.last_sync_at ?? null }),
    [data, loaded, error, reload, overview, refreshOverview, syncedAt]
  )
  return <PlannerContext.Provider value={value}>{children}</PlannerContext.Provider>
}

export default PlannerProvider
