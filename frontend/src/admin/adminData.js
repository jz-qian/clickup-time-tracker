import { createContext, useCallback, useContext, useEffect, useState } from "react"
import { apiFetch } from "../api.js"

export function adminApi(path, options) {
  return apiFetch(`/admin${path}`, options)
}

// The ClickUp sync status, shared by every admin tab (see AdminApp)
export const SyncContext = createContext({ status: null, syncedAt: null })

export function useSync() {
  return useContext(SyncContext)
}

/**
 * Loads an admin endpoint and loads it again whenever a ClickUp sync
 * finishes, so every tab stays current without a refresh button.
 * Returns { data, error, loading, reload }.
 */
export function useAdminData(path) {
  const { syncedAt } = useSync()
  const [state, setState] = useState({ data: null, error: null, path: null })

  const reload = useCallback(async () => {
    try {
      const data = await adminApi(path)
      setState({ data, error: null, path })
    } catch (error) {
      setState((current) => ({ ...current, error: error.message, path }))
    }
  }, [path])

  useEffect(() => {
    reload()
  }, [reload, syncedAt])

  return {
    data: state.data,
    error: state.error,
    // True while a new path (e.g. another date range) is loading
    loading: state.path !== path,
    reload,
  }
}

// Runs a change (save, delete…), then reloads. Tracks busy and error.
export function useAction(after) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const run = async (action) => {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (after) await after()
      return result
    } catch (err) {
      setError(err.message)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  return { busy, error, run, setError }
}
