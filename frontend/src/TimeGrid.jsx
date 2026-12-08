import { useEffect, useRef, useState } from "react"
import DeadlineChip from "./DeadlineChip.jsx"
import {
  HOUR_HEIGHT,
  HOURS,
  MINUTE,
  clipToDay,
  deadlinesOn,
  endOfDay,
  formatHour,
  formatTime,
  isSameDay,
  layOutColumns,
  offsetFor,
  roundTo,
} from "./calendarUtils.js"

export const DRAFT_ID = "draft"
// Where the popover opens across a block when there's no click to go by
export const DEFAULT_POINT_X = 160

const SNAP_MINUTES = 15
// A press that moves less than this is a click, not a drag
const DRAG_THRESHOLD_PX = 4
// Dragging this close to the top or bottom edge scrolls the calendar
const AUTO_SCROLL_EDGE_PX = 40
const AUTO_SCROLL_STEP_PX = 12

// Minutes into the day at a pointer position, snapped to the quarter hour
function snappedMinutes(clientY, column, round) {
  const rect = column.getBoundingClientRect()
  const minutes = ((clientY - rect.top) / HOUR_HEIGHT) * 60
  const snapped = round(minutes / SNAP_MINUTES) * SNAP_MINUTES
  return Math.max(0, Math.min(snapped, 24 * 60))
}

// The entry a drag covers: from the quarter hour it started in to the one
// the pointer is in now, whichever way it went, at least 15 minutes long
function dragRange(drag) {
  const low = Math.min(drag.anchor, drag.current)
  const high = Math.max(drag.anchor + SNAP_MINUTES, drag.current)
  const start = Math.min(low, 24 * 60 - SNAP_MINUTES)
  return { start, end: Math.max(Math.min(high, 24 * 60), start + SNAP_MINUTES) }
}

