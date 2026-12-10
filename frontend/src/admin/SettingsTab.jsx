import { useState } from "react"
import { adminApi, useAdminData } from "./adminData.js"
import { fmtHours } from "./format.js"
import { Loading, Notice, Segmented } from "./ui.jsx"

const LAYOUTS = [
  { id: "old", label: "Old setup" },
  { id: "new", label: "New setup" },
]

const DESCRIBE = {
  old: "Each Space is a client. Its Folders are departments, and each List sorts that department's work.",
  new: "Each Folder is a client and each List is a project. Lists with no Folder (or in the “hidden” Folder) belong to the Space.",
}

// How each ClickUp Space is read: which part is the client, the project,
// the department. Every admin page follows this.
function SettingsTab() {
  const { data, error, reload } = useAdminData("/layout")
  const [saving, setSaving] = useState(null)
  const [saveError, setSaveError] = useState(null)

  if (!data) return error ? <Notice error={error} /> : <Loading what="settings" />

  const save = async (body, what) => {
    setSaving(what)
    setSaveError(null)
    try {
      await adminApi("/layout", { method: "PUT", body })
      await reload()
    } catch (err) {
      setSaveError(err.message)
    } finally {
      setSaving(null)
    }
  }
  const chosen = Object.fromEntries(data.spaces.filter((s) => s.set).map((s) => [s.id, s.layout]))
  const setSpace = (id, layout) => save({ spaces: { ...chosen, [id]: layout } }, id)

  return (
    <>
      <Notice error={error || saveError} />
      <section className="panel">
        <div className="panel-header">
          <h2>How ClickUp is organised</h2>
        </div>
        <div className="panel-body">
          <div className="layout-explain">
            {LAYOUTS.map((layout) => (
              <div key={layout.id}>
                <p className="eyebrow">{layout.label}</p>
                <p className="small">{DESCRIBE[layout.id]}</p>
              </div>
            ))}
          </div>
          <div className="toolbar">
            <span className="toolbar-label">Spaces not set below use</span>
            <Segmented options={LAYOUTS} value={data.default} onChange={(value) => save({ default: value }, "default")} label="Default setup" />
            {saving === "default" && <span className="muted small">Saving…</span>}
          </div>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Space</th>
                <th>Folders</th>
                <th className="num">Hours logged</th>
                <th>Setup</th>
                <th>Reads as</th>
              </tr>
            </thead>
            <tbody>
              {data.spaces.length === 0 && <tr><td colSpan={5} className="empty-state">No Spaces synced yet.</td></tr>}
              {data.spaces.map((space) => (
                <tr key={space.id}>
                  <td><span className="cell-name">{space.name}</span>{!space.set && <span className="cell-detail">Uses the default</span>}</td>
                  <td className="small">{space.folders.length ? space.folders.join(", ") : <span className="muted">No folders</span>}</td>
                  <td className="num">{fmtHours(space.hours, 0)}</td>
                  <td>
                    <Segmented options={LAYOUTS} value={space.layout} onChange={(value) => setSpace(space.id, value)} label={`${space.name} setup`} />
                    {saving === space.id && <span className="muted small"> Saving…</span>}
                  </td>
                  <td className="small">
                    {space.layout === "old"
                      ? <>Client <b>{space.name}</b>{space.folders.length > 0 && <>; departments {space.folders.join(", ")}</>}</>
                      : space.folders.length
                        ? <>Clients {space.folders.join(", ")}</>
                        : <>Client <b>{space.name}</b></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

export default SettingsTab
