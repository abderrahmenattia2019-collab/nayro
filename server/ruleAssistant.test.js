import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { createAppServer } from '../server.js'
import {
  answerQuestion,
  detectIntent,
  sanitizeData,
  normalizeText,
  formatLongIso,
  startOfWeek,
  endOfWeek,
} from './ruleAssistant.js'

// ---------------------------------------------------------------------------
// Fixtures — "today" is Monday 2026-12-07 (UTC+1)
// ---------------------------------------------------------------------------
function makeSnapshot(overrides = {}) {
  return {
    today: '2026-12-07',
    timezoneOffsetMinutes: -60,
    // Fixed local clock (08:00) so planner answers are deterministic.
    nowMinutes: 8 * 60,
    tasks: [
      { id: 't1', title: 'خلّص تقرير المشروع الشهري', priority: 'high', due: '2026-12-07', time: '17:00', done: false },
      { id: 't2', title: 'رتّب المكتب', priority: 'low', due: '2026-12-07', time: '10:00', done: true },
      { id: 't3', title: 'ابعت الفاتورة للعميل', priority: 'medium', due: '2026-12-08', time: '09:00', done: false },
      { id: 't4', title: 'حضّر العرض التقديمي', priority: 'high', due: '2026-12-11', time: '', done: false },
      { id: 't5', title: 'خلّص الفاتورة القديمة', priority: 'medium', due: '2026-12-05', time: '', done: false },
      { id: 't6', title: 'اشري خضرة', priority: 'low', due: '2026-12-14', time: '', done: false },
    ],
    events: [
      { id: 'e1', title: 'اجتماع الفريق', date: '2026-12-07', time: '09:30', place: 'ميتينغ أونلاين' },
      { id: 'e2', title: 'عشاء عمل', date: '2026-12-08', time: '19:00', place: 'مطعم' },
      { id: 'e3', title: 'ندوة التقنية', date: '2026-12-12', time: '11:00', place: '' },
      { id: 'e4', title: 'موعد الطبيب', date: '2026-12-20', time: '', place: '' },
    ],
    files: [
      { id: 'f1', name: 'فاتورة_ديسمبر.pdf', folderId: 'fo1', updated: '2026-12-06' },
      { id: 'f2', name: 'تقرير_المبيعات.docx', folderId: 'fo1', updated: '2026-12-01' },
      { id: 'f3', name: 'عقد_الكراء.pdf', folderId: 'fo2', updated: '2026-11-20' },
    ],
    folders: [
      { id: 'fo1', name: 'العمل' },
      { id: 'fo2', name: 'شخصي' },
    ],
    ...overrides,
  }
}

function emptySnapshot(overrides = {}) {
  return { today: '2026-12-07', timezoneOffsetMinutes: -60, tasks: [], events: [], files: [], folders: [], ...overrides }
}