function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest} min`
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

// One entry on the hour grid
function GridEvent({ event, selected, onOpen }) {
  const style = {
    top: event.top,
    height: event.height,
    left: `calc(${(event.column / event.columns) * 100}% + 2px)`,
    width: `calc(${100 / event.columns}% - 4px)`,
  }

  const classNames = ["day-timeline-event"]
  if (event.running) classNames.push("running")
  if (selected) classNames.push("selected")

  return (
    <button
      type="button"
      data-block-id={event.id}
      className={classNames.join(" ")}
      style={style}
      aria-expanded={selected}
      onClick={(clickEvent) =>
        onOpen(
          event,
          // detail is 0 for a keyboard press, which has no position
          clickEvent.detail === 0
            ? DEFAULT_POINT_X
            : clickEvent.clientX - clickEvent.currentTarget.getBoundingClientRect().left
        )
      }
    >
      <span className="day-timeline-event-title">{event.title}</span>
      <span className="day-timeline-event-time">
        {event.space && `${event.space} · `}
        {formatTime(event.start)} –{" "}
        {event.running ? "now · running in ClickUp" : formatTime(event.end)}
      </span>
      {event.description && (
        <span className="day-timeline-event-description">{event.description}</span>
      )}
    </button>
  )
}

// A new entry before it's saved: while dragging out its time, and while
// its popover is open
function DraftBlock({ start, end, dayStart, label, anchorId }) {
  const minutes = Math.round((end - start) / MINUTE)
  return (
    <div
      data-block-id={anchorId}
      className="draft-block"
      style={{ top: offsetFor(start, dayStart), height: Math.max(offsetFor(end, dayStart) - offsetFor(start, dayStart), 14) }}
      aria-hidden="true"
    >
      <span className="draft-block-title">{label}</span>
      <span className="draft-block-time">
        {formatTime(start)} – {formatTime(end)} · {formatDuration(minutes)}
      </span>
    </div>
  )
}

// Google Calendar-style hour grid with one column per day (one for the
// day view, seven for the week view). Deadlines sit in a row above the
// hours. Dragging down (or up) across empty space draws a new entry over
// that time; a plain click starts an hour-long one there.
function TimeGrid({
  days,
  blocks,
  tasks,
  now,
  editingId,
  activitySpans,
  onNewBlock,
  onOpenBlock,
  onSelectDay,
}) {
  const scrollRef = useRef(null)
  const firstDay = days[0].getTime()
  const isWeek = days.length > 1
  const showsToday = days.some((day) => isSameDay(day, now))
  const hasDeadlines = days.some((day) => deadlinesOn(tasks, day.getTime()).length)

  // Open scrolled to an hour before now, or 8 AM when today isn't shown
  useEffect(() => {
    if (!scrollRef.current) return

    const anchorHour = showsToday ? Math.max(0, new Date().getHours() - 1) : 8
    scrollRef.current.scrollTop = anchorHour * HOUR_HEIGHT
    // Only re-anchor when the shown days change, not every minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDay, days.length])

  // Dragging out a new entry: { dayStart, anchor, current } in minutes
  // into the day, plus where it started on screen
  const [drag, setDrag] = useState(null)
  const dragRef = useRef(null)
  // The click that follows a mouse press was already handled by the drag
  const pointerHandledRef = useRef(false)

  const onPointerDown = (event, dayStart) => {
    // Mouse and pen draw by dragging; touch keeps scrolling, and a tap
    // still starts an entry through the click handler
    pointerHandledRef.current = false
    if (event.pointerType === "touch" || event.button !== 0) return
    if (event.target !== event.currentTarget) return

    event.preventDefault() // no text selection while dragging
    const column = event.currentTarget
    column.setPointerCapture?.(event.pointerId)
    pointerHandledRef.current = true
    const anchor = Math.min(snappedMinutes(event.clientY, column, Math.floor), 24 * 60 - SNAP_MINUTES)
    const next = {
      dayStart,
      column,
      anchor,
      current: anchor + SNAP_MINUTES,
      startY: event.clientY,
      clientY: event.clientY,
      x: event.clientX - column.getBoundingClientRect().left,
      moved: false,
    }
    dragRef.current = next
    setDrag(next)
  }

  const updateDrag = (clientY) => {
    const current = dragRef.current
    if (!current) return
    const moved = current.moved || Math.abs(clientY - current.startY) >= DRAG_THRESHOLD_PX
    // Going down, the pointer's quarter hour is included; going up, it's
    // where the entry starts
    const below = clientY >= current.startY
    const minutes = snappedMinutes(clientY, current.column, below ? Math.ceil : Math.floor)
    const next = { ...current, clientY, moved, current: minutes }
    dragRef.current = next
    setDrag(next)
  }

  const onPointerMove = (event) => {
    if (dragRef.current) updateDrag(event.clientY)
  }

  const finishDrag = (cancelled) => {
    const current = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (!current || cancelled) return

    const { start, end } = current.moved
      ? dragRange(current)
      : { start: current.anchor, end: Math.min(current.anchor + 60, 24 * 60) }
    onNewBlock(current.dayStart + start * MINUTE, current.dayStart + end * MINUTE, current.x)
  }

  // Keep scrolling while the pointer is held near the top or bottom edge,
  // and let Escape cancel the drag
  const dragging = Boolean(drag)
  useEffect(() => {
    if (!dragging) return

    let frame
    const tick = () => {
      const current = dragRef.current
      const scroller = scrollRef.current
      if (current && scroller) {
        const rect = scroller.getBoundingClientRect()
        let step = 0
        if (current.clientY < rect.top + AUTO_SCROLL_EDGE_PX) step = -AUTO_SCROLL_STEP_PX
        else if (current.clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) step = AUTO_SCROLL_STEP_PX
        if (step) {
          const before = scroller.scrollTop
          scroller.scrollTop += step
          if (scroller.scrollTop !== before) updateDrag(current.clientY)
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    const onKeyDown = (event) => {
      if (event.key === "Escape") finishDrag(true)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("keydown", onKeyDown)
    }
    // updateDrag and finishDrag only read refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging])

  // A click (touch, keyboard, or a mouse press that was handled above)
  // on an empty spot starts an entry at that time, to the quarter hour
  const onColumnClick = (event, dayStart) => {
    if (pointerHandledRef.current) {
      pointerHandledRef.current = false
      return
    }
    if (event.target !== event.currentTarget) return

    const rect = event.currentTarget.getBoundingClientRect()
    const minutes = ((event.clientY - rect.top) / HOUR_HEIGHT) * 60
    const quarter = Math.max(0, Math.min(Math.floor(minutes / 15) * 15, 23 * 60 + 45))
    onNewBlock(dayStart + quarter * MINUTE, undefined, event.clientX - rect.left)
  }

  return (
    <div
      className={isWeek ? "day-timeline-scroll week" : "day-timeline-scroll"}
      ref={scrollRef}
      style={{ "--day-count": days.length }}
    >
      {(isWeek || hasDeadlines) && (
        <div className="calendar-head">
          <div className="calendar-head-gutter">
            {hasDeadlines && <span>Due</span>}
          </div>
          <div className="calendar-head-days">
            {days.map((day) => {
              const dayStart = day.getTime()
              const deadlines = deadlinesOn(tasks, dayStart)
              const isToday = isSameDay(day, now)

              return (
                <div key={dayStart} className="calendar-head-day">
                  {isWeek && (
                    <button
                      type="button"
                      className={isToday ? "calendar-day-label today" : "calendar-day-label"}
                      onClick={() => onSelectDay(day)}
                      aria-label={`Open ${day.toLocaleDateString([], {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                      })}`}
                    >
                      <span>{day.toLocaleDateString([], { weekday: "short" })}</span>
                      <strong>{day.getDate()}</strong>
                    </button>
                  )}
                  {deadlines.map((task) => (
                    <DeadlineChip key={task.id} task={task} now={now} />
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="day-timeline-grid" style={{ height: HOURS.length * HOUR_HEIGHT }}>
        {HOURS.map((hour) => (
          <div
            key={hour}
            className="day-timeline-hour"
            style={{ top: hour * HOUR_HEIGHT, height: HOUR_HEIGHT }}
          >
            <span className="day-timeline-hour-label">
              {hour === 0 ? "" : formatHour(hour)}
            </span>
          </div>
        ))}

        {/* Computer activity, in the day view only */}
        {activitySpans && (
          <div className="day-timeline-activity" aria-label="Computer activity">
            {clipToDay(activitySpans, firstDay).map((span) => (
              <button
                key={span.start}
                type="button"
                className="day-timeline-activity-span"
                style={{
                  top: offsetFor(span.clippedStart, firstDay),
                  // A span still being recorded stays at least 2px tall
                  height: Math.max(
                    offsetFor(span.clippedEnd, firstDay) - offsetFor(span.clippedStart, firstDay),
                    2
                  ),
                }}
                title={`Active ${formatTime(span.start)} – ${formatTime(span.end)}. Click to track this time.`}
                aria-label={`Active ${formatTime(span.start)} to ${formatTime(span.end)}. Track this time.`}
                onClick={() =>
                  onNewBlock(
                    Math.max(roundTo(span.start, 5), firstDay),
                    Math.max(roundTo(span.end, 5), roundTo(span.start, 5) + 5 * MINUTE)
                  )
                }
              />
            ))}
          </div>
        )}

        <div className="day-timeline-columns">
          {days.map((day) => {
            const dayStart = day.getTime()
            // A new entry isn't drawn until it's saved; an invisible
            // anchor marks its slot for the popover to point at
            const draft = clipToDay(
              blocks.filter((event) => event.id === DRAFT_ID),
              dayStart
            )[0]
            const events = layOutColumns(
              clipToDay(
                blocks.filter((event) => event.id !== DRAFT_ID),
                dayStart
              ).map((event) => ({
                ...event,
                // Lay out by the part on this day
                start: event.clippedStart,
                end: event.clippedEnd,
                originalStart: event.start,
                originalEnd: event.end,
              }))
            ).map((event) => ({
              ...event,
              start: event.originalStart,
              end: event.originalEnd,
              top: offsetFor(event.clippedStart, dayStart),
              height: Math.max(
                offsetFor(event.clippedEnd, dayStart) - offsetFor(event.clippedStart, dayStart),
                18
              ),
            }))
            const showNow = now >= dayStart && now < endOfDay(dayStart)

            return (
              // Dragging or clicking empty space in a column starts a new entry
              <div
                key={dayStart}
                className={drag?.dayStart === dayStart ? "day-timeline-events dragging" : "day-timeline-events"}
                onPointerDown={(event) => onPointerDown(event, dayStart)}
                onPointerMove={onPointerMove}
                onPointerUp={() => finishDrag(false)}
                onPointerCancel={() => finishDrag(true)}
                onClick={(event) => onColumnClick(event, dayStart)}
              >
                {draft && !drag && (
                  <DraftBlock
                    anchorId={DRAFT_ID}
                    start={draft.clippedStart}
                    end={draft.clippedEnd}
                    dayStart={dayStart}
                    label={draft.title || "New entry"}
                  />
                )}

                {drag?.dayStart === dayStart && (() => {
                  const range = drag.moved
                    ? dragRange(drag)
                    : { start: drag.anchor, end: drag.anchor + SNAP_MINUTES }
                  return (
                    <DraftBlock
                      start={dayStart + range.start * MINUTE}
                      end={dayStart + range.end * MINUTE}
                      dayStart={dayStart}
                      label="New entry"
                    />
                  )
                })()}

                {events.map((event) => (
                  <GridEvent
                    key={event.id}
                    event={event}
                    selected={editingId === event.id}
                    onOpen={onOpenBlock}
                  />
                ))}

                {showNow && (
                  <div
                    className="day-timeline-now"
                    style={{ top: offsetFor(now, dayStart) }}
                    aria-label={`Current time ${formatTime(now)}`}
                  />
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export default TimeGrid
