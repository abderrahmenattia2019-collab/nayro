/**
 * NAYRO — rule-based personal data assistant.
 *
 * Deterministic answers (Tunisian Arabic) about the user's OWN tasks, events
 * and files. No model, no network, no external AI API: the caller passes the
 * data snapshot the visitor's browser already holds, and this module decides
 * the intent and renders the answer from templates.
 *
 * Design notes
 * - Pure functions only, so every capability is unit-testable with node --test.
 * - Every date range is derived from `data.today` (the user's local calendar
 *   date) with UTC arithmetic, so the server's own timezone never leaks in.
 * - Nothing is invented: when the data cannot support an answer the reply says
 *   so, and when the question is ambiguous the reply asks for clarification.
 * - Actions (create / complete / reschedule / delete a task) are returned as
 *   *proposals*. The caller applies them and only reports success after the
 *   store confirms the write. Deletions always require confirmation.
 */

const MAX_TASKS = 300
const MAX_EVENTS = 300
const MAX_FILES = 600
const MAX_TEXT = 200
const DAY_MS = 24 * 60 * 60 * 1000
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/
import { generatePlan, rescheduleProposal, minutesToTime as plannerMinutesToTime } from './planner.js'

export const MONTHS = [
  'جانفي',
  'فيفري',
  'مارس',
  'أفريل',
  'ماي',
  'جوان',
  'جويلية',
  'أوت',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
]

export const WEEKDAYS = ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد']

export const PRIORITY_LABELS = { high: 'عالية', medium: 'متوسطة', low: 'ضعيفة' }

const clip = (value, max = MAX_TEXT) => String(value ?? '').trim().slice(0, max)

/* ------------------------------------------------------------------ *
 * Text normalisation
 * ------------------------------------------------------------------ */

/**
 * Folds the spelling variations Tunisian users actually type: Arabic-Indic
 * digits, harakat, tatweel, alef/ya/ta-marbuta variants, Latin accents and
 * punctuation. Everything downstream compares normalised strings.
 */