function ask(message, data = makeSnapshot()) {
  return answerQuestion({ message, data })
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------
test('date helpers compute ISO week boundaries and format long dates', () => {
  assert.equal(formatLongIso('2026-12-07'), 'الاثنين 7 ديسمبر')
  assert.equal(startOfWeek('2026-12-07'), '2026-12-07') // Monday
  assert.equal(endOfWeek('2026-12-07'), '2026-12-13') // Sunday
  assert.equal(startOfWeek('2026-12-13'), '2026-12-07')
  assert.equal(formatLongIso('not-a-date'), '')
})

// ---------------------------------------------------------------------------
// Normalization + input sanitation
// ---------------------------------------------------------------------------
test('normalizeText handles Arabic-Indic digits, ta-marbuta and hamza variants', () => {
  assert.equal(normalizeText('شنوة عندي اليوم؟'), 'شنوه عندي اليوم')
  assert.equal(normalizeText('٥ مهام'), '5 مهام')
  assert.equal(normalizeText('قدّاش فمّا مهام؟'), 'قداش فما مهام')
  assert.equal(normalizeText('  مواعيد   اليوم  '), 'مواعيد اليوم')
})

test('sanitizeData drops malformed records and never invents data', () => {
  const clean = sanitizeData({
    today: 'nope',
    tasks: [{ title: '' }, null, { title: 'x', priority: 'weird', due: 'nope', time: '99:99' }],
    events: [{ title: 'بدون تاريخ' }, { title: 'ok', date: '2026-12-07' }],
    files: [{ name: '' }, { name: 'a.pdf' }],
    folders: [{ name: 'العمل' }],
  })
  assert.match(clean.today, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(clean.tasks.length, 1)
  assert.equal(clean.tasks[0].title, 'x')
  assert.equal(clean.tasks[0].priority, 'medium')
  assert.equal(clean.tasks[0].due, '')
  assert.equal(clean.tasks[0].time, '')
  assert.equal(clean.events.length, 1)
  assert.equal(clean.events[0].title, 'ok')
  assert.equal(clean.files.length, 1)
  assert.equal(clean.folders.length, 1)
  assert.equal(clean.timezoneOffsetMinutes, 0)

  const fromEmpty = sanitizeData(undefined)
  assert.equal(fromEmpty.tasks.length, 0)
  assert.equal(fromEmpty.events.length, 0)
  assert.equal(fromEmpty.files.length, 0)
})

// ---------------------------------------------------------------------------
// A. Daily overview
// ---------------------------------------------------------------------------
test('daily overview shows today tasks, completed/remaining split, events and overdue warning', () => {
  for (const message of ['شنوة عندي اليوم؟', 'اعطيني résumé متاع نهاري']) {
    const a = ask(message)
    assert.equal(a.handled, true)
    assert.equal(a.intent, 'daily_overview')
    assert.equal(a.clarification, false)
    assert.match(a.reply, /ملخّص الاثنين 7 ديسمبر/)
    assert.match(a.reply, /زوز مهام — 1 تكمّلت و 1 مازالت باقية/)
    assert.match(a.reply, /خلّص تقرير المشروع الشهري/)
    assert.match(a.reply, /اجتماع الفريق/)
    assert.match(a.reply, /مهمة وحدة فاتت آجالها/)
  }
})

test('daily overview for tomorrow uses the same deterministic template', () => {
  const a = ask('شنوة عندي غدوة؟')
  assert.equal(a.intent, 'daily_overview')
  assert.match(a.reply, /ملخّص الثلاثاء 8 ديسمبر/)
  assert.match(a.reply, /ابعت الفاتورة للعميل/)
  assert.match(a.reply, /عشاء عمل/)
  assert.doesNotMatch(a.reply, /خلّص تقرير المشروع الشهري/)
})

// ---------------------------------------------------------------------------
// B. Task management queries
// ---------------------------------------------------------------------------
test('task queries: pending count, high priority, overdue', () => {
  const pending = ask('قداش فمّا مهام باقية؟')
  assert.equal(pending.intent, 'tasks_pending')
  assert.match(pending.reply, /5 مهام ما تكمّلتش من جملة 6 مهام مسجّلة/)
  assert.match(pending.reply, /خلّص تقرير المشروع الشهري/)

  const high = ask('المهام المستعجلة')
  assert.equal(high.intent, 'tasks_high_priority')
  assert.match(high.reply, /زوز مهام بأولوية عالية/)
  assert.match(high.reply, /حضّر العرض التقديمي/)
  assert.doesNotMatch(high.reply, /رتّب المكتب/)

  const overdue = ask('قداش فمّا مهام فاتت آجالها؟')
  assert.equal(overdue.intent, 'tasks_overdue')
  assert.match(overdue.reply, /مهمة وحدة فاتت آجالها/)
  assert.match(overdue.reply, /خلّص الفاتورة القديمة/)
  assert.match(overdue.reply, /5 ديسمبر \(فاتتها 2 أيام\)/)
  assert.doesNotMatch(overdue.reply, /اشري خضرة/)
})

test('task queries: search by keyword returns matching records with status and deadline', () => {
  const a = ask('مهمة التقرير')
  assert.equal(a.intent, 'tasks_search')
  assert.match(a.reply, /خلّص تقرير المشروع الشهري/)
  assert.match(a.reply, /17:00/)
  assert.doesNotMatch(a.reply, /عشاء عمل/)
})

test('task queries: completion status reflects stored done flag', () => {
  const pending = ask('مهمة التقرير تكمّلت؟')
  assert.equal(pending.intent, 'task_status')
  assert.match(pending.reply, /خلّص تقرير المشروع الشهري/)
  assert.match(pending.reply, /مازالت ما تكمّلتش/)

  const done = ask('مهمة المكتب تكمّلت؟')
  assert.equal(done.intent, 'task_status')
  assert.match(done.reply, /رتّب المكتب/)
  assert.match(done.reply, /تكمّلت ✅/)
  assert.doesNotMatch(done.reply, /مازالت ما تكمّلتش/)
})

test('task queries: deadlines, due today, tomorrow and this week boundaries', () => {
  const deadline = ask('وقتاش آخر أجل متاع التقرير؟')
  assert.equal(deadline.intent, 'task_deadline')
  assert.match(deadline.reply, /آخر أجل متاع «خلّص تقرير المشروع الشهري»/)
  assert.match(deadline.reply, /الاثنين 7 ديسمبر \(اليوم\) على 17:00/)

  const today = ask('شنوة المهام اللي آخر أجلها اليوم؟')
  assert.equal(today.intent, 'tasks_due')
  assert.match(today.reply, /مهمة وحدة آخر أجلها اليوم/)
  assert.match(today.reply, /خلّص تقرير المشروع الشهري/)
  assert.doesNotMatch(today.reply, /رتّب المكتب/) // completed today is not an open task

  const tomorrow = ask('شنوة المهام اللي آخر أجلها غدوة؟')
  assert.equal(tomorrow.intent, 'tasks_due')
  assert.match(tomorrow.reply, /مهمة وحدة آخر أجلها غدوة/)
  assert.match(tomorrow.reply, /ابعت الفاتورة للعميل/)

  const week = ask('شنوة المهام اللي آخر أجلها هذا الأسبوع؟')
  assert.equal(week.intent, 'tasks_due')
  assert.match(week.reply, /3 مهام آخر أجلها هذا الأسبوع/)
  assert.match(week.reply, /حضّر العرض التقديمي/) // 2026-12-11 in week
  assert.doesNotMatch(week.reply, /اشري خضرة/) // 2026-12-14 next week
  assert.doesNotMatch(week.reply, /خلّص الفاتورة القديمة/) // overdue 2026-12-05 not counted
})

test('week boundary includes a task due on Sunday end-of-week and excludes Monday next week', () => {
  const data = makeSnapshot({
    tasks: [
      { id: 'a', title: 'مهمة الأحد', priority: 'medium', due: '2026-12-13', done: false },
      { id: 'b', title: 'مهمة الاثنين الجاي', priority: 'medium', due: '2026-12-14', done: false },
      { id: 'c', title: 'مهمة فاتت', priority: 'medium', due: '2026-12-06', done: false },
      { id: 'd', title: 'مهمة الأحد المكمّلة', priority: 'medium', due: '2026-12-13', done: true },
    ],
  })
  const week = ask('المهام متاع هذا الأسبوع', data)
  assert.equal(week.intent, 'tasks_due')
  assert.match(week.reply, /مهمة الأحد/)
  assert.doesNotMatch(week.reply, /مهمة الاثنين الجاي/)
  assert.doesNotMatch(week.reply, /مهمة فاتت/)
  assert.doesNotMatch(week.reply, /المكمّلة/)
})

test('overdue query excludes completed tasks even when their deadline passed', () => {
  const data = makeSnapshot({
    tasks: [
      { id: 'a', title: 'مهمة قديمة مكمّلة', priority: 'medium', due: '2026-12-01', done: true },
      { id: 'b', title: 'مهمة قديمة مفتوحة', priority: 'medium', due: '2026-12-02', done: false },
    ],
  })
  const a = ask('قداش فمّا مهام فاتت آجالها؟', data)
  assert.equal(a.intent, 'tasks_overdue')
  assert.match(a.reply, /مهمة قديمة مفتوحة/)
  assert.doesNotMatch(a.reply, /مهمة قديمة مكمّلة/)
})

// ---------------------------------------------------------------------------
// C. Calendar queries
// ---------------------------------------------------------------------------
test('calendar queries: today, tomorrow, week, by date, by title, next event', () => {
  const today = ask('مواعيدي اليوم')
  assert.equal(today.intent, 'events_today')
  assert.match(today.reply, /المواعيد اليوم \(الاثنين 7 ديسمبر\): موعد واحد/)
  assert.match(today.reply, /اجتماع الفريق/)
  assert.doesNotMatch(today.reply, /عشاء عمل/)

  const tmrw = ask('مواعيد غدوة')
  assert.equal(tmrw.intent, 'events_tomorrow')
  assert.match(tmrw.reply, /المواعيد غدوة \(الثلاثاء 8 ديسمبر\): موعد واحد/)
  assert.match(tmrw.reply, /عشاء عمل/)

  const week = ask('مواعيد هذا الأسبوع')
  assert.equal(week.intent, 'events_week')
  assert.match(week.reply, /مواعيد هذا الأسبوع \(7 ديسمبر — 13 ديسمبر\): 3 مواعيد/)
  assert.match(week.reply, /ندوة التقنية/)
  assert.doesNotMatch(week.reply, /موعد الطبيب/)

  const byDate = ask('مواعيد 12 ديسمبر')
  assert.equal(byDate.intent, 'events_by_date')
  assert.match(byDate.reply, /المواعيد نهار \(السبت 12 ديسمبر\): موعد واحد/)
  assert.match(byDate.reply, /ندوة التقنية/)

  const byTitle = ask('موعد الطبيب')
  assert.equal(byTitle.intent, 'events_search')
  assert.match(byTitle.reply, /لقيت موعد واحد فيهم «الطبيب»/)
  assert.match(byTitle.reply, /موعد الطبيب/)

  const next = ask('شنوة أقرب موعد؟')
  assert.equal(next.intent, 'next_event')
  assert.match(next.reply, /أقرب موعد: «اجتماع الفريق» — اليوم على 09:30/)
})

test('free time is calculated only from stored events and stated as an estimate', () => {
  const a = ask('وقتاش عندي وقت فارغ اليوم؟')
  assert.equal(a.intent, 'free_time')
  assert.match(a.reply, /محسوب من المواعيد المسجّلة فقط/)
  assert.match(a.reply, /من 08:00 لـ 09:30/)
  assert.match(a.reply, /من 10:30 لـ 20:00/)
  assert.match(a.reply, /تقدير على الأجندة فقط/)

  const emptyDay = ask('وقتاش عندي وقت فارغ اليوم؟', makeSnapshot({ events: [] }))
  assert.equal(emptyDay.intent, 'free_time')
  assert.match(emptyDay.reply, /ما فماش مواعيد مسجّلة اليوم/)
  assert.match(emptyDay.reply, /النهار كامل حر/)
})

// ---------------------------------------------------------------------------
// D. File queries
// ---------------------------------------------------------------------------
test('file queries: count, recent list, search; never claims to read file content', () => {
  const count = ask('قداش عندي ملفات؟')
  assert.equal(count.intent, 'files_count')
  assert.match(count.reply, /عندك 3 ملفات مخزّنين في نايرو/)
  assert.match(count.reply, /العمل: 2/)
  assert.match(count.reply, /شخصي: 1/)
  assert.match(count.reply, /ما نقراوش محتوى الملفات/)

  const recent = ask('آخر الملفات')
  assert.equal(recent.intent, 'files_recent')
  assert.match(recent.reply, /فاتورة_ديسمبر\.pdf/)
  assert.match(recent.reply, /تقرير_المبيعات\.docx/)
  assert.match(recent.reply, /عقد_الكراء\.pdf/)
  assert.ok(recent.reply.indexOf('فاتورة_ديسمبر.pdf') < recent.reply.indexOf('عقد_الكراء.pdf'))

  const search = ask('لقى لي ملفات الفاتورة')
  assert.equal(search.intent, 'files_search')
  assert.match(search.reply, /لقيت ملف واحد فيهم «الفاتوره»/)
  assert.match(search.reply, /فاتورة_ديسمبر\.pdf/)
  assert.doesNotMatch(search.reply, /عقد_الكراء\.pdf/)
  assert.match(search.reply, /نقرا الأسماء و التواريخ فقط — ما نقراوش محتوى الملفات/)
})

// ---------------------------------------------------------------------------
// E. Daily organization
// ---------------------------------------------------------------------------
test('daily plan separates fixed calendar events from deterministic suggestions', () => {
  const a = ask('كيفاش ننظّم نهاري؟')
  assert.equal(a.intent, 'daily_plan')
  assert.match(a.reply, /خطّة 7 ديسمبر — نافذة النهار 08:00–20:00/)
  assert.match(a.reply, /المواعيد المثبتة اليوم \(من الأجندة — ماشي اقتراح\):/)
  assert.match(a.reply, /09:30–10:30 — اجتماع الفريق/)
  assert.match(a.reply, /ترتيب مقترح لمهام اليوم \(اقتراح من نايرو، ماشي مواعيد مسجّلة\):/)
  assert.match(a.reply, /1\. «خلّص تقرير المشروع الشهري» — 08:00–08:30/)
  assert.match(a.reply, /2\. «خلّص الفاتورة القديمة» — 08:30–09:00/)
  assert.match(a.reply, /ما نخترعوش مهام ولا مواعيد/)
  assert.equal(a.action?.type, 'apply_plan')
  assert.equal(a.action?.needsConfirmation, true)
  assert.equal(a.action?.entries.length, 2)
  // suggested order never includes tasks that don't exist or already done today
  assert.doesNotMatch(a.reply, /اشري خضرة/)
  assert.doesNotMatch(a.reply, /رتّب المكتب/)
})

// ---------------------------------------------------------------------------
// F. Safe actions
// ---------------------------------------------------------------------------
test('create task action is parsed deterministically and does not claim DB success', () => {
  const a = ask('زيد مهمة نخلص التقرير غدوة على 17:00')
  assert.equal(a.intent, 'task_create')
  assert.equal(a.clarification, false)
  assert.ok(a.action)
  assert.equal(a.action.type, 'create_task')
  assert.equal(a.action.needsConfirmation, false)
  assert.equal(a.action.payload.title, 'نخلص التقرير')
  assert.equal(a.action.payload.due, '2026-12-08')
  assert.equal(a.action.payload.time, '17:00')
  assert.equal(a.action.payload.priority, 'medium')
  assert.match(a.reply, /نسجّللك مهمة جديدة: «نخلص التقرير» — آخر أجل غدوة على 17:00/)
})

test('complete task action targets the stored task id; already-done task returns no action', () => {
  const pending = ask('كمّل مهمة التقرير')
  assert.equal(pending.intent, 'task_complete')
  assert.ok(pending.action)
  assert.equal(pending.action.type, 'complete_task')
  assert.equal(pending.action.taskId, 't1')
  assert.equal(pending.action.taskTitle, 'خلّص تقرير المشروع الشهري')
  assert.equal(pending.action.payload.done, true)

  const done = ask('كمّل مهمة رتّب المكتب')
  assert.equal(done.intent, 'task_complete')
  assert.equal(done.action, null)
  assert.equal(done.clarification, false)
  assert.match(done.reply, /«رتّب المكتب» تكمّلت قبل توّا، ما فماش حاجة نعملها/)
})

test('reschedule task action writes the new due date into the payload', () => {
  const a = ask('بدّل آخر أجل متاع رتّب المكتب لغدوة')
  assert.equal(a.intent, 'task_reschedule')
  assert.ok(a.action)
  assert.equal(a.action.type, 'reschedule_task')
  assert.equal(a.action.taskId, 't2')
  assert.equal(a.action.payload.due, '2026-12-08')
})

test('delete task requires explicit confirmation and never executes without it', () => {
  const deleteOne = ask('حيّد مهمة رتّب المكتب')
  assert.equal(deleteOne.intent, 'task_delete')
  assert.ok(deleteOne.action)
  assert.equal(deleteOne.action.type, 'delete_task')
  assert.equal(deleteOne.action.needsConfirmation, true)
  assert.equal(deleteOne.action.taskId, 't2')
  assert.match(deleteOne.reply, /متأكد تحب تحيّد المهمة «رتّب المكتب»؟/)
  assert.doesNotMatch(deleteOne.reply, /حيّدتها|تحيّدت/)

  const deleteEvent = ask('حيّد موعد عشاء عمل')
  assert.equal(deleteEvent.intent, 'event_delete')
  assert.ok(deleteEvent.action)
  assert.equal(deleteEvent.action.type, 'delete_event')
  assert.equal(deleteEvent.action.needsConfirmation, true)
  assert.equal(deleteEvent.action.eventId, 'e2')
  assert.match(deleteEvent.reply, /متأكد/)
})

test('ambiguous task match asks for clarification instead of guessing', () => {
  const data = makeSnapshot({
    tasks: [
      { id: 'a', title: 'خلّص الفاتورة القديمة', priority: 'medium', due: '2026-12-05', done: false },
      { id: 'b', title: 'ابعت الفاتورة للعميل', priority: 'medium', due: '2026-12-08', done: false },
    ],
  })
  const a = ask('كمّل مهمة الفاتورة', data)
  assert.equal(a.handled, true)
  assert.equal(a.clarification, true)
  assert.equal(a.action, null)
  assert.match(a.reply, /فمّا زوز مهام فيهم «الفاتوره»/)
  assert.match(a.reply, /أي واحدة بالضبط/)
})

// ---------------------------------------------------------------------------
// Empty data, missing snapshot, unsupported questions, isolation
// ---------------------------------------------------------------------------
test('empty data produces helpful replies and never invents tasks, events or files', () => {
  const empty = emptySnapshot()
  const overview = ask('شنوة عندي اليوم؟', empty)
  assert.equal(overview.handled, true)
  assert.equal(overview.intent, 'daily_overview')
  assert.equal(overview.clarification, false)
  assert.match(overview.reply, /ما فماش مهام ولا مواعيد مسجّلين لليوم/)
  assert.doesNotMatch(overview.reply, /خلّص تقرير/)

  const pending = ask('قداش فمّا مهام باقية؟', empty)
  assert.match(pending.reply, /ما فماش مهام مسجّلة/)
  assert.equal(pending.action, null)

  const events = ask('مواعيدي اليوم', empty)
  assert.match(events.reply, /ما فماش مواعيد مسجّلة/)
  assert.equal(events.action, null)

  const files = ask('قداش عندي ملفات؟', empty)
  assert.match(files.reply, /ما فماش ملفات مخزّنة توّا/)
  assert.equal(files.action, null)

  const recent = ask('آخر الملفات', empty)
  assert.equal(recent.handled, true)
  assert.match(recent.reply, /ما فماش ملفات/)

  const plan = ask('كيفاش ننظّم نهاري؟', empty)
  assert.equal(plan.handled, true)
  assert.match(plan.reply, /ما فماش مهام ولا مواعيد/)

  const next = ask('شنوة أقرب موعد؟', empty)
  assert.match(next.reply, /ما فماش مواعيد/)

  const free = ask('وقتاش عندي وقت فارغ اليوم؟', empty)
  assert.equal(free.handled, true)
  assert.match(free.reply, /ما فماش مواعيد مسجّلة اليوم/)
  assert.match(free.reply, /النهار كامل حر/)
})

test('missing data snapshot asks the client to send data (never fabricates)', () => {
  const a = answerQuestion({ message: 'شنوة عندي اليوم؟', data: undefined, dataPresent: false })
  assert.equal(a.handled, true)
  assert.equal(a.clarification, true)
  assert.equal(a.action, null)
  assert.equal(a.meta.reason, 'no_data')
  assert.match(a.reply, /ما وصلنيش معطياتك من التطبيق/)
})

test('unsupported general questions are not handled by rules so the AI fallback can answer', () => {
  for (const message of ['شكون رئيس فرنسا؟', 'شنوة الطقس اليوم؟', 'اكتبلي قصيدة']) {
    const a = ask(message)
    assert.equal(a.handled, false)
    assert.equal(a.intent, null)
    assert.equal(a.action, null)
  }
})

test('rule engine only ever sees the snapshot passed (no cross-user leakage)', () => {
  const userA = makeSnapshot()
  const userB = makeSnapshot({
    tasks: [{ id: 'b1', title: 'سرّ المستخدم الثاني', priority: 'high', due: '2026-12-07', done: false }],
    events: [{ id: 'be1', title: 'موعد سري', date: '2026-12-07', time: '08:00' }],
    files: [{ id: 'bf1', name: 'سري.pdf', folderId: 'fo9', updated: '2026-12-07' }],
    folders: [{ id: 'fo9', name: 'خاص' }],
  })

  const forA = ask('شنوة عندي اليوم؟', userA)
  assert.doesNotMatch(forA.reply, /سرّ المستخدم الثاني|موعد سري/)
  assert.match(forA.reply, /خلّص تقرير المشروع الشهري/)

  const forB = ask('شنوة عندي اليوم؟', userB)
  assert.match(forB.reply, /سرّ المستخدم الثاني|موعد سري/)
  assert.doesNotMatch(forB.reply, /خلّص تقرير المشروع الشهري|اجتماع الفريق/)

  // Asking about a task that exists only in the other snapshot returns "not found"
  const lookup = ask('وقتاش آخر أجل متاع سرّ المستخدم الثاني؟', userA)
  assert.equal(lookup.handled, true)
  assert.match(lookup.reply, /ما لقيتش/)
  assert.doesNotMatch(lookup.reply, /2026-12-07|7 ديسمبر/)

  const count = ask('قداش فمّا مهام باقية؟', userB)
  assert.match(count.reply, /مهمة وحدة ما تكمّلتش من جملة مهمة وحدة مسجّلة|مهمة وحدة ما تكمّلتش/)
  assert.doesNotMatch(count.reply, /5 مهام/)
})

// ---------------------------------------------------------------------------
// Detection table (phrase -> intent)
// ---------------------------------------------------------------------------
test('detectIntent maps representative Tunisian phrases to deterministic intents', () => {
  const cases = [
    ['شنوة عندي اليوم؟', 'daily_overview'],
    ['اعطيني résumé متاع نهاري', 'daily_overview'],
    ['قداش فمّا مهام باقية؟', 'tasks_pending'],
    ['المهام المستعجلة', 'tasks_high_priority'],
    ['قداش فمّا مهام فاتت آجالها؟', 'tasks_overdue'],
    ['وقتاش آخر أجل متاع التقرير؟', 'task_deadline'],
    ['مهمة التقرير تكمّلت؟', 'task_status'],
    ['شنوة المهام اللي آخر أجلها اليوم؟', 'tasks_due'],
    ['شنوة المهام اللي آخر أجلها غدوة؟', 'tasks_due'],
    ['شنوة المهام اللي آخر أجلها هذا الأسبوع؟', 'tasks_due'],
    ['مواعيدي اليوم', 'events_today'],
    ['مواعيد غدوة', 'events_tomorrow'],
    ['مواعيد هذا الأسبوع', 'events_week'],
    ['مواعيد 12 ديسمبر', 'events_by_date'],
    ['شنوة أقرب موعد؟', 'next_event'],
    ['موعد الطبيب', 'events_search'],
    ['وقتاش عندي وقت فارغ اليوم؟', 'free_time'],
    ['قداش عندي ملفات؟', 'files_count'],
    ['آخر الملفات', 'files_recent'],
    ['لقى لي ملفات الفاتورة', 'files_search'],
    ['كيفاش ننظّم نهاري؟', 'daily_plan'],
    ['زيد مهمة نخلص التقرير غدوة على 17:00', 'task_create'],
    ['كمّل مهمة التقرير', 'task_complete'],
    ['حيّد مهمة رتّب المكتب', 'task_delete'],
    ['بدّل آخر أجل متاع رتّب المكتب لغدوة', 'task_reschedule'],
    ['حيّد موعد عشاء عمل', 'event_delete'],
  ]
  for (const [message, expected] of cases) {
    const detected = detectIntent(message, emptySnapshot())
    assert.equal(detected?.intent, expected, message)
  }
})

// ---------------------------------------------------------------------------
// Endpoint integration tests
// ---------------------------------------------------------------------------
function listen(server, t) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      t.after(() => new Promise((done) => server.close(done)))
      resolve(`http://127.0.0.1:${server.address().port}`)
    })
  })
}

