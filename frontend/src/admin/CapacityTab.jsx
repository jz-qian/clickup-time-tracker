import { useState } from "react"
import { adminApi, useAction, useAdminData } from "./adminData.js"
import { addDays, fmtDate, fmtHours, fmtPct, isoDate, mondayOf, parseISO, ratio } from "./format.js"
import { Legend, Loading, Notice, Stat } from "./ui.jsx"

const ANSWERS = {
  up: { symbol: "↑", label: "Open to more" },
  same: { symbol: "–", label: "Happy as is" },
  down: { symbol: "↓", label: "Fewer, please" },
}

/**
 * One bar for the company: billable hours, then non-billable hours, out of
 * the week's capacity, with the billable target marked on it.
 */
export function CapacityBar({ capacity, hours, billable, targetRatio, size = "large" }) {
  const scale = Math.max(capacity, hours, 1)
  const pct = (value) => `${(value / scale) * 100}%`
  return (
    <div className={`capacity-bar ${size}`}>
      <div className="capacity-bar-track">
        <span className="capacity-bar-billable" style={{ width: pct(billable) }} />
        <span className="capacity-bar-non" style={{ width: pct(hours - billable) }} />
        {capacity > 0 && (
          <>
            <span className="capacity-bar-marker target" style={{ left: pct(capacity * targetRatio) }} />
            {hours > capacity && <span className="capacity-bar-marker full" style={{ left: pct(capacity) }} />}
          </>
        )}
      </div>
      {size === "large" && capacity > 0 && (
        <div className="capacity-bar-scale">
          <span style={{ left: 0 }}>0 h</span>
          <span className="target-label" style={{ left: pct(capacity * targetRatio) }}>
            {fmtPct(targetRatio)} billable target · {fmtHours(capacity * targetRatio, 0)}
          </span>
          <span style={{ left: pct(capacity) }}>Capacity · {fmtHours(capacity, 0)}</span>
        </div>
      )}
    </div>
  )
}

// Hours per week and "counts toward capacity", saved when changed
function PersonSettings({ person, onSaved }) {
  const [hours, setHours] = useState(String(person.hours_per_week))
  const action = useAction(onSaved)

  const save = (body) => action.run(() => adminApi(`/people/${person.id}`, {
    method: "PUT",
    body: { hours_per_week: person.hours_per_week, counts_toward_capacity: person.counts_toward_capacity, ...body },
  }))

  return (
    <>
      <td className="num">
        <input
          className="control cell-input"
          type="number"
          min="0"
          max="168"
          step="1"
          aria-label={`${person.name}'s hours per week`}
          value={hours}
          disabled={!person.in_clickup}
          onChange={(e) => setHours(e.target.value)}
          onBlur={() => {
            const value = Number(hours)
            if (hours !== "" && value >= 0 && value !== person.hours_per_week) save({ hours_per_week: value })
            else setHours(String(person.hours_per_week))
          }}
        />
        {action.error && <span className="cell-error" role="alert">{action.error}</span>}
      </td>
      <td>
        <input
          type="checkbox"
          aria-label={`Count ${person.name} toward capacity`}
          checked={person.counts_toward_capacity}
          disabled={!person.in_clickup || action.busy}
          onChange={(e) => save({ counts_toward_capacity: e.target.checked })}
        />
      </td>
    </>
  )
}

function TrendChart({ trend, capacity, targetRatio }) {
  const max = Math.max(capacity, ...trend.map((w) => w.hours), 1)
  const h = (value) => `${(value / max) * 100}%`
  return (
    <div className="trend">
      <div className="trend-plot">
        {capacity > 0 && <span className="trend-line full" style={{ bottom: h(capacity) }} title={`Capacity ${fmtHours(capacity)}`} />}
        {capacity > 0 && <span className="trend-line target" style={{ bottom: h(capacity * targetRatio) }} title={`Billable target ${fmtHours(capacity * targetRatio)}`} />}
        {trend.map((week) => (
          <div
            key={week.week}
            className="trend-col"
            title={`Week of ${fmtDate(week.week, { short: true })}: ${fmtHours(week.hours)} logged, ${fmtHours(week.billable_hours)} billable (${fmtPct(ratio(week.billable_hours, capacity))} of capacity)`}
          >
            <span className="trend-non" style={{ height: h(week.hours - week.billable_hours) }} />
            <span className="trend-billable" style={{ height: h(week.billable_hours) }} />
          </div>
        ))}
      </div>
      <div className="trend-axis">
        {trend.map((week, i) => (
          <span key={week.week}>{i % 2 === trend.length % 2 ? "" : fmtDate(week.week, { short: true })}</span>
        ))}
      </div>
    </div>
  )
}