export function normalizeText(input) {
  let text = String(input ?? '')
  text = text.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
  text = text.replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
  text = text.replace(/\u0640/g, '')
  // Decompose FIRST, then drop every mark. NFKD turns أ/آ/إ into alef + a
  // combining hamza/maddah; if those marks survive they become spaces and
  // split words (أحدث → «ا حدث», آخر → «ا خر»).
  text = text.normalize('NFKD').replace(/[\u0300-\u036f\u064b-\u065f\u0670\u06d6-\u06ed]/g, '')
  text = text
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
  text = text.replace(/[^\p{L}\p{N}]+/gu, ' ')
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

const tokensOf = (normalised) => normalised.split(' ').filter(Boolean)

/** True when any phrase appears in the normalised message. */
const hasAny = (normalised, phrases) => phrases.some((phrase) => normalised.includes(phrase))

/** True when the message contains one of these words as a whole word. */
const hasWord = (normalised, words) => {
  const tokens = tokensOf(normalised)
  const set = new Set(tokens)
  const stemSet = new Set(tokens.map(stem))
  return words.some((word) => {
    if (word.includes(' ')) return normalised.includes(word)
    return set.has(word) || stemSet.has(stem(word))
  })
}

/* ------------------------------------------------------------------ *
 * Dates — all arithmetic in UTC over ISO calendar dates
 * ------------------------------------------------------------------ */

export const isValidIso = (value) => ISO_RE.test(String(value ?? ''))

const utcOf = (iso) => {
  const [year, month, day] = String(iso).split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

export const addDaysIso = (iso, days) =>
  new Date(utcOf(iso) + days * DAY_MS).toISOString().slice(0, 10)

/** Monday = 0 … Sunday = 6 (the app's calendar starts on Monday). */
const weekdayIndex = (iso) => (new Date(utcOf(iso)).getUTCDay() + 6) % 7

export const startOfWeek = (iso) => addDaysIso(iso, -weekdayIndex(iso))
export const endOfWeek = (iso) => addDaysIso(startOfWeek(iso), 6)

const todayUtcIso = () => new Date().toISOString().slice(0, 10)

export const formatIso = (iso) => {
  if (!isValidIso(iso)) return ''
  const date = new Date(utcOf(iso))
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

export const formatLongIso = (iso) => {
  if (!isValidIso(iso)) return ''
  return `${WEEKDAYS[weekdayIndex(iso)]} ${formatIso(iso)}`
}

const dayDiff = (iso, reference) => Math.round((utcOf(iso) - utcOf(reference)) / DAY_MS)

const relativeLabel = (iso, today) => {
  if (!isValidIso(iso)) return ''
  const diff = dayDiff(iso, today)
  if (diff === 0) return 'اليوم'
  if (diff === 1) return 'غدوة'
  if (diff === 2) return 'بعد غدوة'
  if (diff === -1) return 'لبارح'
  if (diff < -1) return `${formatIso(iso)} (فات)`
  return formatIso(iso)
}

const timeToMinutes = (time) => {
  if (!TIME_RE.test(String(time ?? ''))) return null
  const [hours, minutes] = String(time).split(':').map(Number)
  return hours * 60 + minutes
}

const minutesToTime = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** The user's "now" derived from their local date and timezone offset. */
function nowFor(data) {
  const offset = Number.isFinite(Number(data.timezoneOffsetMinutes))
    ? Number(data.timezoneOffsetMinutes)
    : 0
  const local = new Date(Date.now() - offset * 60 * 1000)
  return {
    iso: local.toISOString().slice(0, 10),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  }
}

/* ------------------------------------------------------------------ *
 * Data snapshot
 * ------------------------------------------------------------------ */

/**
 * Sanitises the snapshot sent by the visitor's own browser. Ids and titles are
 * kept (they are needed for search and for action proposals); anything
 * malformed is dropped rather than guessed.
 */
export function sanitizeData(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const today = isValidIso(source.today) ? String(source.today) : todayUtcIso()

  const tasks = (Array.isArray(source.tasks) ? source.tasks : [])
    .slice(0, MAX_TASKS)
    .map((task, index) => ({
      id: clip(task?.id, 60) || `t-${index}`,
      title: clip(task?.title, 160),
      notes: clip(task?.notes, 200),
      priority: ['high', 'medium', 'low'].includes(task?.priority) ? task.priority : 'medium',
      due: isValidIso(task?.due) ? String(task.due) : '',
      time: TIME_RE.test(String(task?.time ?? '')) ? String(task.time) : '',
      duration:
        Number.isFinite(Number(task?.duration)) && Number(task.duration) > 0 && Number(task.duration) <= 1440
          ? Math.round(Number(task.duration))
          : null,
      category: clip(task?.category, 40),
      done: Boolean(task?.done),
    }))
    .filter((task) => task.title)

  const events = (Array.isArray(source.events) ? source.events : [])
    .slice(0, MAX_EVENTS)
    .map((event, index) => ({
      id: clip(event?.id, 60) || `e-${index}`,
      title: clip(event?.title, 160),
      date: isValidIso(event?.date) ? String(event.date) : '',
      time: TIME_RE.test(String(event?.time ?? '')) ? String(event.time) : '',
      endTime: TIME_RE.test(String(event?.endTime ?? '')) ? String(event.endTime) : '',
      duration:
        Number.isFinite(Number(event?.duration)) && Number(event.duration) > 0 && Number(event.duration) <= 1440
          ? Math.round(Number(event.duration))
          : null,
      source: clip(event?.source, 20),
      taskId: clip(event?.taskId, 60),
      place: clip(event?.place, 120),
      type: clip(event?.type, 20),
    }))
    .filter((event) => event.title && event.date)

  const files = (Array.isArray(source.files) ? source.files : [])
    .slice(0, MAX_FILES)
    .map((file, index) => {
      const updated = file?.updated ?? file?.uploaded ?? file?.addedAt
      return {
        id: clip(file?.id, 60) || `file-${index}`,
        name: clip(file?.name, 160),
        folderId: clip(file?.folderId, 60),
        type: clip(file?.type, 20),
        size: Number(file?.size) || 0,
        updated: isValidIso(updated) ? String(updated) : '',
      }
    })
    .filter((file) => file.name)

  const folders = (Array.isArray(source.folders) ? source.folders : [])
    .slice(0, 60)
    .map((folder, index) => ({
      id: clip(folder?.id, 60) || `f-${index}`,
      name: clip(folder?.name, 60),
    }))
    .filter((folder) => folder.name)

  const nowRaw = source.nowMinutes
  const nowMinutes =
    nowRaw === null || nowRaw === undefined || nowRaw === '' || !Number.isFinite(Number(nowRaw))
      ? null
      : Math.max(0, Math.min(1440, Math.round(Number(nowRaw))))

  return {
    today,
    nowMinutes,
    timezoneOffsetMinutes: Number.isFinite(Number(source.timezoneOffsetMinutes))
      ? Number(source.timezoneOffsetMinutes)
      : 0,
    tasks,
    events,
    files,
    folders,
  }
}

/* ------------------------------------------------------------------ *
 * Vocabulary (normalised forms)
 * ------------------------------------------------------------------ */

const V = {
  taskNoun: ['مهمه', 'مهام', 'مهامات', 'تاسك', 'تسك', 'task', 'مهمتي', 'مهامي'],
  eventNoun: [
    'موعد',
    'مواعيد',
    'رانديفو',
    'اجتماع',
    'اجتماعات',
    'اجنده',
    'تقويم',
    'كالندريه',
    'event',
    'agenda',
    'meeting',
  ],
  eventWord: ['حدث', 'احداث'],
  // «ما كملتش» / «مازال» are negations of completion, never completion.
  doneNegation: ['كملتش', 'ما كملت', 'ماكمله', 'ما مكمله', 'موش مكمله', 'مازال', 'مازالت', 'باقي', 'باقيه', 'ما تكم', 'ماتكم'],
  fileNoun: ['ملف', 'ملفات', 'وثيقه', 'وثائق', 'مستند', 'مستندات', 'فيشيه', 'file', 'document'],
  count: ['قداش', 'قداه', 'شحال', 'عدد', 'كميه', 'combien', 'how many', 'كم'],
  pending: [
    'باقي',
    'باقيه',
    'باقيين',
    'متبقي',
    'مازال',
    'مازالت',
    'ماكملتش',
    'كملتش',
    'موش مكمله',
    'غير مكمله',
    'incomplete',
    'pending',
    'ما تكمليتش',
    'ماتكمليتش',
  ],
  done: [
    'تكم',
    'مكمله',
    'مكمل',
    'كملت',
    'كملتها',
    'انجز',
    'done',
    'completed',
    'منجزه',
    'خلصتها',
  ],
  highPriority: ['عاليه', 'مستعجله', 'urgent', 'high', 'ضروري', 'اولويه عاليه', 'مهم برشا'],
  overdue: ['متاخره', 'متاخر', 'فاتت', 'فاتو', 'فاتني', 'overdue', 'late', 'تجاوزت', 'عدات', 'فاوت'],
  deadline: [
    'اخر اجل',
    'وقتاش',
    'امتي',
    'متي',
    'deadline',
    'موعد نهايي',
    'تاريخ الاستحقاق',
    'وقت الاجل',
    'اجلها',
  ],
  next: ['اقرب', 'الجاي', 'القادم', 'جاي', 'next', 'بعدين', 'التالي'],
  freeTime: ['وقت فارغ', 'فراغ', 'وقت حر', 'free time', 'disponible', 'وقت ميت', 'ناقص وقت', 'وقت خالي'],
  recent: ['اخر', 'احدث', 'جديده', 'جدد', 'recent', 'latest', 'اخير', 'جديد'],
  plan: [
    'نظم',
    'رتب',
    'برنامج',
    'plan',
    'organize',
    'organise',
    'اولويات',
    'نبدا',
    'خطه',
    'تنظيم',
    'نظملي',
    'رتبلي',
    'خططل',
    'خطط',
  ],
  reschedule: [
    'reschedule',
    'replan',
    're-plan',
    'reprogram',
    'reprogramme',
    'reprogrammer',
    'reorganize',
    'reorganise',
    're-organize',
    're-organise',
    'عاود جدول',
    'عاود الجدول',
    'عاود جدوله',
    'عاود نظم',
    'عاود رتب',
    'عاود برمج',
    'عاود البرنامج',
    'جدول من جديد',
    'رتب من جديد',
    'نظم من جديد',
    'برمج من جديد',
    'اعاده جدوله',
    'جدوللي من جديد',
  ],
  create: ['زيد', 'زيدلي', 'اضف', 'اضيف', 'سجل', 'دبر', 'حط', 'create', 'add', 'سجللي', 'زيدها'],
  completeAction: ['كمل', 'خلص', 'اكمل', 'complete', 'كمّل', 'كمله', 'خلصها'],
  delete: ['احذف', 'امسح', 'حيد', 'delete', 'remove', 'اقصي', 'فرغ'],
  edit: ['بدل', 'عدل', 'غير', 'reschedule', 'update', 'edit', 'اجل', 'مدد', 'خلي'],
  help: ['شنوه تنجم', 'شنوه تعرف', 'شتعرف', 'شنوه تسال', 'كيفاش نستعملك', 'help', 'مساعده', 'شنو تنجم'],
  today: ['اليوم', 'لليوم', 'هاليوم', 'النهار', 'نهار اليوم', 'توا', 'توه'],
  tomorrow: ['غدوه', 'غدا', 'بكره', 'غدوه', 'tomorrow'],
  week: ['هذا الاسبوع', 'الاسبوع', 'هالاسبوع', 'الاسبوع هذا', 'اسبوع', 'week'],
  summary: ['ملخص', 'resume', 'summary', 'اجنده اليوم', 'نظره عامه', 'عندي اليوم', 'برنامجي'],
  web: ['في الويب', 'على الويب', 'الانترنت', 'جوجل', 'google', 'قلب في الويب', 'اخبار', 'طقس', 'سعر'],
}

const PRIORITY_WEIGHT = { high: 0, medium: 1, low: 2 }

/* ------------------------------------------------------------------ *
 * Stop words — removed before turning a message into a search keyword
 * ------------------------------------------------------------------ */

const STOP_WORDS = new Set(
  [
    ...V.taskNoun,
    ...V.eventNoun,
    ...V.fileNoun,
    ...V.count,
    ...V.pending,
    ...V.highPriority,
    ...V.overdue,
    ...V.deadline,
    ...V.next,
    ...V.recent,
    ...V.plan,
    ...V.reschedule,
    ...V.create,
    ...V.completeAction,
    ...V.delete,
    ...V.edit,
    ...V.today,
    ...V.tomorrow,
    ...V.week,
    ...V.summary,
    ...V.done,
    ...V.eventWord,
    // filler / connectors / pronouns
    'من',
    'تع',
    'تاع',
    'متاع',
    'في',
    'على',
    'اللي',
    'لي',
    'شنوه',
    'شنوة',
    'شنيه',
    'شنيه',
    'واش',
    'هل',
    'و',
    'او',
    'هذا',
    'هذي',
    'هاك',
    'عندي',
    'عندك',
    'عندنا',
    'فما',
    'فماش',
    'ما',
    'موش',
    'لا',
    'نحب',
    'نعرف',
    'بربي',
    'عيشك',
    'تنجم',
    'تعطيني',
    'اعطيني',
    'عطيني',
    'وريني',
    'وريّني',
    'قلي',
    'قلّي',
    'قولي',
    'شوف',
    'شوفلي',
    'دور',
    'دورلي',
    'لقى',
    'لقيت',
    'لقيتلي',
    'كيفاش',
    'كيف',
    'علاش',
    'وحد',
    'واحده',
    'وحده',
    'زاده',
    'حاجه',
    'حوايج',
    'الجديده',
    'جديده',
    'ليوم',
    'مسجله',
    'مسجلين',
    'كامل',
    'كل',
    'جملة',
    'منهم',
    'فيهم',
    'على',
    'the',
    'a',
    'of',
    'my',
    'me',
    'do',
    'i',
    'have',
    'show',
    'list',
    'any',
    'and',
    'is',
    'are',
    'what',
    'how',
    'many',
    'much',
    'today',
    'tomorrow',
    'week',
    'this',
    'please',
    'give',
    'tell',
  ].map(normalizeText),
)

/**
 * Strips the Arabic definite article and the common conjunction/preposition
 * prefixes, so «التقرير» matches a record called «تقرير المشروع».
 */
const AR_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'ال']

const stem = (word) => {
  let result = String(word ?? '')
  for (const prefix of AR_PREFIXES) {
    if (result.startsWith(prefix) && result.length - prefix.length >= 3) {
      result = result.slice(prefix.length)
      break
    }
  }
  return result
}

const isStopWord = (token) => STOP_WORDS.has(token) || STOP_WORDS.has(stem(token))

/** Tokens of a message that can be used as a search keyword. */
export function queryTokens(message) {
  return tokensOf(normalizeText(message)).filter(
    (token) => token.length >= 2 && !isStopWord(token) && !/^\d+$/.test(token),
  )
}

const matchesRecord = (recordNormalised, tokens) => {
  const recordWords = tokensOf(recordNormalised)
  const recordStems = recordWords.map(stem)
  return tokens.some((token) => {
    const needle = stem(token)
    if (needle.length < 3) return false
    if (recordStems.includes(needle)) return true
    if (recordStems.some((word) => word.startsWith(needle))) return true
    return recordNormalised.includes(needle)
  })
}

const normalisedTitle = (title) => normalizeText(title).replace(/\s+/g, ' ')

/* ------------------------------------------------------------------ *
 * Formatters
 * ------------------------------------------------------------------ */

const countLabel = (count, one, two, many) => {
  if (count === 1) return one
  if (count === 2) return two
  return `${count} ${many}`
}

const taskLabel = (count) => countLabel(count, 'مهمة وحدة', 'زوز مهام', 'مهام')
const eventLabel = (count) => countLabel(count, 'موعد واحد', 'زوز مواعيد', 'مواعيد')
const fileLabel = (count) => countLabel(count, 'ملف واحد', 'زوز ملفات', 'ملفات')

const priorityLabel = (priority) => PRIORITY_LABELS[priority] || PRIORITY_LABELS.medium

function taskLine(task, today) {
  const parts = [`«${task.title}»`]
  if (task.due) {
    const relative = relativeLabel(task.due, today)
    parts.push(`آخر أجل ${relative}${task.time ? ` على ${task.time}` : ''}`)
  } else {
    parts.push('بلا تاريخ آخر أجل')
  }
  parts.push(`أولوية ${priorityLabel(task.priority)}`)
  return `• ${parts.join(' — ')}`
}

function eventLine(event, today) {
  const when = event.time ? `${event.time} — ` : ''
  const where = event.place ? ` (${event.place})` : ''
  return `• ${when}${event.title}${where} — ${relativeLabel(event.date, today)}`
}

const bullets = (lines) => lines.filter(Boolean).join('\n')

const isQuestion = (message) => /[?؟]/.test(String(message ?? ''))

/* ------------------------------------------------------------------ *
 * Task / event / file selection helpers
 * ------------------------------------------------------------------ */

const sortByTimeThenTitle = (a, b) =>
  (a.time || '99:99').localeCompare(b.time || '99:99') || a.title.localeCompare(b.title)

const pendingTasks = (data) => data.tasks.filter((task) => !task.done)
const doneTasks = (data) => data.tasks.filter((task) => task.done)

const isOverdue = (task, today) => Boolean(task.due) && !task.done && task.due < today

function findTasks(data, tokens) {
  if (tokens.length === 0) return []
  return data.tasks
    .filter((task) => matchesRecord(normalisedTitle(task.title), tokens))
    .sort((a, b) => Number(a.done) - Number(b.done) || a.title.localeCompare(b.title))
}

function findEvents(data, tokens) {
  if (tokens.length === 0) return []
  return data.events
    .filter((event) => matchesRecord(normalisedTitle(event.title), tokens))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
}

function findFiles(data, tokens) {
  if (tokens.length === 0) return []
  return data.files
    .filter((file) => matchesRecord(normalisedTitle(file.name), tokens))
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || '') || a.name.localeCompare(b.name))
}

