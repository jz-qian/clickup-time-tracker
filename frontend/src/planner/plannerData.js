import { createContext, useContext, useState } from "react"
import { apiFetch } from "../api.js"

// Shared lists (roles, people, projects, clients, types) for every planner page
export const PlannerContext = createContext(null)

export function usePlanner() {
  return useContext(PlannerContext)
}

export function plannerApi(path, options) {
  return apiFetch(`/planner${path}`, options)
}

export const FTE_HOURS = 40

export function fmtHours(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return "-"
  return Number(value).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function fmtPct(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-"
  return `${(value * 100).toFixed(1)}%`
}

export function fmtRatio(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-"
  return value.toFixed(2)
}

// "2026-11-30" -> "30 Nov 26"
export function fmtWeek(week) {
  if (!week) return "-"
  const [y, m, d] = week.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "2-digit" })
}

function isoDate(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-")
}

export function addWeeks(week, count) {
  const [y, m, d] = week.split("-").map(Number)
  return isoDate(new Date(y, m - 1, d + count * 7))
}

// The Monday on or before a date
export function mondayOf(value) {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number)
  const date = new Date(y, m - 1, d)
  return isoDate(new Date(y, m - 1, d - ((date.getDay() + 6) % 7)))
}

export function thisWeek() {
  return mondayOf(isoDate(new Date()))
}

export function weekRange(first, last) {
  const weeks = []
  let week = first
  while (week <= last && weeks.length < 520) {
    weeks.push(week)
    week = addWeeks(week, 1)
  }
  return weeks
}

export function roleLabel(roles, roleId) {
  if (roleId === null || roleId === undefined || roleId === "None") return "Unassigned"
  const role = roles.find((r) => String(r.id) === String(roleId))
  if (!role) return `Role ${roleId}`
  return role.code ? `${role.code} · ${role.name}` : role.name
}

// Runs an async action, tracking busy state and the error or success message
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  const run = async (action, successMessage) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await action()
      if (successMessage) setMessage(typeof successMessage === "function" ? successMessage(result) : successMessage)
      return result
    } catch (err) {
      setError(err.message)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  return { busy, error, message, run, setError, setMessage }
}
