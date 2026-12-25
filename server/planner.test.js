import test from 'node:test'
import assert from 'node:assert/strict'
import { createAppServer } from '../server.js'
import { generatePlan, rescheduleProposal, validateApply, checkDraft } from './planner.js'

const TODAY = '2026-12-07'
const WINDOW_MINUTES = 12 * 60 // 08:00 → 20:00

function makeSnapshot(overrides = {}) {
  return {
    today: TODAY,
    nowMinutes: 8 * 60,
    tasks: [
      { id: 't-high-due', title: 'تقرير عاجل', priority: 'high', due: TODAY, time: '17:00', done: false, duration: 60 },
      { id: 't-med-future', title: 'تحضير عرض', priority: 'medium', due: '2026-12-09', done: false, duration: 30 },
      { id: 't-low-nodue', title: 'ترتيب المكتب', priority: 'low', due: '', done: false },
      { id: 't-overdue', title: 'فاتورة قديمة', priority: 'medium', due: '2026-12-05', done: false, duration: 30 },
      { id: 't-done', title: 'مهمة مكمّلة', priority: 'high', due: TODAY, done: true },
    ],
    events: [
      { id: 'e1', title: 'اجتماع الفريق', date: TODAY, time: '09:30', endTime: '10:30', type: 'work' },
      { id: 'e2', title: 'موعد طبيب', date: TODAY, time: '14:00', type: 'personal' },
    ],
    ...overrides,
  }
}

const entriesFromProposal = (proposal) =>
  proposal.map((item) => ({ taskId: item.taskId, start: item.time, duration: item.duration }))

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd
}

function assertNoOverlap(entries) {
  const sorted = [...entries].sort((a, b) => a.startMinutes - b.startMinutes)
  for (let i = 1; i < sorted.length; i += 1) {
    assert.ok(
      !overlaps(sorted[i - 1].startMinutes, sorted[i - 1].endMinutes, sorted[i].startMinutes, sorted[i].endMinutes),
      `overlapping entries: ${sorted[i - 1].title} / ${sorted[i].title}`,
    )
  }
}

/* ------------------------------------------------------------------ *
 * Scheduling core
 * ------------------------------------------------------------------ */

test('plan prioritises high priority first, then overdue, and never invents tasks', () => {
  const plan = generatePlan(makeSnapshot())
  const ids = plan.proposal.map((item) => item.taskId)
  assert.deepEqual(ids, ['t-high-due', 't-overdue', 't-low-nodue'])
  assert.ok(ids.includes('t-overdue'))
  assert.ok(!ids.includes('t-done'), 'completed tasks are never proposed')
  assert.ok(!ids.includes('t-med-future'), 'future-deadline tasks are not planned for today')
  assert.equal(plan.proposal[0].priority, 'high')
  assert.ok(plan.proposal[0].start >= plan.effectiveStartMinutes)
  assert.ok(plan.proposal.every((item) => item.end <= plan.window.end))
  assert.ok(plan.proposal.every((item) => item.title && item.taskId))
})

test('generated slots stay inside the window, do not overlap each other or calendar events', () => {
  const snapshot = makeSnapshot()
  const plan = generatePlan(snapshot)
  assertNoOverlap(plan.proposal)
  for (const item of plan.proposal) {
    for (const event of plan.calendarEvents) {
      assert.ok(
        !overlaps(item.startMinutes, item.endMinutes, event.start, event.end),
        `${item.title} overlaps calendar event ${event.title}`,
      )
    }
  }
  // Fixed calendar events stay listed separately from suggestions
  assert.deepEqual(plan.calendarEvents.map((event) => event.title).sort(), ['اجتماع الفريق', 'موعد طبيب'])
  assert.deepEqual(plan.scheduledExisting, [])
})

test('available time accounts for the day window, elapsed time and fixed events', () => {
  const morning = generatePlan(makeSnapshot())
  assert.equal(morning.totals.windowMinutes, WINDOW_MINUTES)
  assert.equal(morning.totals.effectiveMinutes, WINDOW_MINUTES)
  // 12h window − 60min اجتماع الفريق − 60min (default duration) موعد طبيب
  assert.equal(morning.totals.availableMinutes, WINDOW_MINUTES - 120)
  assert.equal(morning.totals.plannedMinutes, 120)
  assert.equal(morning.totals.breakMinutes, 15)
  assert.equal(morning.totals.freeMinutes, morning.totals.availableMinutes - morning.totals.plannedMinutes)
  assert.ok(morning.totals.freeMinutes >= 0)
  // Later in the day the remaining window shrinks (elapsed time is respected)
  const afternoon = generatePlan(makeSnapshot({ nowMinutes: 15 * 60 }))
  assert.ok(afternoon.totals.effectiveMinutes < morning.totals.effectiveMinutes)
  assert.ok(afternoon.proposal.every((item) => item.startMinutes >= 15 * 60))
})