function CapacityTab() {
  const thisWeek = isoDate(mondayOf(new Date()))
  const [week, setWeek] = useState(thisWeek)
  const { data, error, reload } = useAdminData(`/capacity?week=${week}`)

  const moveWeek = (weeks) => setWeek(isoDate(addDays(parseISO(week), weeks * 7)))

  if (!data) return error ? <Notice error={error} /> : <Loading what="capacity" />

  const { totals, people, trend, billable_target_ratio: targetRatio } = data
  const billableShare = ratio(totals.billable_hours, totals.capacity)
  const used = ratio(totals.hours, totals.capacity)
  const toTarget = Math.max(totals.billable_target - totals.billable_hours, 0)

  return (
    <>
      <Notice error={error} />
      <section className="panel">
        <div className="panel-header">
          <h2>Company capacity</h2>
          <div className="toolbar">
            <button type="button" className="icon-button" aria-label="Previous week" onClick={() => moveWeek(-1)}>‹</button>
            <span className="week-label">Week of {fmtDate(week)}</span>
            <button type="button" className="icon-button" aria-label="Next week" onClick={() => moveWeek(1)} disabled={week >= thisWeek}>›</button>
            {week !== thisWeek && <button type="button" className="secondary-button" onClick={() => setWeek(thisWeek)}>This week</button>}
          </div>
        </div>
        <div className="panel-body">
          <div className="stat-row flush">
            <Stat label="Capacity" value={fmtHours(totals.capacity, 0)} note={`${totals.counted_people} people`} />
            <Stat label="Logged" value={fmtHours(totals.hours)} note={`${fmtPct(used)} of capacity`} />
            <Stat
              label="Billable"
              value={fmtHours(totals.billable_hours)}
              note={`${fmtPct(billableShare)} of capacity`}
              tone={billableShare === null ? undefined : billableShare >= targetRatio ? "good" : "warn"}
            />
            <Stat
              label={`To ${fmtPct(targetRatio)} target`}
              value={toTarget ? fmtHours(toTarget) : "Reached"}
              note={`Target ${fmtHours(totals.billable_target, 0)} billable`}
              tone={toTarget ? undefined : "good"}
            />
          </div>

          {totals.capacity === 0 ? (
            <p className="empty-state">Nobody counts toward capacity yet. Set hours per week in the table below.</p>
          ) : (
            <CapacityBar capacity={totals.capacity} hours={totals.hours} billable={totals.billable_hours} targetRatio={targetRatio} />
          )}
          <Legend items={[
            { label: "Billable", className: "swatch-billable" },
            { label: "Non-billable", className: "swatch-non" },
            { label: "Not used", className: "swatch-empty" },
            { label: `${fmtPct(targetRatio)} billable target`, className: "swatch-target" },
          ]} />
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Last 12 weeks</h2>
          <span className="muted small">Capacity uses today's hours per week</span>
        </div>
        <div className="panel-body">
          <TrendChart trend={trend} capacity={totals.capacity} targetRatio={targetRatio} />
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>By person</h2>
          <span className="muted small">Change hours per week, or untick people who shouldn't count (owners, guests)</span>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Person</th>
                <th className="num">Hours / week</th>
                <th>Counts</th>
                <th className="num">Logged</th>
                <th className="num">Billable</th>
                <th className="num">Used</th>
                <th className="bar-col">This week</th>
                <th>More tasks?</th>
                <th>Last week</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id} className={person.counts_toward_capacity ? undefined : "row-muted"}>
                  <td>
                    <span className="cell-name">{person.name}</span>
                    {!person.in_clickup && <span className="cell-detail">Left the workspace</span>}
                  </td>
                  <PersonSettings key={`${person.id}-${person.hours_per_week}-${person.counts_toward_capacity}`} person={person} onSaved={reload} />
                  <td className="num strong">{fmtHours(person.hours)}</td>
                  <td className="num">{fmtHours(person.billable_hours)}</td>
                  <td className="num">{person.counts_toward_capacity ? fmtPct(ratio(person.hours, person.hours_per_week)) : "–"}</td>
                  <td className="bar-col">
                    {person.counts_toward_capacity && (
                      <CapacityBar capacity={person.hours_per_week} hours={person.hours} billable={person.billable_hours} targetRatio={targetRatio} size="small" />
                    )}
                  </td>
                  <td><Answer value={person.preference} /></td>
                  <td><Answer value={person.last_week_preference} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

function Answer({ value }) {
  const answer = ANSWERS[value]
  if (!answer) return <span className="muted small">No answer</span>
  return <span className={`answer answer-${value}`}><b aria-hidden="true">{answer.symbol}</b> {answer.label}</span>
}

export default CapacityTab