/** Parses a date the user typed: ISO, "12 ديسمبر", or a weekday name. */
function parseDateFromText(normalised, data, raw = '') {
  // ISO dates keep their dashes in the RAW text — normalisation turns them into
  // spaces, so match them before looking at the normalised form.
  const rawIso = String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (rawIso) {
    const candidate = `${rawIso[1]}-${rawIso[2].padStart(2, '0')}-${rawIso[3].padStart(2, '0')}`
    if (isValidIso(candidate)) return candidate
  }

  const iso = normalised.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (iso && isValidIso(iso[0])) return iso[0]

  const monthNames = MONTHS.map((month) => normalizeText(month))
  const dayMonth = normalised.match(/(\d{1,2})\s+([\p{L}]+)/u)
  if (dayMonth) {
    const monthIndex = monthNames.indexOf(dayMonth[2])
    if (monthIndex >= 0) {
      const day = Number(dayMonth[1])
      const year = Number(data.today.slice(0, 4))
      if (day >= 1 && day <= 31) {
        const candidate = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        if (isValidIso(candidate)) return candidate
      }
    }
  }

  const weekdayNames = WEEKDAYS.map((day) => normalizeText(day))
  for (let index = 0; index < weekdayNames.length; index += 1) {
    if (normalised.includes(weekdayNames[index])) {
      // The next occurrence of that weekday, today included.
      const delta = (index - weekdayIndex(data.today) + 7) % 7
      return addDaysIso(data.today, delta)
    }
  }

  if (hasAny(normalised, V.today)) return data.today
  if (hasAny(normalised, V.tomorrow)) return addDaysIso(data.today, 1)
  if (normalised.includes('بعد غدوه') || normalised.includes('بعد غدا')) {
    return addDaysIso(data.today, 2)
  }
  return ''
}

