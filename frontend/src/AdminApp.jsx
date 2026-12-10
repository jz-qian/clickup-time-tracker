import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import AppBar from "./AppBar.jsx"
import AiEstimator from "./AiEstimator.jsx"
import ArchiveTab from "./admin/ArchiveTab.jsx"
import SettingsTab from "./admin/SettingsTab.jsx"
import CapacityTab from "./admin/CapacityTab.jsx"
import ForecastTab from "./admin/ForecastTab.jsx"
import HoursTab from "./admin/HoursTab.jsx"
import { SyncContext, adminApi } from "./admin/adminData.js"
import { timeAgo } from "./admin/format.js"
import PlannerProvider from "./planner/PlannerProvider.jsx"
import "./admin/admin.css"

const TABS = [
  { id: "hours", label: "Hours" },
  { id: "capacity", label: "Capacity" },
  { id: "forecast", label: "Forecast" },
  { id: "archive", label: "Archived clients" },
  { id: "ai", label: "AI estimator" },
  { id: "settings", label: "Settings" },
]
const TAB_STORAGE_KEY = "clickup-time-tracker-admin-tab"

// How often to check the ClickUp sync (faster while one is running)
const POLL_MS = 60_000
const POLL_WHILE_SYNCING_MS = 4_000

function loadTab() {
  try {
    const saved = window.localStorage.getItem(TAB_STORAGE_KEY)
    return TABS.some((tab) => tab.id === saved) ? saved : "hours"
  } catch {
    return "hours"
  }
}

// Sync status in the top bar. The backend syncs with ClickUp on its own
// (on a schedule, on ClickUp webhooks, and when this page opens with stale
// data); "Sync now" is only there for the impatient.
function SyncStatus({ status, error, onSyncNow }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    // Keep "3 min ago" current
    const timer = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  let text = "Checking ClickUp…"
  if (error) text = "Can't reach the server"
  else if (status?.sync_running) text = "Syncing with ClickUp…"
  else if (status?.last_sync_at) text = `Synced ${timeAgo(status.last_sync_at)}`
  else if (status) text = "Not synced yet"

  const lastLine = status?.sync_log?.[0]
  return (
    <span className="sync-status" title={lastLine ? `${lastLine.at.replace("T", " ")}: ${lastLine.message}` : undefined}>
      <span className={`sync-dot ${error || lastLine?.message.startsWith("Sync failed") ? "bad" : status?.sync_running ? "busy" : "good"}`} aria-hidden="true" />
      <span role="status">{text}</span>
      {status && !status.sync_running && (
        <button type="button" className="link-button" onClick={onSyncNow}>Sync now</button>
      )}
    </span>
  )
}

function AdminApp({ onSignOut }) {
  const [activeTab, setActiveTab] = useState(loadTab)
  const [status, setStatus] = useState(null)
  const [statusError, setStatusError] = useState(null)
  const timer = useRef(null)

  const selectTab = (id) => {
    setActiveTab(id)
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, id)
    } catch {
      // Storage blocked; the tab just isn't remembered
    }
  }

  // Checking the status also starts a sync on the backend when data is stale
  const refreshStatus = useCallback(async () => {
    try {
      const next = await adminApi("/status")
      setStatus(next)
      setStatusError(null)
      return next
    } catch (error) {
      setStatusError(error.message)
      return null
    }
  }, [])

  // Poll the status: every minute, or every few seconds while syncing
  useEffect(() => {
    let stopped = false
    const tick = async () => {
      const next = await refreshStatus()
      if (!stopped) timer.current = setTimeout(tick, next?.sync_running ? POLL_WHILE_SYNCING_MS : POLL_MS)
    }
    tick()
    return () => {
      stopped = true
      clearTimeout(timer.current)
    }
  }, [refreshStatus])

  const syncNow = async () => {
    setStatus((current) => current && { ...current, sync_running: true })
    try {
      await adminApi("/sync", { method: "POST" })
    } catch (error) {
      setStatusError(error.message)
    }
    refreshStatus()
  }

  const sync = useMemo(() => ({ status, syncedAt: status?.last_sync_at ?? null }), [status])

  return (
    <SyncContext.Provider value={sync}>
      <AppBar tabs={TABS} active={activeTab} onSelect={selectTab} label="Admin">
        <SyncStatus status={status} error={statusError} onSyncNow={syncNow} />
        <button className="sign-out-button" onClick={onSignOut}>Sign out</button>
      </AppBar>

      <PlannerProvider syncedAt={sync.syncedAt}>
        <main className="app-main admin">
          {activeTab === "hours" && <HoursTab />}
          {activeTab === "capacity" && <CapacityTab />}
          {activeTab === "forecast" && <ForecastTab />}
          {activeTab === "archive" && <ArchiveTab />}
          {activeTab === "settings" && <SettingsTab />}
          {/* Kept mounted so the key and estimates survive switching tabs */}
          <div hidden={activeTab !== "ai"}>
            <AiEstimator />
          </div>
        </main>
      </PlannerProvider>
    </SyncContext.Provider>
  )
}

export default AdminApp
