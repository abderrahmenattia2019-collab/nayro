/**
 * NAYRO Smart Daily Planner — deterministic core.
 *
 * Pure functions only (no Node imports): the server calls this module for the
 * planner endpoints and the rule-based assistant, and the browser imports the
 * validation helpers to show conflicts while editing a preview. No external
 * AI service is involved anywhere.
 *
 * Design rules:
 * - Everything comes from the caller's own tasks and calendar events. Tasks,
 *   events, deadlines and durations are never invented; a missing duration is
 *   scheduled with a clearly flagged 30-minute estimate.
 * - Existing calendar events are never modified or deleted by this module.
 * - Calendar entries created by the planner are marked `source: 'planner'`
 *   and linked to their task with `taskId`; only those can be removed, and only
 *   when the caller explicitly lists them.
 */

export const DEFAULT_WINDOW = { start: 8 * 60, end: 20 * 60 } // 08:00 → 20:00
export const DEFAULT_EVENT_DURATION = 60
export const DEFAULT_TASK_DURATION = 30
export const MIN_TASK_DURATION = 10
export const MAX_TASK_DURATION = 480
export const BREAK_AFTER_MINUTES = 90
export const BREAK_MINUTES = 15
export const SLOT_STEP_MINUTES = 5

const MAX_TASKS = 300
const MAX_EVENTS = 300
const MAX_ENTRIES = 100

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 }
const PRIORITY_LABELS = { high: 'عالية', medium: 'متوسطة', low: 'ضعيفة' }
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