/** Extracts a task title from a create request, keeping the user's spelling. */
function extractTitle(message) {
  const raw = String(message ?? '')
  const kept = raw
    .split(/\s+/)
    .filter(Boolean)
    .filter((word) => {
      const normalised = normalizeText(word)
      if (!normalised) return false
      if (STOP_WORDS.has(normalised)) return false
      if (/^\d{1,2}([:h]\d{2})?$/.test(word.replace(/[^0-9:h]/gi, ''))) return false
      if (/^\d{1,2}([:h]\d{2})?$/.test(normalised)) return false
      if (V.today.includes(normalised) || V.tomorrow.includes(normalised)) return false
      return true
    })
  return kept.join(' ').replace(/^[\s«»"'،.-]+|[\s«»"'،.-]+$/g, '').slice(0, 160)
}

function extractPriority(normalised) {
  if (hasAny(normalised, ['عاليه', 'مستعجله', 'urgent', 'ضروري', 'high'])) return 'high'
  if (hasAny(normalised, ['ضعيفه', 'بسيطه', 'low'])) return 'low'
  return 'medium'
}

function extractTime(normalised, raw = '') {
  // Colons are punctuation, so normalisation already replaced them with spaces.
  // Read the clock time from the raw message so minutes survive.
  const explicit = String(raw ?? '').match(/(\d{1,2}):(\d{2})/) || normalised.match(/(\d{1,2}):(\d{2})/)
  if (explicit) {
    const candidate = `${String(Number(explicit[1])).padStart(2, '0')}:${explicit[2]}`
    if (TIME_RE.test(candidate)) return candidate
  }
  const spaced = normalised.match(/(?:على|الساعه|في)\s*(\d{1,2})\s+(\d{2})\b/)
  if (spaced) {
    const candidate = `${String(Number(spaced[1])).padStart(2, '0')}:${spaced[2]}`
    if (TIME_RE.test(candidate)) return candidate
  }
  const hour = normalised.match(/(?:على|الساعه|الساعة|في)\s*(\d{1,2})\b/)
  if (hour) {
    const value = Number(hour[1])
    if (value >= 0 && value <= 23) return `${String(value).padStart(2, '0')}:00`
  }
  return ''
}

/* ------------------------------------------------------------------ *
 * Intent detection
 * ------------------------------------------------------------------ */

/**
 * @param {string} message raw user message
 * @param {object} data sanitised snapshot
 * @returns {{intent: string, params: object}|null} null when unsupported
 */
export function detectIntent(message, data) {
  const normalised = normalizeText(message)
  if (!normalised) return null
  const question = isQuestion(message)

  // A request for live web data is never answered from local records.
  if (hasAny(normalised, V.web)) return null

  const hasTasks = hasAny(normalised, V.taskNoun)
  const hasEvents = hasAny(normalised, V.eventNoun) || hasWord(normalised, V.eventWord)
  const hasFiles = hasAny(normalised, V.fileNoun)
  const hasCount = hasWord(normalised, V.count)
  const wantsToday = hasAny(normalised, V.today)
  const wantsTomorrow = hasAny(normalised, V.tomorrow)
  const wantsWeek = hasAny(normalised, V.week)

  const tokens = queryTokens(message)
  const dateInText = parseDateFromText(normalised, data, message)

  // ---- capabilities / help -------------------------------------------------
  if (hasAny(normalised, V.help)) return { intent: 'help', params: {} }

  // ---- automatic rescheduling of the stored plan (never without confirmation) -
  if (hasAny(normalised, V.reschedule)) return { intent: 'planner_reschedule', params: {} }

  // ---- safe actions (delete first: it is the destructive one) --------------
  if (hasAny(normalised, V.delete)) {
    if (hasEvents && !hasTasks) return { intent: 'event_delete', params: { tokens } }
    if (hasTasks || tokens.length > 0) return { intent: 'task_delete', params: { tokens } }
  }

  if (hasAny(normalised, V.create) && !hasFiles && !hasEvents) {
    return {
      intent: 'task_create',
      params: {
        title: extractTitle(message),
        due: dateInText || '',
        time: extractTime(normalised, message),
        priority: extractPriority(normalised),
      },
    }
  }

  if (
    hasAny(normalised, V.completeAction) &&
    !question &&
    (hasTasks || tokens.length > 0) &&
    !hasAny(normalised, ['تكم', 'مكمله'])
  ) {
    return { intent: 'task_complete', params: { tokens } }
  }

  if (hasAny(normalised, V.edit) && tokens.length > 0 && (hasTasks || dateInText)) {
    return { intent: 'task_reschedule', params: { tokens, due: dateInText } }
  }

  // ---- daily organisation --------------------------------------------------
  if (hasAny(normalised, V.plan)) return { intent: 'daily_plan', params: {} }
  // Free-time questions mention today/tomorrow and must win over the overview.
  if (hasAny(normalised, V.freeTime)) return { intent: 'free_time', params: {} }

  // ---- daily overview ------------------------------------------------------
  if (
    hasAny(normalised, V.summary) ||
    (wantsToday && !hasFiles && !hasEvents && !hasCount && !hasTasks && !hasAny(normalised, V.next) && !question)
  ) {
    return { intent: 'daily_overview', params: {} }
  }
  if (
    wantsTomorrow &&
    !hasTasks &&
    !hasEvents &&
    !hasFiles &&
    !hasCount &&
    !hasAny(normalised, V.deadline)
  ) {
    return { intent: 'daily_overview', params: { date: addDaysIso(data.today, 1) } }
  }

  // ---- files ---------------------------------------------------------------
  if (hasFiles) {
    if (hasAny(normalised, V.recent)) return { intent: 'files_recent', params: {} }
    if (tokens.length > 0 && !hasCount) return { intent: 'files_search', params: { tokens } }
    if (hasCount || tokens.length === 0) return { intent: 'files_count', params: {} }
  }

  // ---- events --------------------------------------------------------------
  if (hasEvents || (wantsToday && hasEvents)) {
    if (hasAny(normalised, V.freeTime)) return { intent: 'free_time', params: {} }
    if (hasAny(normalised, V.next)) return { intent: 'next_event', params: {} }
    if (dateInText && dateInText !== data.today && !wantsToday && !wantsTomorrow && !wantsWeek) {
      return { intent: 'events_by_date', params: { date: dateInText } }
    }
    if (wantsTomorrow) return { intent: 'events_tomorrow', params: {} }
    if (wantsWeek) return { intent: 'events_week', params: {} }
    if (wantsToday) return { intent: 'events_today', params: {} }
    if (tokens.length > 0 && !hasCount) return { intent: 'events_search', params: { tokens } }
    if (hasCount) return { intent: 'events_today', params: {} }
  }

  if (hasAny(normalised, V.next) && (hasEvents || hasTasks)) return { intent: 'next_event', params: {} }

  // ---- tasks ---------------------------------------------------------------
  if (hasAny(normalised, V.deadline) && tokens.length > 0) {
    return { intent: 'task_deadline', params: { tokens } }
  }

  if (hasAny(normalised, V.overdue)) return { intent: 'tasks_overdue', params: {} }
  if (hasAny(normalised, V.highPriority)) return { intent: 'tasks_high_priority', params: {} }

  if (hasAny(normalised, V.done) && !hasAny(normalised, V.doneNegation) && tokens.length > 0) {
    return { intent: 'task_status', params: { tokens } }
  }

  if (hasTasks || hasCount || hasAny(normalised, V.pending)) {
    if (wantsTomorrow) return { intent: 'tasks_due', params: { range: 'tomorrow' } }
    if (wantsWeek) return { intent: 'tasks_due', params: { range: 'week' } }
    if (wantsToday) return { intent: 'tasks_due', params: { range: 'today' } }
    if (hasAny(normalised, V.pending) || hasCount) return { intent: 'tasks_pending', params: {} }
    if (tokens.length > 0) return { intent: 'tasks_search', params: { tokens } }
    return { intent: 'tasks_pending', params: {} }
  }

  // A bare keyword with no noun: search tasks, but only if something matches.
  if (tokens.length > 0 && findTasks(data, tokens).length > 0) {
    return { intent: 'tasks_search', params: { tokens } }
  }

  return null
}

/* ------------------------------------------------------------------ *
 * Answer builders
 * ------------------------------------------------------------------ */

function answerDailyOverview(data, date = data.today) {
  const { today } = data
  const target = isValidIso(date) ? date : today
  const todayTasks = data.tasks.filter((task) => task.due === target).sort(sortByTimeThenTitle)
  const doneToday = todayTasks.filter((task) => task.done)
  const pendingToday = todayTasks.filter((task) => !task.done)
  const overdue = data.tasks.filter((task) => isOverdue(task, today))
  const todayEvents = data.events.filter((event) => event.date === target).sort(sortByTimeThenTitle)

  const lines = [`ملخّص ${formatLongIso(target)}:`]

  if (todayTasks.length === 0) {
    lines.push('• ما فماش مهام مسجّلة بآخر أجل اليوم.')
  } else {
    lines.push(
      `• المهام تع اليوم: ${taskLabel(todayTasks.length)} — ${doneToday.length} تكمّلت و ${pendingToday.length} مازالت باقية.`,
    )
    for (const task of pendingToday.slice(0, 5)) {
      lines.push(`  ${taskLine(task, today)}`)
    }
    if (pendingToday.length > 5) lines.push(`  • و ${pendingToday.length - 5} مهام أخرى.`)
  }

  if (todayEvents.length === 0) {
    lines.push('• ما فماش مواعيد مسجّلة اليوم.')
  } else {
    lines.push(`• المواعيد تع اليوم: ${eventLabel(todayEvents.length)}.`)
    for (const event of todayEvents.slice(0, 5)) lines.push(`  ${eventLine(event, today)}`)
    if (todayEvents.length > 5) lines.push(`  • و ${todayEvents.length - 5} مواعيد أخرى.`)
  }

  if (target === today && overdue.length > 0) {
    lines.push(`⚠️ عندك ${taskLabel(overdue.length)} فاتت آجالها و مازالت ما تكمّلتش.`)
  }

  if (todayTasks.length === 0 && todayEvents.length === 0) {
    return `ملخّص ${formatLongIso(target)}:\nما فماش مهام ولا مواعيد مسجّلين ${target === today ? 'لليوم' : `لـ ${relativeLabel(target, today)}`}. نهارك حر 🌿`
  }

  lines.push('تحب نرتّبلك أولويات اليوم؟ اكتب: كيفاش ننظّم نهاري؟')
  return bullets(lines)
}

function answerTasksPending(data) {
  const pending = pendingTasks(data).sort(
    (a, b) => PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority],
  )
  if (data.tasks.length === 0) return 'ما فماش مهام مسجّلة توّا. زيد مهمة من صفحة المهام ولا قولّي: زيد مهمة…'
  if (pending.length === 0) {
    return `برافو 🎉 كل المهام (${data.tasks.length}) تكمّلت. ما فماش حتى مهمة باقية.`
  }
  const lines = [
    `عندك ${taskLabel(pending.length)} ما تكمّلتش من جملة ${data.tasks.length} مهام مسجّلة.`,
    ...pending.slice(0, 6).map((task) => taskLine(task, data.today)),
  ]
  if (pending.length > 6) lines.push(`• و ${pending.length - 6} مهام أخرى.`)
  return bullets(lines)
}

function answerTasksDue(data, range) {
  const { today } = data
  const bounds =
    range === 'tomorrow'
      ? { from: addDaysIso(today, 1), to: addDaysIso(today, 1), label: 'غدوة' }
      : range === 'week'
        ? { from: startOfWeek(today), to: endOfWeek(today), label: 'هذا الأسبوع' }
        : { from: today, to: today, label: 'اليوم' }

  const due = data.tasks
    .filter((task) => !task.done && task.due >= bounds.from && task.due <= bounds.to)
    .sort((a, b) => `${a.due} ${a.time}`.localeCompare(`${b.due} ${b.time}`))

  if (due.length === 0) {
    return `ما فماش مهام ما تكمّلتش آخر أجلها ${bounds.label} (${bounds.from === bounds.to ? formatLongIso(bounds.from) : `${formatIso(bounds.from)} — ${formatIso(bounds.to)}`}).`
  }

  const lines = [`${taskLabel(due.length)} آخر أجلها ${bounds.label}:`]
  for (const task of due.slice(0, 8)) lines.push(taskLine(task, today))
  if (due.length > 8) lines.push(`• و ${due.length - 8} مهام أخرى.`)
  return bullets(lines)
}

function answerTasksHighPriority(data) {
  const high = pendingTasks(data)
    .filter((task) => task.priority === 'high')
    .sort((a, b) => `${a.due || '9999'} ${a.time}`.localeCompare(`${b.due || '9999'} ${b.time}`))

  if (high.length === 0) {
    return 'ما فماش مهام بأولوية عالية ما تكمّلتش توّا. كل المهام المهمة تكمّلت ولا ما فماش مسجّلين.'
  }
  return bullets([
    `عندك ${taskLabel(high.length)} بأولوية عالية مازالت ما تكمّلتش:`,
    ...high.slice(0, 8).map((task) => taskLine(task, data.today)),
  ])
}

function answerTasksOverdue(data) {
  const { today } = data
  const overdue = data.tasks
    .filter((task) => isOverdue(task, today))
    .sort((a, b) => `${a.due}`.localeCompare(`${b.due}`))

  if (overdue.length === 0) return 'ما فماش مهام فاتت آجالها 👌 كل شي في وقتو.'
  return bullets([
    `عندك ${taskLabel(overdue.length)} فاتت آجالها و مازالت ما تكمّلتش:`,
    ...overdue.slice(0, 8).map((task) => {
      const days = Math.abs(dayDiff(task.due, today))
      const when = days === 1 ? 'فاتها نهار' : `فاتتها ${days} أيام`
      return `• «${task.title}» — آخر أجل ${formatIso(task.due)} (${when})`
    }),
  ])
}

function answerTaskStatus(data, tokens) {
  const matches = findTasks(data, tokens)
  if (matches.length === 0) {
    return `ما لقيتش مهمة فيها «${tokens.join(' ')}». تحقّق من الاسم ولا اكتب كلمة من عنوان المهمة.`
  }
  if (matches.length > 3) {
    return bullets([
      `لقيت ${taskLabel(matches.length)} فيهم «${tokens.join(' ')}». حدّد أكثر:`,
      ...matches.slice(0, 4).map((task) => `• «${task.title}»${task.done ? ' — تكمّلت' : ' — مازالت باقية'}`),
    ])
  }
  return bullets(
    matches.map((task) => {
      if (task.done) {
        return `«${task.title}» تكمّلت ✅${task.due ? ` — كان آخر أجلها ${formatIso(task.due)}` : ''}.`
      }
      return `«${task.title}» مازالت ما تكمّلتش ❌${task.due ? ` — آخر أجلها ${relativeLabel(task.due, data.today)}${task.time ? ` على ${task.time}` : ''}` : ' — بلا تاريخ آخر أجل'}.`
    }),
  )
}

function answerTaskDeadline(data, tokens) {
  const matches = findTasks(data, tokens)
  if (matches.length === 0) {
    return `ما لقيتش مهمة اسمها «${tokens.join(' ')}». قولّي اسم أقرب للمهمة اللي تقصدها.`
  }
  if (matches.length > 3) {
    return bullets([
      `فمّا ${taskLabel(matches.length)} فيهم «${tokens.join(' ')}». أمّال أي واحدة تقصد؟`,
      ...matches.slice(0, 4).map((task) => `• «${task.title}» — ${task.due ? formatIso(task.due) : 'بلا تاريخ'}`),
    ])
  }
  return bullets(
    matches.map((task) => {
      if (!task.due) return `«${task.title}» ما عندهاش تاريخ آخر أجل مسجّل.`
      const overdue = isOverdue(task, data.today) ? ' ⚠️ فات أجلها' : ''
      return `آخر أجل متاع «${task.title}»: ${formatLongIso(task.due)} (${relativeLabel(task.due, data.today)})${task.time ? ` على ${task.time}` : ''}${overdue}.`
    }),
  )
}

function answerTasksSearch(data, tokens) {
  const matches = findTasks(data, tokens)
  if (tokens.length === 0) return 'قولّي كلمة من اسم المهمة اللي تقصدها.'
  if (matches.length === 0) {
    return `ما لقيتش حتى مهمة فيها «${tokens.join(' ')}» من جملة ${data.tasks.length} مهام مسجّلة.`
  }
  const lines = [`لقيت ${taskLabel(matches.length)} فيهم «${tokens.join(' ')}»:`]
  for (const task of matches.slice(0, 8)) {
    const status = task.done ? '✅ تكمّلت' : '⏳ مازالت'
    lines.push(`${taskLine(task, data.today)} — ${status}`)
  }
  if (matches.length > 8) lines.push(`• و ${matches.length - 8} مهام أخرى.`)
  return bullets(lines)
}

function answerEventsForDate(data, date, label) {
  const events = data.events.filter((event) => event.date === date).sort(sortByTimeThenTitle)
  if (events.length === 0) return `ما فماش مواعيد مسجّلة ${label} (${formatLongIso(date)}).`
  return bullets([
    `المواعيد ${label} (${formatLongIso(date)}): ${eventLabel(events.length)}`,
    ...events.map((event) => eventLine(event, data.today)),
  ])
}

function answerEventsWeek(data) {
  const { today } = data
  const from = startOfWeek(today)
  const to = endOfWeek(today)
  const events = data.events
    .filter((event) => event.date >= from && event.date <= to)
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))

  if (events.length === 0) {
    return `ما فماش مواعيد مسجّلة هذا الأسبوع (${formatIso(from)} — ${formatIso(to)}).`
  }
  const lines = [`مواعيد هذا الأسبوع (${formatIso(from)} — ${formatIso(to)}): ${eventLabel(events.length)}`]
  let currentDate = ''
  for (const event of events) {
    if (event.date !== currentDate) {
      currentDate = event.date
      lines.push(`${formatLongIso(event.date)}:`)
    }
    lines.push(`  • ${event.time ? `${event.time} — ` : ''}${event.title}${event.place ? ` (${event.place})` : ''}`)
  }
  return bullets(lines)
}

