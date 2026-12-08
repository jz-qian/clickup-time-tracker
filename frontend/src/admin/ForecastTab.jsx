import { useState } from "react"
import ForecastOverview from "./ForecastOverview.jsx"
import HoursForecast from "../planner/HoursForecast.jsx"
import NeedsAttention from "../planner/NeedsAttention.jsx"
import Projects from "../planner/Projects.jsx"
import ResourceLibrary from "../planner/ResourceLibrary.jsx"
import StaffingPlan from "../planner/StaffingPlan.jsx"
import { SubTabs } from "../planner/ui.jsx"
import "../planner/planner.css"

// The overview answers "can we take on more?"; the four numbered pages are
// the staffing planner behind it (roles and people, project baselines,
// hours against forecast, and who works on what).
const PAGES = [
  { id: "overview", label: "Overview" },
  { id: "resources", no: "1", label: "Resource Library" },
  { id: "projects", no: "2", label: "Projects & Baseline" },
  { id: "hours", no: "3", label: "Hours & Forecast" },
  { id: "staffing", no: "4", label: "Staffing Plan" },
]
const PAGE_STORAGE_KEY = "clickup-time-tracker-forecast-page"

function loadPage() {
  try {
    const saved = window.localStorage.getItem(PAGE_STORAGE_KEY)
    return PAGES.some((page) => page.id === saved) ? saved : "overview"
  } catch {
    return "overview"
  }
}

function ForecastTab() {
  const [page, setPage] = useState(loadPage)
  const [openProjectId, setOpenProjectId] = useState(null)

  const go = (id) => {
    setPage(id)
    try {
      window.localStorage.setItem(PAGE_STORAGE_KEY, id)
    } catch {
      // Storage blocked; the page just isn't remembered
    }
  }
  const openProject = (projectId) => {
    setOpenProjectId(projectId)
    go("projects")
  }

  return (
    <>
      <div className="planner forecast-pages">
        <SubTabs tabs={PAGES} value={page} onChange={go} label="Forecast pages" />
      </div>
      {page === "overview" && <ForecastOverview onOpenProject={openProject} />}
      {page !== "overview" && (
        <div className="planner planner-shell">
          <NeedsAttention onGo={go} />
          {page === "resources" && <ResourceLibrary />}
          {page === "projects" && <Projects openProjectId={openProjectId} onOpenProject={setOpenProjectId} />}
          {page === "hours" && <HoursForecast />}
          {page === "staffing" && <StaffingPlan />}
        </div>
      )}
    </>
  )
}

export default ForecastTab