const clip = (value, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export function isValidIso(value) {
  if (!ISO_RE.test(String(value || ''))) return false
  const [y, m, d] = String(value).split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

export function timeToMinutes(time) {
  if (!TIME_RE.test(String(time ?? ''))) return null
  const [h, m] = String(time).split(':').map(Number)
  return h * 60 + m
}

export function minutesToTime(minutes) {
  const safe = Math.max(0, Math.min(1439 + 1, Math.round(Number(minutes) || 0)))
  const h = Math.floor(safe / 60)
  const m = safe % 60
  return `${String(Math.min(23, h)).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

const toGrid = (minutes, step = SLOT_STEP_MINUTES) =>
  Math.ceil(Number(minutes) / step) * step

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd

const minutesBetween = (fromIso, toIso) =>
  Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS)

const addDaysIso = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + days))
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${mm}-${dd}`
}

const utcTodayIso = () => new Date().toISOString().slice(0, 10)

export const isPlannerEvent = (event) =>
  Boolean(event) && event.source === 'planner' && typeof event.taskId === 'string' && event.taskId.length > 0

function parseWindow(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  let start = DEFAULT_WINDOW.start
  let end = DEFAULT_WINDOW.end

  if (typeof source.start === 'number' && Number.isFinite(source.start)) start = Math.round(source.start)
  else if (typeof source.start === 'string') {
    const parsed = timeToMinutes(source.start)
    if (parsed !== null) start = parsed
  }
  if (typeof source.end === 'number' && Number.isFinite(source.end)) end = Math.round(source.end)
  else if (typeof source.end === 'string') {
    const parsed = timeToMinutes(source.end)
    if (parsed !== null) end = parsed
  }

  start = Math.max(0, Math.min(React_NOOP_MINUTES, start))
  end = Math.max(0, Math.min(24 * 60, end))
  if (end - start < 60) {
    start = DEFAULT_WINDOW.start
    end = DEFAULT_WINDOW.end
  }
  return { start, end }
}

const React_NOOP_MINUTES = 24 * 60 - 60 // latest allowed window start (23:00)

function sanitizeDuration(raw, { fallback = null } = {}) {
  if (raw === null || raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < MIN_TASK_DURATION || rounded > MAX_TASK_DURATION) return fallback
  return rounded
}

/**
 * Normalises the browser's snapshot. Only the caller's own records are
 * accepted; unknown fields are dropped and limits keep payloads bounded.
 */
export function sanitizePlannerData(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const today = isValidIso(source.today) ? String(source.today) : utcTodayIso()

  const tasks = (Array.isArray(source.tasks) ? source.tasks : [])
    .slice(0, MAX_TASKS)
    .map((task, index) => ({
      id: clip(task?.id, 60) || `t-${index}`,
      title: clip(task?.title, 160),
      priority: ['high', 'medium', 'low'].includes(task?.priority) ? task.priority : 'medium',
      due: isValidIso(task?.due) ? String(task.due) : '',
      time: TIME_RE.test(String(task?.time ?? '')) ? String(task.time) : '',
      category: clip(task?.category, 40),
      done: Boolean(task?.done),
      duration: sanitizeDuration(task?.duration),
      index,
    }))
    .filter((task) => task.title)

  const events = (Array.isArray(source.events) ? source.events : [])
    .slice(0, MAX_EVENTS)
    .map((event, index) => {
      const time = TIME_RE.test(String(event?.time ?? '')) ? String(event.time) : ''
      let duration = sanitizeDuration(event?.duration)
      if (duration === null) {
        const endMinutes = time ? timeToMinutes(event?.endTime) : null
        const startMinutes = time ? timeToMinutes(time) : null
        if (startMinutes !== null && endMinutes !== null && endMinutes > startMinutes) {
          duration = sanitizeDuration(endMinutes - startMinutes)
        }
      }
      return {
        id: clip(event?.id, 60) || `e-${index}`,
        title: clip(event?.title, 160),
        date: isValidIso(event?.date) ? String(event.date) : '',
        time,
        place: clip(event?.place, 120),
        type: clip(event?.type, 20),
        source: event?.source === 'planner' && clip(event?.taskId, 60) ? 'planner' : 'calendar',
        taskId: clip(event?.taskId, 60),
        duration,
        index,
      }
    })
    .filter((event) => event.title && event.date)

  const nowRaw = source.nowMinutes
  const nowMinutes =
    nowRaw === null || nowRaw === undefined || nowRaw === ''
      ? null
      : Number.isFinite(Number(nowRaw))
        ? Math.max(0, Math.min(24 * 60, Math.round(Number(nowRaw))))
        : null

  return {
    today,
    nowMinutes,
    tasks,
    events,
    window: parseWindow(source.window),
  }
}

function taskOverdue(task, today) {
  return Boolean(task.due) && task.due < today && !task.done
}

function priorityLabel(priority) {
  return PRIORITY_LABELS[priority] || PRIORITY_LABELS.medium
}

/** Duration used for a calendar event, in minutes. */
function eventDuration(event) {
  if (event.duration !== null && event.duration !== undefined) return event.duration
  return DEFAULT_EVENT_DURATION
}

function eventInterval(event) {
  const start = timeToMinutes(event.time)
  if (start === null) return null
  return { start, end: Math.min(24 * 60, start + eventDuration(event)) }
}

function mergeIntervals(intervals) {
  const sorted = intervals
    .filter((item) => item && item.end > item.start)
    .map((item) => ({ start: item.start, end: item.end, meta: item.meta }))
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const item of sorted) {
    const last = merged[merged.length - 1]
    if (last && item.start <= last.end) {
      last.end = Math.max(last.end, item.end)
      if (item.meta && !last.meta) last.meta = item.meta
    } else {
      merged.push({ ...item })
    }
  }
  return merged
}

function subtractIntervals(rangeStart, rangeEnd, busy) {
  const free = []
  let cursor = rangeStart
  for (const block of busy) {
    if (block.end <= cursor) continue
    if (block.start >= rangeEnd) break
    if (block.start > cursor) free.push({ start: cursor, end: Math.min(block.start, rangeEnd) })
    cursor = Math.max(cursor, block.end)
    if (cursor >= rangeEnd) break
  }
  if (cursor < rangeEnd) free.push({ start: cursor, end: rangeEnd })
  return free.filter((gap) => gap.end > gap.start)
}

const intervalList = (gaps) =>
  gaps.map((gap) => ({
    start: gap.start,
    end: gap.end,
    time: minutesToTime(gap.start),
    endTime: minutesToTime(gap.end),
    minutes: gap.end - gap.start,
  }))

const totalMinutes = (gaps) => gaps.reduce((sum, gap) => sum + (gap.end - gap.start), 0)

function formatRange(startMinutes, endMinutes) {
  return `${minutesToTime(startMinutes)}–${minutesToTime(endMinutes)}`
}

/* ------------------------------------------------------------------ *
 * Planner entries (calendar events created by the planner)
 * ------------------------------------------------------------------ */

/**
 * Classifies planner-owned events on a date: which are still valid schedules
 * for their task, and which went stale because the task or calendar changed.
 */
function classifyPlannerEntries(snapshot, date, regularTimedIntervals) {
  const plannerEvents = snapshot.events
    .filter((event) => event.date === date && isPlannerEvent(event))
    .map((event) => ({ event, interval: eventInterval(event) }))
    .sort((a, b) => {
      const aStart = a.interval ? a.interval.start : Infinity
      const bStart = b.interval ? b.interval.start : Infinity
      return aStart - bStart || a.event.index - b.event.index || a.event.id.localeCompare(b.event.id)
    })

  const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const valid = []
  const stale = []
  const seenTaskIds = new Set()

  for (const item of plannerEvents) {
    const { event, interval } = item
    const task = tasksById.get(event.taskId)
    let reason = null

    if (!interval) reason = 'invalid_time'
    else if (!task) reason = 'task_deleted'
    else if (task.done) reason = 'task_completed'
    else if (task.due && task.due > date) reason = 'task_moved'
    else if (seenTaskIds.has(event.taskId)) reason = 'duplicate'
    else if (
      regularTimedIntervals.some((regular) =>
        overlaps(interval.start, interval.end, regular.start, regular.end),
      )
    ) {
      reason = 'conflict_event'
    } else if (
      valid.some((entry) => overlaps(interval.start, interval.end, entry.start, entry.end))
    ) {
      reason = 'conflict_entry'
    }

    if (reason) {
      stale.push({
        eventId: event.id,
        taskId: event.taskId,
        title: task?.title || event.title,
        eventTitle: event.title,
        start: interval?.start ?? null,
        end: interval?.end ?? null,
        time: event.time,
        endTime: interval ? minutesToTime(interval.end) : '',
        duration: interval ? interval.end - interval.start : 0,
        reason,
      })
    } else {
      seenTaskIds.add(event.taskId)
      valid.push({
        eventId: event.id,
        taskId: event.taskId,
        title: task.title,
        priority: task.priority,
        overdue: taskOverdue(task, snapshot.today),
        due: task.due,
        start: interval.start,
        end: interval.end,
        time: minutesToTime(interval.start),
        endTime: minutesToTime(interval.end),
        duration: interval.end - interval.start,
        date,
      })
    }
  }

  return { valid, stale }
}

const STALE_REASON_LABELS = {
  invalid_time: 'التوقيت المسجّل موش صحيح',
  task_deleted: 'المهمة المرتبطة تحيّدت',
  task_completed: 'المهمة المرتبطة تكمّلت',
  task_moved: 'المهمة تبدّل آخر أجلها',
  duplicate: 'فمّا حصة مكرّرة لنفس المهمة',
  conflict_event: 'يتعارض مع موعد جديد في الأجندة',
  conflict_entry: 'يتعارض مع حصة أخرى في البرنامج',
}

/* ------------------------------------------------------------------ *
 * Generation
 * ------------------------------------------------------------------ */

function candidateComparator(a, b) {
  const aOverdue = a.overdue ? 0 : 1
  const bOverdue = b.overdue ? 0 : 1
  return (
    PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
    aOverdue - bOverdue ||
    String(a.task.due || '9999-12-31').localeCompare(String(b.task.due || '9999-12-31')) ||
    String(a.task.time || '99:99').localeCompare(String(b.task.time || '99:99')) ||
    a.task.index - b.task.index ||
    a.task.title.localeCompare(b.task.title)
  )
}

function findEarliestSlot({ from, duration, busy, windowEnd, latestEnd = windowEnd }) {
  let cursor = from
  const limit = Math.min(windowEnd, latestEnd)
  let guard = 0
  while (cursor + duration <= limit && guard < 500) {
    guard += 1
    const blocker = busy.find((block) => overlaps(cursor, cursor + duration, block.start, block.end))
    if (!blocker) return cursor
    cursor = Math.max(cursor + 1, blocker.end)
  }
  return null
}

/**
 * Builds a deterministic daily schedule suggestion.
 *
 * @param {object} raw snapshot `{ tasks, events, today, nowMinutes, window, date }`
 * @returns {object} full plan with proposal, unscheduled, free time, conflicts
 */
export function generatePlan(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const snapshot = sanitizePlannerData(input)
  const date = isValidIso(input.date) ? input.date : snapshot.today
  const { window } = snapshot
  const today = snapshot.today

  // ---- existing timed calendar events on the target date ----------------
  const allDayEvents = snapshot.events.filter((event) => event.date === date)
  const untimedEvents = []
  const regularTimed = []
  for (const event of allDayEvents) {
    if (isPlannerEvent(event)) continue
    const interval = eventInterval(event)
    if (!interval) {
      untimedEvents.push({ eventId: event.id, title: event.title })
      continue
    }
    regularTimed.push({
      eventId: event.id,
      title: event.title,
      start: interval.start,
      end: interval.end,
      rawStart: interval.start,
      rawEnd: interval.end,
    })
  }

  // ---- planner-owned entries: valid schedule vs stale -------------------
  const regularForOverlap = regularTimed.map((item) => ({ start: item.start, end: item.end }))
  const { valid: scheduledExisting, stale: staleEntries } = classifyPlannerEntries(
    { ...snapshot, today },
    date,
    regularForOverlap,
  )

  // ---- conflicts / warnings --------------------------------------------
  const conflicts = []
  const warnings = []

  for (let i = 0; i < regularTimed.length; i += 1) {
    for (let j = i + 1; j < regularTimed.length; j += 1) {
      const a = regularTimed[i]
      const b = regularTimed[j]
      if (overlaps(a.start, a.end, b.start, b.end)) {
        const start = Math.max(a.start, b.start)
        const end = Math.min(a.end, b.end)
        conflicts.push({
          kind: 'event_overlap',
          eventIds: [a.eventId, b.eventId],
          range: { start, end, time: minutesToTime(start), endTime: minutesToTime(end) },
          message: `تعارض في الأجندة: «${a.title}» و«${b.title}» متغشّيين على نفس الوقت (${formatRange(start, end)}).`,
        })
      }
    }
  }

  for (const entry of staleEntries) {
    conflicts.push({
      kind: 'stale_entry',
      eventId: entry.eventId,
      taskId: entry.taskId,
      reason: entry.reason,
      message: `الحصة المحفوظة متاع «${entry.title}»${entry.time ? ` (${entry.time})` : ''} ما ولّاتش صالحة: ${
        STALE_REASON_LABELS[entry.reason] || 'بدّل شنوة في المعطيات'
      }.`,
    })
  }

  for (const event of untimedEvents) {
    warnings.push(
      `الموعد «${event.title}» بلا توقيت مسجّل — ما نجمناش نحسبوه في الوقت المحجوز.`,
    )
  }

  // ---- effective working window ---------------------------------------
  const effectiveStart =
    date === today && snapshot.nowMinutes !== null
      ? Math.min(window.end, Math.max(window.start, toGrid(snapshot.nowMinutes)))
      : window.start
  const dayOver = effectiveStart >= window.end

  // ---- existing busy time (regular events + valid planner entries) -----
  const existingBusy = mergeIntervals([
    ...regularTimed.map((item) => ({ start: item.start, end: item.end })),
    ...scheduledExisting.map((entry) => ({ start: entry.start, end: entry.end })),
  ])
  const freeBeforePlan = subtractIntervals(effectiveStart, window.end, existingBusy)

  // ---- candidates: pending tasks due today / overdue / undated ---------
  const validScheduledTaskIds = new Set(scheduledExisting.map((entry) => entry.taskId))
  const overdueTasks = snapshot.tasks
    .filter((task) => taskOverdue(task, today))
    .map((task) => ({
      taskId: task.id,
      title: task.title,
      priority: task.priority,
      due: task.due,
      daysLate: Math.max(1, minutesBetween(task.due, today)),
      time: task.time,
    }))

  const candidates = []
  for (const task of snapshot.tasks) {
    if (task.done) continue
    if (validScheduledTaskIds.has(task.id)) continue
    const isDue = Boolean(task.due) && task.due <= date
    const hasNoDue = !task.due
    if (!isDue && !hasNoDue) continue
    candidates.push({
      task,
      overdue: Boolean(task.due) && task.due < date,
      noDue: hasNoDue,
      duration: task.duration ?? DEFAULT_TASK_DURATION,
      durationEstimated: task.duration === null,
    })
  }
  candidates.sort(candidateComparator)

  if (candidates.some((candidate) => candidate.noDue)) {
    const undated = candidates.filter((candidate) => candidate.noDue)
    warnings.push(
      `فمّا ${undated.length} مهمة بلا آخر أجل مسجّل — رتّبناهم حسب الأولوية بلا ما نخترعولهم تاريخ.`,
    )
  }
  const estimatedDurations = candidates.filter((candidate) => candidate.durationEstimated).length
  if (estimatedDurations > 0) {
    warnings.push(
      `فمّا ${estimatedDurations} مهمة بلا مدة تقديرية — حسبنا لكل واحدة ${DEFAULT_TASK_DURATION} دقيقة (تقدير).`,
    )
  }
  if (overdueTasks.length > 0) {
    warnings.push(`فمّا ${overdueTasks.length} مهمة متأخرة (آخر أجلها فات) — أولوية للحاق بها.`)
  }
  if (dayOver && date === today) {
    warnings.push('وقت النهار وفى على البرنامج — ما فماش وقت متبقّي اليوم لتخطيط مهام جديدة.')
  }

  // ---- placement ------------------------------------------------------
  const proposal = []
  const unscheduled = []
  const breaks = []
  let busy = mergeIntervals(
    existingBusy
      .filter((block) => block.end > effectiveStart)
      .map((block) => ({ start: Math.max(block.start, effectiveStart), end: block.end })),
  )
  let cursor = effectiveStart
  let focusMinutes = 0
  let placedMinutes = 0

  for (const candidate of candidates) {
    const { task, duration, durationEstimated, overdue, noDue } = candidate
    if (dayOver) {
      unscheduled.push({
        taskId: task.id,
        title: task.title,
        priority: task.priority,
        overdue,
        due: task.due,
        duration,
        durationEstimated,
        reason: 'day_over',
      })
      continue
    }
    if (duration > window.end - effectiveStart) {
      unscheduled.push({
        taskId: task.id,
        title: task.title,
        priority: task.priority,
        overdue,
        due: task.due,
        duration,
        durationEstimated,
        reason: 'too_long',
      })
      continue
    }

    const deadlineMinutes =
      !overdue && task.due === date && task.time ? timeToMinutes(task.time) : null

    let slot = null
    let pastDeadline = false
    if (deadlineMinutes !== null) {
      slot = findEarliestSlot({
        from: cursor,
        duration,
        busy,
        windowEnd: window.end,
        latestEnd: deadlineMinutes,
      })
    }
    if (slot === null) {
      slot = findEarliestSlot({ from: cursor, duration, busy, windowEnd: window.end })
      if (slot !== null && deadlineMinutes !== null && slot + duration > deadlineMinutes) {
        pastDeadline = true
      }
    }

    if (slot === null) {
      unscheduled.push({
        taskId: task.id,
        title: task.title,
        priority: task.priority,
        overdue,
        due: task.due,
        duration,
        durationEstimated,
        reason: 'no_time',
      })
      continue
    }

    // Break before a task once ~90 minutes of continuous work piled up, when
    // the window still has room for a 15-minute break plus the task.
    if (focusMinutes >= BREAK_AFTER_MINUTES) {
      const breakFrom = cursor
      const breakSlot = findEarliestSlot({
        from: breakFrom,
        duration: BREAK_MINUTES,
        busy,
        windowEnd: window.end,
      })
      if (breakSlot !== null) {
        const afterBreak = breakSlot + BREAK_MINUTES
        const shifted = findEarliestSlot({
          from: afterBreak,
          duration,
          busy,
          windowEnd: window.end,
          latestEnd: slot + duration > deadlineMinutes ? window.end : deadlineMinutes ?? window.end,
        })
        if (shifted !== null && (deadlineMinutes === null || shifted + duration <= deadlineMinutes)) {
          breaks.push({
            start: breakSlot,
            end: afterBreak,
            time: minutesToTime(breakSlot),
            endTime: minutesToTime(afterBreak),
            minutes: BREAK_MINUTES,
            afterTask: proposal[proposal.length - 1]?.title || null,
          })
          slot = shifted
          pastDeadline = false
          focusMinutes = 0
        }
      }
    }

    // A free gap of 15 minutes or more already rest the focus timer.
    if (slot - cursor >= BREAK_MINUTES) focusMinutes = 0

    const start = slot
    const end = slot + duration
    proposal.push({
      taskId: task.id,
      title: task.title,
      priority: task.priority,
      priorityLabel: priorityLabel(task.priority),
      overdue,
      due: task.due,
      noDue,
      duration,
      durationEstimated,
      start,
      end,
      time: minutesToTime(start),
      endTime: minutesToTime(end),
      deadlineMinutes,
      pastDeadline,
    })

    if (pastDeadline) {
      conflicts.push({
        kind: 'past_deadline',
        taskId: task.id,
        range: { start, end, time: minutesToTime(start), endTime: minutesToTime(end) },
        message: `المهمة «${task.title}» آخر أجلها ${minutesToTime(deadlineMinutes)} — ما لقياش بلاصة قبل الوقت هذا، فتبرمجت بعده (${formatRange(
          start,
          end,
        )}).`,
      })
    }

    busy = mergeIntervals([...busy, { start, end }])
    cursor = end
    focusMinutes += duration
    placedMinutes += duration
  }

  // ---- free time after the proposed plan -------------------------------
  const freeIntervalsRaw = subtractIntervals(
    effectiveStart,
    window.end,
    mergeIntervals([
      ...existingBusy.filter((block) => block.end > effectiveStart),
      ...proposal.map((item) => ({ start: item.start, end: item.end })),
    ]),
  )
  const freeMinutes = totalMinutes(freeIntervalsRaw)
  const breakMinutes = totalMinutes(breaks)
  const existingPlannedMinutes = scheduledExisting.reduce((sum, entry) => sum + (entry.end - entry.start), 0)
  const availableMinutes = totalMinutes(freeBeforePlan)

  return {
    ok: true,
    date,
    today,
    window: {
      start: window.start,
      end: window.end,
      time: minutesToTime(window.start),
      endTime: minutesToTime(window.end),
    },
    effectiveStartMinutes: effectiveStart,
    effectiveStartTime: minutesToTime(effectiveStart),
    nowMinutes: snapshot.nowMinutes,
    overdue: overdueTasks,
    scheduledExisting,
    staleEntries,
    proposal,
    unscheduled,
    breaks,
    freeBeforePlan: intervalList(freeBeforePlan),
    freeIntervals: intervalList(freeIntervalsRaw),
    busyIntervals: intervalList(
      mergeIntervals([
        ...regularTimed.map((item) => ({ start: item.start, end: item.end })),
        ...scheduledExisting.map((entry) => ({ start: entry.start, end: entry.end })),
      ]).filter((block) => block.end > effectiveStart && block.start < window.end),
    ),
    calendarEvents: regularTimed
      .map((item) => ({
        eventId: item.eventId,
        title: item.title,
        start: item.start,
        end: item.end,
        time: minutesToTime(item.start),
        endTime: minutesToTime(item.end),
      }))
      .sort((a, b) => a.start - b.start),
    untimedEvents,
    conflicts,
    warnings,
    totals: {
      windowMinutes: window.end - window.start,
      effectiveMinutes: Math.max(0, window.end - effectiveStart),
      availableMinutes,
      plannedMinutes: placedMinutes,
      scheduledExistingMinutes: existingPlannedMinutes,
      breakMinutes,
      freeMinutes,
    },
  }
}

/* ------------------------------------------------------------------ *
 * Reschedule proposal (automatic change detection)
 * ------------------------------------------------------------------ */

function planFromSnapshot(raw) {
  const snapshot = sanitizePlannerData(raw)
  const date = isValidIso(raw?.date) ? raw.date : snapshot.today
  const window = snapshot.window
  return { snapshot, date, window }
}

/**
 * Compares the saved planner entries with the current tasks/events and
 * proposes the changes needed. Nothing is applied here — the caller shows the
 * changes and applies them only after confirmation.
 */
export function rescheduleProposal(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const { snapshot, date } = planFromSnapshot(input)
  const base = generatePlan({ ...input, ...snapshot, date })
  const stale = base.staleEntries

  const staleIds = new Set(stale.map((entry) => entry.eventId))
  const cleanedEvents = snapshot.events.filter((event) => !staleIds.has(event.id))
  const plan = generatePlan({
    ...input,
    tasks: snapshot.tasks,
    events: cleanedEvents,
    today: snapshot.today,
    nowMinutes: snapshot.nowMinutes,
    window: snapshot.window,
    date,
  })

  const proposalByTask = new Map(plan.proposal.map((item) => [item.taskId, item]))
  const movedTaskIds = new Set()
  const changes = []

  for (const entry of stale) {
    const next = proposalByTask.get(entry.taskId)
    const reasonLabel = STALE_REASON_LABELS[entry.reason] || 'المعطيات تبدّلت'
    if (next && ['conflict_event', 'conflict_entry', 'invalid_time'].includes(entry.reason)) {
      movedTaskIds.add(entry.taskId)
      changes.push({
        kind: 'move',
        eventId: entry.eventId,
        taskId: entry.taskId,
        title: entry.title,
        reason: entry.reason,
        message: `«${entry.title}»: نبدّلو الحصة من ${entry.time}${
          entry.endTime ? `–${entry.endTime}` : ''
        } لـ ${next.time}–${next.endTime} (${reasonLabel}).`,
        from: {
          eventId: entry.eventId,
          start: entry.start,
          end: entry.end,
          time: entry.time,
          endTime: entry.endTime,
        },
        to: {
          start: next.start,
          end: next.end,
          time: next.time,
          endTime: next.endTime,
          duration: next.duration,
        },
      })
    } else {
      changes.push({
        kind: 'remove',
        eventId: entry.eventId,
        taskId: entry.taskId,
        title: entry.title,
        reason: entry.reason,
        message: `«${entry.title}»: نحيّدو الحصة من ${entry.time || 'الأجندة'} (${reasonLabel}).`,
      })
    }
  }

  for (const item of plan.proposal) {
    if (movedTaskIds.has(item.taskId)) continue
    changes.push({
      kind: 'add',
      taskId: item.taskId,
      title: item.title,
      message: `«${item.title}»: نزيدو حصة جديدة ${item.time}–${item.endTime} (${priorityLabel(item.priority)}).`,
      to: {
        start: item.start,
        end: item.end,
        time: item.time,
        endTime: item.endTime,
        duration: item.duration,
      },
    })
  }

  const counts = {
    remove: changes.filter((change) => change.kind === 'remove').length,
    move: changes.filter((change) => change.kind === 'move').length,
    add: changes.filter((change) => change.kind === 'add').length,
  }

  return {
    ok: true,
    date,
    hasChanges: changes.length > 0,
    changes,
    counts,
    removeEventIds: stale.map((entry) => entry.eventId),
    entries: plan.proposal.map((item) => ({
      taskId: item.taskId,
      start: item.time,
      duration: item.duration,
    })),
    plan,
  }
}

/* ------------------------------------------------------------------ *
 * Apply validation (authoritative on the server, reused by the preview)
 * ------------------------------------------------------------------ */

function stableHash(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function plannerEventId(date, taskId, startMinutes, taken) {
  const base = `pe-${date.replace(/-/g, '')}-${stableHash(`${taskId}|${startMinutes}`)}`
  let id = base
  let n = 1
  while (taken.has(id)) {
    n += 1
    id = `${base}-${n}`
  }
  taken.add(id)
  return id
}

/**
 * Validates a schedule approval before it touches the calendar.
 *
 * - Only tasks from the caller's snapshot can be scheduled.
 * - Existing events are never overwritten: an entry overlapping a regular
 *   calendar event is rejected, never adjusted silently.
 * - Duplicate scheduling (same task twice on a date, or a task that already
 *   has a planner entry that is not being replaced) is rejected.
 * - Only planner-owned event ids can be removed; requests to remove regular
 *   calendar events are rejected and those events are left untouched.
 */
export function validateApply(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const snapshot = sanitizePlannerData(input)
  const date = isValidIso(input.date) ? input.date : snapshot.today
  const rawEntries = Array.isArray(input.entries) ? input.entries.slice(0, MAX_ENTRIES) : []
  const rawRemoveIds = Array.isArray(input.removeEventIds)
    ? [...new Set(input.removeEventIds.filter((id) => typeof id === 'string' && id))].slice(0, MAX_ENTRIES)
    : []

  const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const eventsOnDate = snapshot.events.filter((event) => event.date === date)
  const eventsById = new Map(eventsOnDate.map((event) => [event.id, event]))

  // ---- removals: planner-owned entries only -----------------------------
  const removedEventIds = []
  const rejectedRemovals = []
  for (const id of rawRemoveIds) {
    const event = eventsById.get(id)
    if (!event) {
      rejectedRemovals.push({ eventId: id, code: 'event_not_found', message: `ما لقيناش الموعد ${id}.` })
    } else if (!isPlannerEvent(event)) {
      rejectedRemovals.push({
        eventId: id,
        code: 'not_planner_event',
        message: `الموعد «${event.title}» موش حصة برنامج — ما نمسّوهش.`,
      })
    } else {
      removedEventIds.push(id)
    }
  }
  const removalSet = new Set(removedEventIds)

  // ---- what the calendar already holds after approved removals ----------
  const remainingEvents = eventsOnDate.filter((event) => !removalSet.has(event.id))
  const untimedWarnings = []
  const busy = []
  const existingPlannerTaskIds = new Set()
  const regularEventList = []

  for (const event of remainingEvents) {
    if (isPlannerEvent(event)) {
      existingPlannerTaskIds.add(event.taskId)
      const interval = eventInterval(event)
      if (interval) busy.push({ ...interval, eventId: event.id, title: event.title, kind: 'planner' })
      continue
    }
    const interval = eventInterval(event)
    if (!interval) {
      untimedWarnings.push(`الموعد «${event.title}» بلا توقيت — ما حسبناهش في التعارض.`)
      continue
    }
    regularEventList.push({ event, interval })
    busy.push({ ...interval, eventId: event.id, title: event.title, kind: 'event' })
  }

  const tasksAlreadyScheduled = new Set(existingPlannerTaskIds)

  // ---- entries ----------------------------------------------------------
  const accepted = []
  const rejected = []
  const acceptedTaskIds = new Set()
  const acceptedIntervals = []
  const takenIds = new Set(snapshot.events.map((event) => event.id))

  rawEntries.forEach((rawEntry, index) => {
    const taskId = clip(rawEntry?.taskId, 60)
    const task = tasksById.get(taskId)
    const title = task?.title || clip(rawEntry?.title, 160) || taskId

    const startMinutes =
      rawEntry?.startMinutes !== undefined && rawEntry?.startMinutes !== null && rawEntry?.startMinutes !== ''
        ? Math.round(Number(rawEntry.startMinutes))
        : timeToMinutes(rawEntry?.start)
    const startValid = Number.isFinite(startMinutes) && startMinutes >= 0 && startMinutes < 24 * 60

    let duration
    let durationEstimated = false
    if (rawEntry?.duration === undefined || rawEntry?.duration === null || rawEntry?.duration === '') {
      duration = task?.duration ?? DEFAULT_TASK_DURATION
      durationEstimated = task?.duration === null
    } else {
      const value = Math.round(Number(rawEntry.duration))
      if (!Number.isFinite(value) || value < MIN_TASK_DURATION || value > MAX_TASK_DURATION) {
        rejected.push({
          index,
          taskId,
          title,
          code: 'invalid_duration',
          message: `المدة متاع «${title}» لازم بين ${MIN_TASK_DURATION} و ${MAX_TASK_DURATION} دقيقة.`,
        })
        return
      }
      duration = value
      durationEstimated = false
    }

    const reject = (code, message) => rejected.push({ index, taskId, title, code, message })

    if (!startValid) return reject('invalid_time', `التوقيت متاع «${title}» موش صحيح.`)
    const endMinutes = startMinutes + duration
    if (endMinutes > 24 * 60) {
      return reject('invalid_time', `الحصة متاع «${title}» تكمّل بعد منتصف الليل.`)
    }
    if (!task) return reject('task_not_found', `المهمة «${title}» ما موجودةش في معطياتك.`)
    if (task.done) return reject('task_done', `المهمة «${title}» مكمّلة — ما نبرمجوهاش.`)
    if (task.due && task.due > date) {
      return reject('task_not_due', `المهمة «${title}» آخر أجلها ${task.due} — موش لنهار ${date}.`)
    }
    if (acceptedTaskIds.has(task.id) || tasksAlreadyScheduled.has(task.id)) {
      return reject('already_scheduled', `المهمة «${task.title}» عندها حصة في البرنامج لنفس النهار — ما نزيدوهاش مرّة أخرى.`)
    }

    const eventClash = regularEventList.find(({ interval }) =>
      overlaps(startMinutes, endMinutes, interval.start, interval.end),
    )
    if (eventClash) {
      return reject(
        'conflict_event',
        `الحصة متاع «${task.title}» (${formatRange(startMinutes, endMinutes)}) تتعارض مع الموعد «${eventClash.event.title}» (${formatRange(
          eventClash.interval.start,
          eventClash.interval.end,
        )}).`,
      )
    }
    const otherBusy = busy.find((block) =>
      overlaps(startMinutes, endMinutes, block.start, block.end),
    )
    if (otherBusy) {
      return reject(
        'conflict_planner',
        `الحصة متاع «${task.title}» (${formatRange(startMinutes, endMinutes)}) تتعارض مع حصة «${otherBusy.title}» (${formatRange(
          otherBusy.start,
          otherBusy.end,
        )}).`,
      )
    }
    const acceptedClash = acceptedIntervals.find((interval) =>
      overlaps(startMinutes, endMinutes, interval.start, interval.end),
    )
    if (acceptedClash) {
      return reject(
        'conflict_entry',
        `الحصة متاع «${task.title}» تتعارض مع حصة أخرى مقترحة «${acceptedClash.title}».`,
      )
    }

    acceptedTaskIds.add(task.id)
    acceptedIntervals.push({ start: startMinutes, end: endMinutes, title: task.title })
    accepted.push({
      taskId: task.id,
      title: task.title,
      priority: task.priority,
      priorityLabel: priorityLabel(task.priority),
      overdue: taskOverdue(task, snapshot.today),
      due: task.due,
      startMinutes,
      endMinutes,
      start: minutesToTime(startMinutes),
      end: minutesToTime(endMinutes),
      time: minutesToTime(startMinutes),
      endTime: minutesToTime(endMinutes),
      duration,
      durationEstimated,
    })
  })

  // ---- calendar events to persist ---------------------------------------
  const events = accepted.map((entry) => ({
    id: plannerEventId(date, entry.taskId, entry.startMinutes, takenIds),
    title: entry.title,
    date,
    time: entry.start,
    endTime: entry.endTime,
    duration: entry.duration,
    place: '',
    type: 'task',
    source: 'planner',
    taskId: entry.taskId,
  }))

  const duplicates = rejected.filter((item) => item.code === 'already_scheduled' || item.code === 'conflict_entry')

  return {
    ok: true,
    date,
    accepted,
    events,
    removedEventIds,
    rejectedRemovals,
    duplicates,
    rejected,
    warnings: untimedWarnings,
  }
}

/**
 * Lightweight draft check for the preview editor: same validation as apply,
 * without needing to build the response. `ok` is false when anything would be
 * rejected (conflict, duplicate, invalid time…).
 */
export function checkDraft(raw) {
  const result = validateApply(raw)
  return {
    ok: result.rejected.length === 0 && result.rejectedRemovals.length === 0,
    rejected: result.rejected,
    rejectedRemovals: result.rejectedRemovals,
    acceptedCount: result.events.length,
    warnings: result.warnings,
  }
}

export { PRIORITY_LABELS, addDaysIso }