function answerNextEvent(data) {
  // Reference date is the snapshot's local "today" (what the user sees); the
  // clock only matters for same-day ordering, and only when that day is really
  // today — otherwise a snapshot taken on another date would look empty.
  const now = nowFor(data)
  const reference = data.today
  const sameDay = reference === now.iso
  const upcoming = data.events
    .filter((event) => {
      if (event.date > reference) return true
      if (event.date < reference) return false
      if (!event.time || !sameDay) return true
      const start = timeToMinutes(event.time)
      return start === null ? true : start >= now.minutes
    })
    .sort((a, b) => `${a.date} ${a.time || '00:00'}`.localeCompare(`${b.date} ${b.time || '00:00'}`))

  if (upcoming.length === 0) return 'ما فماش مواعيد جايّة مسجّلة في الأجندة.'
  const next = upcoming[0]
  const when = next.date === reference ? 'اليوم' : relativeLabel(next.date, reference)
  return `أقرب موعد: «${next.title}» — ${when}${next.time ? ` على ${next.time}` : ' (بلا توقيت مسجّل)'}${next.place ? ` في ${next.place}` : ''}.`
}

function answerEventsSearch(data, tokens) {
  const matches = findEvents(data, tokens)
  if (matches.length === 0) {
    return `ما لقيتش موعد فيه «${tokens.join(' ')}» من جملة ${data.events.length} مواعيد مسجّلة.`
  }
  return bullets([
    `لقيت ${eventLabel(matches.length)} فيهم «${tokens.join(' ')}»:`,
    ...matches.slice(0, 8).map((event) => eventLine(event, data.today)),
  ])
}