test('missing durations are estimated deterministically and clearly flagged', () => {
  const plan = generatePlan(makeSnapshot())
  const undated = plan.proposal.find((item) => item.taskId === 't-low-nodue')
  assert.ok(undated)
  assert.equal(undated.durationEstimated, true)
  assert.ok(undated.duration > 0)
  // Explicit durations are kept as-is, not marked as estimates
  const explicit = plan.proposal.find((item) => item.taskId === 't-high-due')
  assert.equal(explicit.duration, 60)
  assert.equal(explicit.durationEstimated, false)
  assert.ok(plan.warnings.some((warning) => warning.includes('بلا آخر أجل')))
  assert.ok(plan.warnings.some((warning) => warning.includes('مدة تقديرية')))
})

test('breaks are left between long focus blocks and are never placed over events', () => {
  const snapshot = makeSnapshot({
    tasks: [
      { id: 'long', title: 'مهمة طويلة', priority: 'high', due: TODAY, done: false, duration: 120 },
      { id: 'second', title: 'مهمة ثانية', priority: 'medium', due: TODAY, done: false, duration: 30 },
    ],
    events: [],
  })
  const plan = generatePlan(snapshot)
  assert.equal(plan.proposal.length, 2)
  assert.ok(plan.breaks.length >= 1, 'a break is proposed after a long focus block')
  const breakInterval = plan.breaks[0]
  const first = plan.proposal[0]
  assert.ok(breakInterval.start >= first.end)
  assert.equal(breakInterval.minutes, 15)
  const second = plan.proposal[1]
  assert.ok(second.start >= breakInterval.end)
})

test('tasks that cannot fit are reported as unscheduled, never silently dropped or invented', () => {
  const snapshot = makeSnapshot({
    nowMinutes: 19 * 60,
    tasks: [{ id: 't1', title: 'مهمة طويلة بزاف', priority: 'high', due: TODAY, done: false, duration: 120 }],
    events: [],
  })
  const plan = generatePlan(snapshot)
  assert.equal(plan.proposal.length, 0)
  assert.equal(plan.unscheduled.length, 1)
  assert.equal(plan.unscheduled[0].taskId, 't1')
  assert.ok(['too_long', 'no_time', 'day_over'].includes(plan.unscheduled[0].reason))
})

test('overlapping calendar events are detected and reported as conflicts', () => {
  const snapshot = makeSnapshot({
    tasks: [],
    events: [
      { id: 'e1', title: 'اجتماع أول', date: TODAY, time: '09:00', endTime: '10:00' },
      { id: 'e2', title: 'اجتماع ثاني', date: TODAY, time: '09:30', endTime: '10:30' },
    ],
  })
  const plan = generatePlan(snapshot)
  assert.ok(plan.conflicts.length >= 1)
  assert.match(plan.conflicts.map((item) => item.message).join(' '), /اجتماع/)
})

/* ------------------------------------------------------------------ *
 * Draft validation (preview) and approval
 * ------------------------------------------------------------------ */

test('draft validation rejects entries clashing with fixed events, other entries and invalid times', () => {
  const snapshot = makeSnapshot()
  const plan = generatePlan(snapshot)

  const clashEvent = checkDraft({
    ...snapshot,
    date: plan.date,
    entries: [{ taskId: 't-high-due', start: '09:30', duration: 60 }],
  })
  assert.equal(clashEvent.ok, false)
  assert.equal(clashEvent.rejected[0].code, 'conflict_event')

  const clashEntry = checkDraft({
    ...snapshot,
    date: plan.date,
    entries: [
      { taskId: 't-high-due', start: '11:00', duration: 60 },
      { taskId: 't-overdue', start: '11:30', duration: 30 },
    ],
  })
  assert.equal(clashEntry.ok, false)
  assert.equal(clashEntry.rejected[0].code, 'conflict_entry')

  const badTime = checkDraft({
    ...snapshot,
    date: plan.date,
    entries: [{ taskId: 't-high-due', start: '25:99', duration: 30 }],
  })
  assert.equal(badTime.ok, false)
  assert.equal(badTime.rejected[0].code, 'invalid_time')

  const valid = checkDraft({ ...snapshot, date: plan.date, entries: entriesFromProposal(plan.proposal) })
  assert.equal(valid.ok, true)
  assert.equal(valid.acceptedCount, plan.proposal.length)
})

