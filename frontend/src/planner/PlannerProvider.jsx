import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PlannerContext, plannerApi } from "./plannerData.js"

// How often to check the ClickUp sync status (faster while a sync runs)
const POLL_MS = 60_000
const POLL_WHILE_SYNCING_MS = 5_000

// Loads the lists every planner page shares, and keeps them current: the
// backend syncs with ClickUp by itself, and when a sync finishes every page
// reloads its data without anyone pressing a button.
function PlannerProvider({ children }) {
  const [data, setData] = useState({ roles: [], people: [], projects: [], clients: [], types: [] })
  const [overview, setOverview] = useState(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)
  const lastSync = useRef(undefined)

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

  // Checking the status also starts a sync on the backend when data is stale
  const refreshOverview = useCallback(async () => {
    try {
      const next = await plannerApi("/overview")
      setOverview(next)
      if (lastSync.current !== undefined && next.last_sync_at !== lastSync.current) {
        await reload()
      }
      lastSync.current = next.last_sync_at
      return next
    } catch (err) {
      setError(err.message)
      return null
    }
  }, [reload])

  useEffect(() => {
    let timer
    let stopped = false
    const tick = async () => {
      const next = await refreshOverview()
      if (!stopped) timer = setTimeout(tick, next?.sync_running ? POLL_WHILE_SYNCING_MS : POLL_MS)
    }
    // Load the shared lists once on open, then keep watching the sync
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload()
    tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [reload, refreshOverview])

  const value = useMemo(
    () => ({ ...data, loaded, error, reload, overview, refreshOverview, syncedAt: overview?.last_sync_at ?? null }),
    [data, loaded, error, reload, overview, refreshOverview]
  )
  return <PlannerContext.Provider value={value}>{children}</PlannerContext.Provider>
}

export default PlannerProvider