function answerFreeTime(data) {
  const { today } = data
  const todayEvents = data.events.filter((event) => event.date === today)
  const timed = todayEvents.filter((event) => event.time).sort(sortByTimeThenTitle)

  if (todayEvents.length === 0) {
    return 'ما فماش مواعيد مسجّلة اليوم، يعني النهار كامل حر — حسب المواعيد المسجّلة في الأجندة فقط.'
  }
  if (timed.length === 0) {
    return `فمّا ${eventLabel(todayEvents.length)} اليوم أما ما عندهمش توقيت مسجّل، فما نجمناش نحسبولك الوقت الفارغ بثقة.`
  }

  const DAY_START = 8 * 60
  const DAY_END = 20 * 60
  const gaps = []
  let cursor = DAY_START

  for (const event of timed) {
    const start = timeToMinutes(event.time)
    if (start === null) continue
    if (start - cursor >= 30) gaps.push([cursor, start])
    const assumedDuration = 60
    cursor = Math.max(cursor, start + assumedDuration)
  }
  if (DAY_END - cursor >= 30) gaps.push([cursor, DAY_END])

  if (gaps.length === 0) {
    return `ما فماش فراغ واضح اليوم بين 08:00 و 20:00 حسب ${eventLabel(timed.length)} مسجّلين.`
  }

  const lines = [
    `الوقت الفارغ اليوم (محسوب من المواعيد المسجّلة فقط، بين 08:00 و 20:00، و كل موعد محسوب ساعة):`,
    ...gaps.map(([from, to]) => `• من ${minutesToTime(from)} لـ ${minutesToTime(to)}`),
    'ملاحظة: هذا تقدير على الأجندة فقط — التنقّل و الراحة ما محسوبينش.',
  ]
  return bullets(lines)
}

function answerFilesCount(data) {
  if (data.files.length === 0) return 'ما فماش ملفات مخزّنة توّا.'
  const perFolder = data.folders
    .map((folder) => ({
      name: folder.name,
      count: data.files.filter((file) => file.folderId === folder.id).length,
    }))
    .filter((entry) => entry.count > 0)

  const lines = [`عندك ${fileLabel(data.files.length)} مخزّنين في نايرو.`]
  if (perFolder.length > 0) {
    lines.push('التوزيع على المجلّدات:')
    for (const entry of perFolder) lines.push(`• ${entry.name}: ${entry.count}`)
  }
  lines.push('نقرا الأسماء و التواريخ فقط — ما نقراوش محتوى الملفات.')
  return bullets(lines)
}

function answerFilesRecent(data) {
  if (data.files.length === 0) return 'ما فماش ملفات مخزّنة توّا.'
  const recent = [...data.files]
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''))
    .slice(0, 5)
  const lines = ['آخر الملفات اللي تزادو/تبدّلو:']
  for (const file of recent) {
    lines.push(
      `• ${file.name}${file.updated ? ` — ${relativeLabel(file.updated, data.today)}` : ' — بلا تاريخ مسجّل'}`,
    )
  }
  lines.push('نقرا الأسماء و التواريخ فقط — ما نقراوش محتوى الملفات.')
  return bullets(lines)
}

function answerFilesSearch(data, tokens) {
  if (tokens.length === 0) return 'قولّي كلمة من اسم الملف اللي تقصدو.'
  const matches = findFiles(data, tokens)
  if (matches.length === 0) {
    return `ما لقيتش ملف فيه «${tokens.join(' ')}» من جملة ${data.files.length} ملفات مخزّنة.`
  }
  return bullets([
    `لقيت ${fileLabel(matches.length)} فيهم «${tokens.join(' ')}»:`,
    ...matches.slice(0, 8).map((file) => {
      const folder = data.folders.find((entry) => entry.id === file.folderId)
      return `• ${file.name}${folder ? ` — ${folder.name}` : ''}${file.updated ? ` — ${formatIso(file.updated)}` : ''}`
    }),
    'نقرا الأسماء و التواريخ فقط — ما نقراوش محتوى الملفات.',
  ])
}

/* ------------------------------------------------------------------ *
 * Smart Daily Planner (deterministic, no external AI API)
 * ------------------------------------------------------------------ */

const localNowMinutes = (snapshot) => {
  const offset = Number.isFinite(Number(snapshot.timezoneOffsetMinutes))
    ? Number(snapshot.timezoneOffsetMinutes)
    : 0
  const local = new Date(Date.now() - offset * 60000)
  return local.getUTCHours() * 60 + local.getUTCMinutes()
}

const plannerInput = (snapshot) => ({
  today: snapshot.today,
  nowMinutes:
    snapshot.nowMinutes === null || snapshot.nowMinutes === undefined
      ? localNowMinutes(snapshot)
      : snapshot.nowMinutes,
  tasks: snapshot.tasks,
  events: snapshot.events,
})

const rangeText = (start, end) => `${plannerMinutesToTime(start)}–${plannerMinutesToTime(end)}`

const UNSCHEDULED_REASONS = {
  day_over: 'وقت النهار وفى على البرنامج',
  too_long: 'المدة أطول من الوقت المتوفّر',
  no_time: 'ما فماش وقت كافي بين المواعيد',
}

function plannerAction(date, entries, removeEventIds = []) {
  return {
    type: 'apply_plan',
    needsConfirmation: true,
    date,
    entries: entries.map((item) => ({
      taskId: item.taskId,
      start: item.time,
      duration: item.duration,
    })),
    removeEventIds,
  }
}

