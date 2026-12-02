import { useState } from "react"
import { fmtHours, fmtWeek } from "./plannerData.js"

const WIDTH = 760
const HEIGHT = 240
const PAD = { top: 14, right: 16, bottom: 30, left: 52 }

/**
 * Line chart over weeks. series: [{ name, values (null = no point), color, dashed }].
 * Hovering a week shows every series' value.
 */
function LineChart({ title, weeks, series }) {
  const [hover, setHover] = useState(null)
  if (!weeks.length) return <p className="sub">No weeks to chart yet.</p>

  const max = Math.max(1, ...series.flatMap((s) => s.values.filter((v) => v !== null)))
  const innerW = WIDTH - PAD.left - PAD.right
  const innerH = HEIGHT - PAD.top - PAD.bottom
  const x = (i) => PAD.left + (weeks.length === 1 ? innerW / 2 : (i / (weeks.length - 1)) * innerW)
  const y = (v) => PAD.top + innerH - (v / max) * innerH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max)
  const labelEvery = Math.max(1, Math.ceil(weeks.length / 8))

  const path = (values) => {
    let d = ""
    let pen = false
    values.forEach((v, i) => {
      if (v === null || v === undefined) {
        pen = false
        return
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    })
    return d
  }

  const onMove = (event) => {
    const box = event.currentTarget.getBoundingClientRect()
    const px = ((event.clientX - box.left) / box.width) * WIDTH
    const i = Math.round(((px - PAD.left) / innerW) * (weeks.length - 1))
    setHover(Math.min(Math.max(i, 0), weeks.length - 1))
  }

  return (
    <figure className="chart">
      <figcaption>
        <b>{title}</b>
        <span className="legend">
          {series.map((s) => (
            <span key={s.name}>
              <i style={{ background: s.color, borderStyle: s.dashed ? "dashed" : "solid" }} /> {s.name}
            </span>
          ))}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={title} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" className="axis">{fmtHours(t, 0)}</text>
          </g>
        ))}
        {weeks.map((w, i) => i % labelEvery === 0 && (
          <text key={w} x={x(i)} y={HEIGHT - 8} textAnchor="middle" className="axis">{fmtWeek(w)}</text>
        ))}
        {series.map((s) => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeDasharray={s.dashed ? "5 4" : undefined} />
        ))}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} className="hoverline" />
            {series.map((s) => s.values[hover] !== null && s.values[hover] !== undefined && (
              <circle key={s.name} cx={x(hover)} cy={y(s.values[hover])} r="3.5" fill={s.color} />
            ))}
          </g>
        )}
      </svg>
      {hover !== null && (
        <div className="chart-tip" role="status">
          <b>Week of {fmtWeek(weeks[hover])}</b>
          {series.map((s) => (
            <span key={s.name}>{s.name}: {s.values[hover] === null || s.values[hover] === undefined ? "-" : `${fmtHours(s.values[hover])} h`}</span>
          ))}
        </div>
      )}
    </figure>
  )
}

export default LineChart
