export const API_URL =
  import.meta.env.VITE_API_URL ??
  (import.meta.env.DEV ? "http://127.0.0.1:8000" : "/api")

// Matches MIN_PASSWORD_LENGTH in app/member_routes.py
export const MIN_PASSWORD_LENGTH = 8

const SESSION_STORAGE_KEY = "clickup-time-tracker-member-session"

// Error with the HTTP status, so callers can spot an expired session (401)
export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// JSON request to the backend. Sends the member's session token when given.
export async function apiFetch(path, { token, method = "GET", body } = {}) {
  const headers = {}
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (token) headers.Authorization = `Bearer ${token}`

  const url = `${API_URL}${path}`
  let response
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    // The request never got an answer: wrong address, server down, or the
    // browser blocked it (e.g. an http:// API from an https:// page)
    const hint = import.meta.env.DEV ? " Is the backend running?" : ` Check that ${API_URL} is the backend's address.`
    throw new ApiError(`Could not reach the server.${hint}`, 0)
  }

  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // Not JSON: usually a hosting error page, or the frontend's own index.html
    // because the request never reached the API
    throw new ApiError(
      response.ok
        ? `The server at ${API_URL} answered with a web page instead of data, so the API isn't being reached (${method} ${path}).`
        : `Server error ${response.status} on ${method} ${path}${text.trim().startsWith("<") ? "" : `: ${text.slice(0, 200)}`}`,
      response.status || 500
    )
  }
  if (!response.ok) {
    const detail = typeof data?.detail === "string" ? data.detail : null
    throw new ApiError(detail || `Request failed (${response.status})`, response.status)
  }

  return data
}

// The signed-in member ({ token, user }) is kept across reloads so the
// day calendar can stay open and keep tracking
export function loadMemberSession() {
  try {
    const session = JSON.parse(window.localStorage.getItem(SESSION_STORAGE_KEY))
    return session?.token && session?.user ? session : null
  } catch {
    return null
  }
}

export function saveMemberSession(session) {
  try {
    if (session) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
    } else {
      window.localStorage.removeItem(SESSION_STORAGE_KEY)
    }
  } catch {
    // Storage blocked; the member just signs in again after a reload
  }
}