function answerDailyPlan(data) {
  const plan = generatePlan(plannerInput(data))
  const lines = []
  lines.push(`خطّة ${formatIso(plan.date)} — نافذة النهار ${plan.window.time}–${plan.window.endTime}:`)

  const overviewBits = []
  if (plan.scheduledExisting.length > 0) overviewBits.push(`حصص برنامج مسجّلة: ${plan.scheduledExisting.length}`)
  if (plan.overdue.length > 0) overviewBits.push(`مهام متأخرة: ${plan.overdue.length}`)
  overviewBits.push(`مهام باقية اليوم: ${plan.proposal.length + plan.unscheduled.length}`)
  lines.push(`نظرة اليوم: ${overviewBits.join(' · ')}.`)
  lines.push(
    `الوقت المتاح: ${plan.totals.effectiveMinutes} دقيقة · محجوز للمقترح: ${plan.totals.plannedMinutes} دقيقة · راحات: ${plan.totals.breakMinutes} دقيقة · الوقت الحر: ${plan.totals.freeMinutes} دقيقة.`,
  )

  if (plan.calendarEvents.length > 0) {
    lines.push('المواعيد المثبتة اليوم (من الأجندة — ماشي اقتراح):')
    for (const event of plan.calendarEvents) {
      lines.push(`• ${rangeText(event.start, event.end)} — ${event.title}`)
    }
    lines.push('')
  } else {
    lines.push('ما فماش مواعيد مثبتة اليوم في الأجندة.')
  }

  if (plan.scheduledExisting.length > 0) {
    lines.push('حصص البرنامج المسجّلة من قبل (ما نعاودوش نقترحوها):')
    for (const entry of plan.scheduledExisting) {
      lines.push(`• ${rangeText(entry.start, entry.end)} — ${entry.title}`)
    }
    lines.push('')
  }

  const remaining = plan.proposal.length + plan.unscheduled.length
  if (remaining === 0) {
    lines.push('ما فماش مهام ولا مواعيد لليوم، فما عندي ما نرتّب توّا. زيد مهامك و نرجعو ننظّمو.')
    return { reply: bullets(lines), action: null, meta: { proposed: 0, unscheduled: 0 } }
  }

  if (plan.proposal.length > 0) {
    lines.push('ترتيب مقترح لمهام اليوم (اقتراح من نايرو، ماشي مواعيد مسجّلة):')
    plan.proposal.forEach((item, index) => {
      const tags = [priorityLabel(item.priority)]
      if (item.overdue) tags.push('آخر أجلها فات')
      else if (item.due === plan.date) tags.push('آخر أجل اليوم')
      if (item.durationEstimated) tags.push('مدة تقديرية')
      const late = item.pastDeadline ? ' ⚠️ بعد آخر أجلها' : ''
      lines.push(
        `${index + 1}. «${item.title}» — ${item.time}–${item.endTime} (${item.duration} د · ${tags.join(' · ')})${late}`,
      )
    })
    lines.push('')
  }

  if (plan.breaks.length > 0) {
    lines.push(`راحات مقترحة: ${plan.breaks.map((item) => `${item.time}–${item.endTime}`).join(' · ')}`)
  }

  if (plan.unscheduled.length > 0) {
    lines.push('ما لقيناش وقت ليها اليوم:')
    for (const item of plan.unscheduled) {
      lines.push(`• «${item.title}» — ${UNSCHEDULED_REASONS[item.reason] || 'ما لقيناش وقت ليها'}`)
    }
  }

  if (plan.staleEntries.length > 0) {
    lines.push('فمّا حصص قديمة في البرنامج ولّات ما صالحةش — قولّي «عاود جدول مهامي» باش تشوف التغييرات.')
  }

  for (const warning of plan.warnings) lines.push(`ℹ️ ${warning}`)
  for (const conflict of plan.conflicts) lines.push(`⚠️ ${conflict.message}`)

  lines.push('')
  lines.push('ما نخترعوش مهام ولا مواعيد. باش تسجّل المقترح في الأجندة أكّد تحت، أو من صفحة «المخطّط اليومي».')
  return {
    reply: bullets(lines),
    action: plan.proposal.length > 0 ? plannerAction(plan.date, plan.proposal, []) : null,
    meta: { proposed: plan.proposal.length, unscheduled: plan.unscheduled.length },
  }
}

function answerPlannerReschedule(data) {
  const proposal = rescheduleProposal(plannerInput(data))
  if (!proposal.hasChanges) {
    return {
      reply: bullets([
        'البرنامج المسجّل في الأجندة مازالو صالح حسب المعطيات الحالية — ما فماش تغيير لازم.',
        'المواعيد العادية ما نمسّوهاش. كان تبدّل شي مهمة ولا موعد، عاود اسألني.',
      ]),
      action: null,
      meta: { changes: 0 },
    }
  }
  const lines = [
    'لقيت تغييرات في البرنامج المسجّل (مقترح — ما طبّقنا شي):',
    ...proposal.changes.map((change) => `• ${change.message}`),
    '',
    'باش نطبّقو التغييرات أكّد تحت. المواعيد العادية في الأجندة ما نمسّوهاش.',
  ]
  return {
    reply: bullets(lines),
    action: plannerAction(proposal.date, proposal.entries, proposal.removeEventIds),
    meta: { changes: proposal.changes.length, counts: proposal.counts },
  }
}

function answerHelp() {
  return bullets([
    'نجم نجاوبك من معطياتك مباشرة (بلا ذكاء اصطناعي) على:',
    '• ملخّص النهار: «شنوة عندي اليوم؟»',
    '• المهام: «قداش فمّا مهام باقية؟» · «المهام المستعجلة» · «المهام المتأخرة» · «مهام غدوة» · «مهام هذا الأسبوع»',
    '• مهمة معيّنة: «وقتاش آخر أجل متاع التقرير؟» · «مهمة التقرير تكمّلت؟»',
    '• المواعيد: «مواعيدي اليوم» · «مواعيد غدوة» · «مواعيد هذا الأسبوع» · «أقرب موعد» · «الوقت الفارغ»',
    '• الملفات: «قداش عندي ملفات؟» · «آخر الملفات» · «ملفات الفاتورة»',
    '• المخطّط اليومي: «نظّم نهاري» · «كيفاش ننظّم نهاري؟» · «خطّط مهام اليوم» · «وريّني الوقت الفارغ» · «عاود جدول مهامي»',
    '• المخطّط يقترح توقيتات و راحات من المهام و المواعيد الحقيقية، و ما يسجّل شي في الأجندة كان ما تأكّدش.',
    '• و ننجم نزيد و نكمّل و نحيّد المهام: «زيد مهمة نخلص التقرير غدوة» · «كمّل مهمة التقرير» · «حيّد مهمة رتّب المكتب»',
  ])
}

/* ------------------------------------------------------------------ *
 * Actions
 * ------------------------------------------------------------------ */

function actionReplyCreate(params, data) {
  const missing = []
  if (!params.title) missing.push('اسم المهمة')
  if (missing.length > 0) {
    return {
      intent: 'task_create',
      clarification: true,
      reply: `باش نزيدلك مهمة، لازم نعرف ${missing.join(' و ')}. مثلاً: «زيد مهمة نخلّص التقرير غدوة على 17:00».`,
      action: null,
    }
  }

  const due = params.due || ''
  // Compare against the real "today", never the due date itself.
  const when = due ? `آخر أجل ${relativeLabel(due, data?.today || due)}` : 'بلا تاريخ آخر أجل'
  return {
    intent: 'task_create',
    clarification: false,
    reply: `نسجّللك مهمة جديدة: «${params.title}» — ${when}${params.time ? ` على ${params.time}` : ''}، أولوية ${priorityLabel(params.priority)}.`,
    action: {
      type: 'create_task',
      needsConfirmation: false,
      payload: {
        title: params.title,
        priority: params.priority,
        due,
        time: params.time || '',
      },
    },
  }
}

function resolveSingleTask(data, tokens, { done } = {}) {
  const matches = findTasks(data, tokens)
  if (matches.length === 0) {
    return {
      task: null,
      reply: `ما لقيتش مهمة فيها «${tokens.join(' ')}». قولّي اسم أقرب للمهمة.`,
      clarification: true,
    }
  }
  if (matches.length > 1) {
    return {
      task: null,
      reply: bullets([
        `فمّا ${taskLabel(matches.length)} فيهم «${tokens.join(' ')}». أمّال أي واحدة بالضبط؟`,
        ...matches.slice(0, 4).map((task) => `• «${task.title}»`),
      ]),
      clarification: true,
    }
  }
  const task = matches[0]
  if (done === true && task.done) {
    return { task: null, reply: `«${task.title}» تكمّلت قبل توّا، ما فماش حاجة نعملها.`, clarification: false }
  }
  return { task, reply: '', clarification: false }
}