test('deadline and completion rules are enforced on the server', () => {
  const snapshot = makeSnapshot()
  const notDone = validateApply({
    ...snapshot,
    date: TODAY,
    entries: [{ taskId: 't-done', start: '08:00', duration: 30 }],
  })
  assert.equal(notDone.ok, true)
  assert.equal(notDone.rejected[0].code, 'task_done')

  const future = validateApply({
    ...snapshot,
    date: TODAY,
    entries: [{ taskId: 't-med-future', start: '08:00', duration: 30 }],
  })
  assert.equal(future.rejected[0].code, 'task_not_due')

  const unknown = validateApply({
    ...snapshot,
    date: TODAY,
    entries: [{ taskId: 'ghost', start: '08:00', duration: 30 }],
  })
  assert.equal(unknown.rejected[0].code, 'task_not_found')
})

test('approval produces planner events and never modifies or deletes regular calendar events', () => {
  const snapshot = makeSnapshot()
  const plan = generatePlan(snapshot)
  const result = validateApply({ ...snapshot, date: plan.date, entries: entriesFromProposal(plan.proposal) })

  assert.equal(result.ok, true)
  assert.equal(result.rejected.length, 0)
  assert.equal(result.events.length, plan.proposal.length)
  for (const event of result.events) {
    assert.equal(event.source, 'planner')
    assert.equal(event.date, plan.date)
    assert.ok(event.taskId)
    assert.equal(event.type, 'task')
    assert.ok(event.time && event.endTime)
    assert.match(event.id, /^pe-\d{8}-/)
  }
  // Removing a regular event through the planner API is refused
  const removalAttempt = validateApply({
    ...snapshot,
    date: plan.date,
    entries: [],
    removeEventIds: ['e1'],
  })
  assert.ok(removalAttempt.removedEventIds.length === 0)
  assert.equal(removalAttempt.rejectedRemovals[0].code, 'not_planner_event')
  assert.equal(validateApply({ ...snapshot, removeEventIds: ['missing-id'] }).rejectedRemovals[0].code, 'event_not_found')
})

test('persisting an approved schedule prevents duplicate entries on regenerate and re-apply', () => {
  const snapshot = makeSnapshot()
  const plan = generatePlan(snapshot)
  const applied = validateApply({ ...snapshot, date: plan.date, entries: entriesFromProposal(plan.proposal) })
  assert.equal(applied.events.length, 3)

  // Simulate the client persisting the approved planner events into the calendar.
  const persistedSnapshot = { ...snapshot, events: [...snapshot.events, ...applied.events] }

  const nextPlan = generatePlan(persistedSnapshot)
  assert.equal(nextPlan.proposal.length, 0, 'already scheduled tasks are not proposed again')
  assert.equal(nextPlan.scheduledExisting.length, 3)
  assert.deepEqual(
    nextPlan.scheduledExisting.map((entry) => entry.taskId).sort(),
    ['t-high-due', 't-low-nodue', 't-overdue'],
  )
  assert.equal(nextPlan.calendarEvents.length, 2, 'regular events are preserved untouched')

  // Re-applying the same draft is rejected as duplicate instead of doubling the calendar
  const duplicate = validateApply({
    ...persistedSnapshot,
    date: plan.date,
    entries: entriesFromProposal(plan.proposal),
  })
  assert.ok(duplicate.duplicates.length > 0)
  assert.ok(duplicate.rejected.every((item) => item.code === 'already_scheduled'))
  assert.equal(duplicate.events.length, 0)
  assert.equal(duplicate.ok, true)
})

/* ------------------------------------------------------------------ *
 * Automatic rescheduling (only applied after explicit confirmation)
 * ------------------------------------------------------------------ */

test('reschedule proposal detects changes after a task completes and only removes planner events', () => {
  const snapshot = makeSnapshot()
  const plan = generatePlan(snapshot)
  const applied = validateApply({ ...snapshot, date: plan.date, entries: entriesFromProposal(plan.proposal) })
  const persistedSnapshot = { ...snapshot, events: [...snapshot.events, ...applied.events] }

  const stale = rescheduleProposal(persistedSnapshot)
  assert.equal(stale.hasChanges, false, 'nothing changed, so no proposal is forced')

  // The user completes one scheduled task.
  const changed = {
    ...persistedSnapshot,
    tasks: persistedSnapshot.tasks.map((task) =>
      task.id === 't-overdue' ? { ...task, done: true } : task,
    ),
  }
  const proposal = rescheduleProposal(changed)
  assert.equal(proposal.hasChanges, true)
  assert.ok(proposal.changes.some((change) => /فاتورة قديمة/.test(change.message)))
  assert.ok(proposal.removeEventIds.length >= 1)
  const staleEvent = persistedSnapshot.events.find(
    (event) => event.source === 'planner' && event.taskId === 't-overdue',
  )
  assert.ok(proposal.removeEventIds.includes(staleEvent.id))

  const next = validateApply({
    ...changed,
    date: proposal.date,
    entries: proposal.entries,
    removeEventIds: proposal.removeEventIds,
  })
  assert.equal(next.ok, true)
  assert.equal(next.rejected.length, 0)
  assert.ok(next.removedEventIds.includes(staleEvent.id))
  assert.ok(next.events.every((event) => event.source === 'planner' && event.taskId !== 't-overdue'))
  // Regular events are still present in the snapshot untouched
  assert.equal(changed.events.filter((event) => event.source !== 'planner').length, 2)
})

