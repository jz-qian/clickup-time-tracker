import { useState } from "react"
import { fmtDate, fmtHours, fmtPct } from "./format.js"
import { Legend } from "./ui.jsx"

const WIDTH = 900
const HEIGHT = 280
const PAD = { top: 16, right: 16, bottom: 28, left: 52 }

/**
 * Weekly workload before and after taking on new projects, against the
 * team's capacity and the billable target. "Before" is drawn as grey bars;
 * what the new projects add is stacked on top in the accent colour.
 */
function ForecastChart({ weeks, before, after, capacity, targetRatio }) {
  const [hover, setHover] = useState(null)
  if (!weeks.length) return null

  const max = Math.max(capacity * 1.1, ...after, 1)
  const innerW = WIDTH - PAD.left - PAD.right
  const innerH = HEIGHT - PAD.top - PAD.bottom
  const band = innerW / weeks.length
  const barW = Math.max(band * 0.7, 2)
  const x = (i) => PAD.left + i * band + (band - barW) / 2
  const y = (v) => PAD.top + innerH - (v / max) * innerH
  const step = max > 400 ? 100 : max > 160 ? 50 : max > 60 ? 20 : 10
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step)
  const labelEvery = Math.max(1, Math.ceil(weeks.length / 9))

  const onMove = (event) => {
    const box = event.currentTarget.getBoundingClientRect()
    const px = ((event.clientX - box.left) / box.width) * WIDTH
    const i = Math.floor((px - PAD.left) / band)
    setHover(i >= 0 && i < weeks.length ? i : null)
  }

  return (
    <figure className="chart">
      <Legend items={[
        { label: "Current work (before)", className: "swatch-before" },
        { label: "New projects (after)", className: "swatch-after" },
        { label: "Capacity", className: "swatch-capacity" },
        { label: `${fmtPct(targetRatio)} billable target`, className: "swatch-target" },
      ]} />
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Weekly workload before and after new projects, against capacity" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" className="axis">{t} h</text>
          </g>
        ))}
        {weeks.map((week, i) => i % labelEvery === 0 && (
          <text key={week} x={x(i) + barW / 2} y={HEIGHT - 8} textAnchor="middle" className="axis">{fmtDate(week, { short: true })}</text>
        ))}
        {hover !== null && <rect x={PAD.left + hover * band} y={PAD.top} width={band} height={innerH} className="hover-band" />}
        {weeks.map((week, i) => (
          <g key={week}>
            <rect x={x(i)} y={y(before[i])} width={barW} height={y(0) - y(before[i])} className={after[i] > capacity ? "bar-before over" : "bar-before"} />
            {after[i] > before[i] && (
              <rect x={x(i)} y={y(after[i])} width={barW} height={y(before[i]) - y(after[i])} className={after[i] > capacity ? "bar-after over" : "bar-after"} />
            )}
          </g>
        ))}
        {capacity > 0 && (
          <>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(capacity)} y2={y(capacity)} className="line-capacity" />
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(capacity * targetRatio)} y2={y(capacity * targetRatio)} className="line-target" />
          </>
        )}
      </svg>
      {hover !== null && (
        <div className="chart-tip" role="status">
          <b>Week of {fmtDate(weeks[hover])}</b>
          <span>Before: {fmtHours(before[hover])} ({fmtPct(capacity ? before[hover] / capacity : null)} of capacity)</span>
          <span>After: {fmtHours(after[hover])} ({fmtPct(capacity ? after[hover] / capacity : null)} of capacity)</span>
          <span>Capacity: {fmtHours(capacity)}</span>
        </div>
      )}
    </figure>
  )
}

export default ForecastChart