function resolveSingleEvent(data, tokens) {
  if (tokens.length === 0) {
    return {
      event: null,
      reply: 'قولّي اسم الموعد اللي تحب تحيّده، مثال: «حيّد موعد اجتماع الفريق».',
      clarification: true,
    }
  }
  const matches = findEvents(data, tokens)
  if (matches.length === 0) {
    return {
      event: null,
      reply: `ما لقيتش موعد فيه «${tokens.join(' ')}». قولّي اسم أقرب للموعد.`,
      clarification: true,
    }
  }
  if (matches.length > 1) {
    return {
      event: null,
      reply: bullets([
        `فمّا ${eventLabel(matches.length)} فيهم «${tokens.join(' ')}». أمّال أي واحد بالضبط؟`,
        ...matches.slice(0, 4).map((event) => `• «${event.title}» — ${event.date}`),
      ]),
      clarification: true,
    }
  }
  return { event: matches[0], reply: '', clarification: false }
}

function buildAction(intent, data, params) {
  if (intent === 'task_create') return actionReplyCreate(params, data)

  if (intent === 'task_complete') {
    const resolved = resolveSingleTask(data, params.tokens, { done: true })
    if (!resolved.task) return { intent, reply: resolved.reply, clarification: resolved.clarification, action: null }
    const task = resolved.task
    return {
      intent,
      clarification: false,
      reply: `نسجّل المهمة «${task.title}» كمكمّلة.`,
      action: {
        type: 'complete_task',
        needsConfirmation: false,
        taskId: task.id,
        taskTitle: task.title,
        payload: { done: true },
      },
    }
  }

  if (intent === 'task_delete') {
    const resolved = resolveSingleTask(data, params.tokens)
    if (!resolved.task) return { intent, reply: resolved.reply, clarification: resolved.clarification, action: null }
    const task = resolved.task
    return {
      intent,
      clarification: false,
      reply: `متأكد تحب تحيّد المهمة «${task.title}»؟ الحذف ما يترجعش — أكّد ولا ألغي.`,
      action: {
        type: 'delete_task',
        needsConfirmation: true,
        taskId: task.id,
        taskTitle: task.title,
      },
    }
  }

  if (intent === 'event_delete') {
    const resolved = resolveSingleEvent(data, params.tokens)
    if (!resolved.event) return { intent, reply: resolved.reply, clarification: resolved.clarification, action: null }
    const event = resolved.event
    const when = `${formatLongIso(event.date)}${event.time ? ` على ${event.time}` : ''}`
    return {
      intent,
      clarification: false,
      reply: `متأكد تحب تحيّد الموعد «${event.title}» (${when})؟ الحذف ما يترجعش — أكّد ولا ألغي.`,
      action: {
        type: 'delete_event',
        needsConfirmation: true,
        eventId: event.id,
        eventTitle: event.title,
      },
    }
  }

  if (intent === 'task_reschedule') {
    const resolved = resolveSingleTask(data, params.tokens)
    if (!resolved.task) return { intent, reply: resolved.reply, clarification: resolved.clarification, action: null }
    if (!params.due) {
      return {
        intent,
        clarification: true,
        reply: `لأي نهار تحب تبدّل آخر أجل متاع «${resolved.task.title}»؟ قولّي: «بدّل آخر أجل متاع ${resolved.task.title} لغدوة».`,
        action: null,
      }
    }
    const task = resolved.task
    return {
      intent,
      clarification: false,
      reply: `نبدّل آخر أجل متاع «${task.title}» من ${task.due ? formatIso(task.due) : 'بلا تاريخ'} لـ ${formatLongIso(params.due)}.`,
      action: {
        type: 'reschedule_task',
        needsConfirmation: false,
        taskId: task.id,
        taskTitle: task.title,
        payload: { due: params.due },
      },
    }
  }

  return null
}

/* ------------------------------------------------------------------ *
 * Entry point
 * ------------------------------------------------------------------ */

/**
 * Answers a message from the user's own data, without any model call.
 *
 * @param {object} options
 * @param {string} options.message raw user message
 * @param {object} options.data raw snapshot from the visitor's browser
 * @param {boolean} [options.dataPresent] false when the browser sent no snapshot
 * @returns {{handled: boolean, intent: string|null, reply: string, action: object|null,
 *   clarification: boolean, meta: object}}
 */
export function answerQuestion({ message, data, dataPresent = true } = {}) {
  const empty = { handled: false, intent: null, reply: '', action: null, clarification: false, meta: {} }
  const text = clip(message, 2000)
  if (!text) return empty

  const snapshot = sanitizeData(data)
  const detected = detectIntent(text, snapshot)
  if (!detected) return empty

  if (!dataPresent) {
    return {
      handled: true,
      intent: detected.intent,
      reply:
        'ما وصلنيش معطياتك من التطبيق، فما نجمناش نجاوبك بثقة. عاود حمّل الصفحة (تحديث) و جرّب مرة أخرى.',
      action: null,
      clarification: true,
      meta: { reason: 'no_data' },
    }
  }

  const meta = {
    tasks: snapshot.tasks.length,
    events: snapshot.events.length,
    files: snapshot.files.length,
  }

  // ---- Smart Daily Planner (purely deterministic, never calls a model) ------
  if (detected.intent === 'daily_plan' || detected.intent === 'planner_reschedule') {
    const planned =
      detected.intent === 'planner_reschedule' ? answerPlannerReschedule(snapshot) : answerDailyPlan(snapshot)
    return {
      handled: true,
      intent: detected.intent,
      reply: clip(planned.reply, 4000),
      action: planned.action || null,
      clarification: false,
      meta: { ...meta, ...planned.meta },
    }
  }

  const actionIntents = ['task_create', 'task_complete', 'task_delete', 'task_reschedule', 'event_delete']
  if (actionIntents.includes(detected.intent)) {
    const built = buildAction(detected.intent, snapshot, detected.params)
    return {
      handled: true,
      intent: detected.intent,
      reply: built.reply,
      action: built.action || null,
      clarification: Boolean(built.clarification),
      meta,
    }
  }

  const { today, tasks, events, files } = snapshot
  let reply = ''

  switch (detected.intent) {
    case 'help':
      reply = answerHelp()
      break
    case 'daily_overview':
      reply = answerDailyOverview(snapshot, detected.params?.date)
      break
    case 'tasks_pending':
      reply = answerTasksPending(snapshot)
      break
    case 'tasks_due':
      reply = answerTasksDue(snapshot, detected.params.range)
      break
    case 'tasks_high_priority':
      reply = answerTasksHighPriority(snapshot)
      break
    case 'tasks_overdue':
      reply = answerTasksOverdue(snapshot)
      break
    case 'task_status':
      reply = answerTaskStatus(snapshot, detected.params.tokens)
      break
    case 'task_deadline':
      reply = answerTaskDeadline(snapshot, detected.params.tokens)
      break
    case 'tasks_search':
      reply = answerTasksSearch(snapshot, detected.params.tokens)
      break
    case 'events_today':
      reply = answerEventsForDate(snapshot, today, 'اليوم')
      break
    case 'events_tomorrow':
      reply = answerEventsForDate(snapshot, addDaysIso(today, 1), 'غدوة')
      break
    case 'events_week':
      reply = answerEventsWeek(snapshot)
      break
    case 'events_by_date':
      reply = answerEventsForDate(snapshot, detected.params.date, 'نهار')
      break
    case 'events_search':
      reply = answerEventsSearch(snapshot, detected.params.tokens)
      break
    case 'next_event':
      reply = answerNextEvent(snapshot)
      break
    case 'free_time':
      reply = answerFreeTime(snapshot)
      break
    case 'files_count':
      reply = answerFilesCount(snapshot)
      break
    case 'files_recent':
      reply = answerFilesRecent(snapshot)
      break
    case 'files_search':
      reply = answerFilesSearch(snapshot, detected.params.tokens)
      break
    default:
      return empty
  }

  const tokens = detected.params?.tokens || []
  const clarification =
    (detected.intent === 'tasks_search' && (tokens.length === 0 || findTasks(snapshot, tokens).length === 0)) ||
    (detected.intent === 'events_search' && (tokens.length === 0 || findEvents(snapshot, tokens).length === 0)) ||
    (detected.intent === 'files_search' && (tokens.length === 0 || findFiles(snapshot, tokens).length === 0))

  return {
    handled: true,
    intent: detected.intent,
    reply: clip(reply, 4000),
    action: null,
    clarification,
    meta: { ...meta, tokens, taskCount: tasks.length, eventCount: events.length, fileCount: files.length },
  }
}