/* ------------------------------------------------------------------ *
 * HTTP endpoints + isolation
 * ------------------------------------------------------------------ */

function listen(server, t) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      t.after(() => new Promise((done) => server.close(done)))
      const { port } = server.address()
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

async function startApp(t) {
  const server = createAppServer({ root: new URL('..', import.meta.url).pathname })
  return listen(server, t)
}

function useEnv(t, values) {
  const previous = {}
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

const postJson = (app, path, body) =>
  fetch(`${app}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

test('planner endpoints generate, validate and apply without any AI provider configured', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)
  const snapshot = makeSnapshot()

  const gen = await postJson(app, '/api/planner/generate', { data: snapshot })
  const genData = await gen.json()
  assert.equal(gen.status, 200)
  assert.equal(genData.ok, true)
  assert.equal(genData.plan.proposal.length, 3)

  const entries = entriesFromProposal(genData.plan.proposal)

  const bad = await (await postJson(app, '/api/planner/validate', { data: snapshot, date: TODAY, entries: [{ taskId: 't-high-due', start: '09:30', duration: 60 }] })).json()
  assert.equal(bad.check.ok, false)

  const good = await (await postJson(app, '/api/planner/validate', { data: snapshot, date: TODAY, entries })).json()
  assert.equal(good.check.ok, true)

  const applied = await (await postJson(app, '/api/planner/apply', { data: snapshot, date: TODAY, entries })).json()
  assert.equal(applied.result.events.length, 3)
  assert.equal(applied.result.rejected.length, 0)

  const method = await fetch(`${app}/api/planner/generate`, { method: 'GET' })
  assert.equal(method.status, 405)
})

test('planner endpoints keep each snapshot isolated (no cross-user data)', async (t) => {
  const app = await startApp(t)
  const a = makeSnapshot()
  const b = {
    today: TODAY,
    nowMinutes: 8 * 60,
    tasks: [{ id: 'secret-b', title: 'مهمة خاصة بالمستخدم الثاني', priority: 'high', due: TODAY, done: false, duration: 30 }],
    events: [],
  }

  const planA = (await (await postJson(app, '/api/planner/generate', { data: a })).json()).plan
  const planB = (await (await postJson(app, '/api/planner/generate', { data: b })).json()).plan
  assert.ok(planA.proposal.some((item) => item.taskId === 't-high-due'))
  assert.ok(!planA.proposal.some((item) => item.taskId === 'secret-b'))
  assert.deepEqual(planB.proposal.map((item) => item.taskId), ['secret-b'])
  assert.ok(!planB.proposal.some((item) => item.taskId === 't-high-due'))

  // Trying to apply user A's task while acting on snapshot B fails validation
  const cross = await (
    await postJson(app, '/api/planner/apply', {
      data: b,
      date: TODAY,
      entries: [{ taskId: 't-high-due', start: '08:00', duration: 60 }],
    })
  ).json()
  assert.equal(cross.result.rejected[0].code, 'task_not_found')
  assert.equal(cross.result.events.length, 0)
})

test('assistant planner commands work deterministically with Groq disabled', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)
  const snapshot = makeSnapshot()
  const ask = async (message) =>
    (await postJson(app, '/api/assistant/chat', { message, data: snapshot })).json()

  const organize = await ask('Organize my day.')
  assert.equal(organize.mode, 'rules')
  assert.equal(organize.intent, 'daily_plan')
  assert.match(organize.reply, /ترتيب مقترح/)
  assert.equal(organize.action?.type, 'apply_plan')
  assert.equal(organize.action?.needsConfirmation, true)
  assert.ok(organize.action.entries.length >= 1)

  const planTasks = await ask('Plan my tasks for today.')
  assert.equal(planTasks.mode, 'rules')
  assert.equal(planTasks.intent, 'daily_plan')

  const tunisian = await ask('نظّم نهاري')
  assert.equal(tunisian.intent, 'daily_plan')

  const freeTime = await ask('Show my free time.')
  assert.equal(freeTime.mode, 'rules')
  assert.ok(['free_time', 'daily_plan'].includes(freeTime.intent))
  assert.ok(/وقت|دقيقة|ساعة/.test(freeTime.reply))

  const reschedule = await ask('Reschedule my tasks.')
  assert.equal(reschedule.mode, 'rules')
  assert.equal(reschedule.intent, 'planner_reschedule')
  assert.match(reschedule.reply, /البرنامج المسجّل|تغييرات/)

  // The assistant never calls an external provider for these commands.
  assert.equal(organize.provider, undefined)
})