async function startApp(t) {
  const server = createAppServer({ root: new URL('..', import.meta.url).pathname })
  return listen(server, t)
}

async function startStub(t, respond) {
  const seen = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch { /* ignore */ }
      seen.push({ headers: req.headers, body })
      const out = respond(seen.length)
      res.writeHead(out.status, { 'content-type': 'application/json', ...(out.headers || {}) })
      res.end(JSON.stringify(out.payload))
    })
  })
  const url = await listen(server, t)
  return { url, seen }
}

function useEnv(t, patch) {
  const saved = {}
  for (const [key, value] of Object.entries(patch)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

async function postChat(base, body, headers = {}) {
  return fetch(`${base}/api/assistant/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

test('endpoint answers supported questions without GROQ_API_KEY and without any provider call', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شنوة عندي اليوم؟', data: makeSnapshot() })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.mode, 'rules')
  assert.equal(data.intent, 'daily_overview')
  assert.equal(data.clarification, false)
  assert.equal(data.action, null)
  assert.match(data.reply, /ملخّص الاثنين 7 ديسمبر/)
  assert.match(data.reply, /خلّص تقرير المشروع الشهري/)
  assert.deepEqual(data.sources, [])
  assert.equal(data.search.requested, false)
  assert.equal(data.search.used, false)
})

test('endpoint rule path never calls the Groq provider even when it is configured', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'provider reply should never be used' } }] },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url, AI_MODEL: 'test-model' })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش فمّا مهام باقية؟', data: makeSnapshot() })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.mode, 'rules')
  assert.equal(data.intent, 'tasks_pending')
  assert.match(data.reply, /5 مهام ما تكمّلتش/)
  assert.equal(stub.seen.length, 0)
})

test('endpoint rule path keeps working while Groq is rate-limited (429)', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '20' },
    payload: { error: { message: 'Rate limit reached for requests' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  // Supported question: answered by rules, no 429, provider untouched
  const rules = await postChat(app, { message: 'مواعيدي اليوم', data: makeSnapshot() })
  const rulesData = await rules.json()
  assert.equal(rules.status, 200)
  assert.equal(rulesData.ok, true)
  assert.equal(rulesData.mode, 'rules')
  assert.equal(rulesData.intent, 'events_today')
  assert.match(rulesData.reply, /اجتماع الفريق/)
  assert.equal(stub.seen.length, 0)

  // Unsupported question falls back to the provider and surfaces the 429 cleanly
  const fallback = await postChat(app, { message: 'شكون رئيس فرنسا؟', data: makeSnapshot() })
  const fallbackData = await fallback.json()
  assert.equal(fallback.status, 429)
  assert.equal(fallbackData.ok, false)
  assert.equal(fallbackData.error.code, 'quota_exceeded')
  assert.equal(stub.seen.length, 1)
})

test('endpoint returns action proposals and a delete confirmation step for client-side execution', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const create = await postChat(app, { message: 'زيد مهمة نخلص التقرير غدوة على 17:00', data: makeSnapshot() })
  const createData = await create.json()
  assert.equal(create.status, 200)
  assert.equal(createData.mode, 'rules')
  assert.equal(createData.intent, 'task_create')
  assert.equal(createData.action.type, 'create_task')
  assert.equal(createData.action.needsConfirmation, false)
  assert.equal(createData.action.payload.title, 'نخلص التقرير')
  assert.equal(createData.action.payload.due, '2026-12-08')

  const del = await postChat(app, { message: 'حيّد مهمة رتّب المكتب', data: makeSnapshot() })
  const delData = await del.json()
  assert.equal(del.status, 200)
  assert.equal(delData.intent, 'task_delete')
  assert.equal(delData.action.type, 'delete_task')
  assert.equal(delData.action.needsConfirmation, true)
  assert.equal(delData.action.taskId, 't2')
})

test('endpoint isolates rule answers per request snapshot (no shared/cross-user data)', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const snapshotA = makeSnapshot()
  const snapshotB = makeSnapshot({
    tasks: [{ id: 'b1', title: 'مهمة خاصة بالثاني', priority: 'high', due: '2026-12-07', done: false }],
    events: [],
    files: [],
    folders: [],
  })

  const a = await (await postChat(app, { message: 'شنوة عندي اليوم؟', data: snapshotA })).json()
  const b = await (await postChat(app, { message: 'شنوة عندي اليوم؟', data: snapshotB })).json()

  assert.match(a.reply, /خلّص تقرير المشروع الشهري/)
  assert.doesNotMatch(a.reply, /مهمة خاصة بالثاني/)
  assert.match(b.reply, /مهمة خاصة بالثاني/)
  assert.doesNotMatch(b.reply, /خلّص تقرير المشروع الشهري|اجتماع الفريق/)
})

test('endpoint without a data snapshot keeps the legacy provider path', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'provider reply' } }] },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  // Requests without a data snapshot (older clients / API callers) keep the
  // provider-only behaviour; the no_data clarification branch of the engine is
  // exercised directly in the unit tests above.
  const legacy = await postChat(app, { message: 'شنوة عندي اليوم؟', context: 'some context' })
  const legacyData = await legacy.json()
  assert.equal(legacy.status, 200)
  assert.equal(legacyData.reply, 'provider reply')
  assert.equal(stub.seen.length, 1)
})
