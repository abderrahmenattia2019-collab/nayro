/**
 * Date helpers used across NAYRO.
 * The interface is Tunisian Arabic, so months use the local names
 * (جانفي، فيفري، ...) and weeks start on Monday.
 */

export const AR_MONTHS = [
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

export const AR_WEEKDAYS = ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد']
export const AR_WEEKDAYS_SHORT = ['اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت', 'أحد']

const DAY_MS = 24 * 60 * 60 * 1000

export function toISODate(date) {
  const d = new Date(date)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function todayISO() {
  return toISODate(new Date())
}

export function parseISODate(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number)
  return new Date(year || 1970, (month || 1) - 1, day || 1)
}

export function addDays(date, days) {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

export function weekdayIndex(date) {
  return (new Date(date).getDay() + 6) % 7
}

export function formatFullDate(date = new Date()) {
  const d = new Date(date)
  return `${AR_WEEKDAYS[weekdayIndex(d)]} ${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

export function formatShortDate(iso) {
  const d = parseISODate(iso)
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]}`
}

export function formatMonthLabel(date) {
  const d = new Date(date)
  return `${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

export function relativeDay(iso) {
  const diff = Math.round((parseISODate(iso) - parseISODate(todayISO())) / DAY_MS)
  if (diff === 0) return 'اليوم'
  if (diff === 1) return 'غدوة'
  if (diff === -1) return 'لبارح'
  if (diff === 2) return 'بعد غدوة'
  if (diff > 2 && diff < 8) return `بعد ${diff} أيام`
  if (diff < -1) return formatShortDate(iso)
  return formatShortDate(iso)
}

export function isToday(iso) {
  return iso === todayISO()
}

export function isPast(iso) {
  return iso < todayISO()
}

export function greetingForHour(hour = new Date().getHours()) {
  if (hour < 12) return 'صباح الخير'
  if (hour < 17) return 'نهارك زين'
  if (hour < 21) return 'مسا الخير'
  return 'سهرة زينة'
}

/**
 * Builds a 6x7 grid (Monday first) covering the given month.
 * Each cell: { iso, day, inMonth, isToday }
 */
export function buildMonthMatrix(year, month) {
  const first = new Date(year, month, 1)
  const offset = weekdayIndex(first)
  const start = addDays(first, -offset)
  const cells = []

  for (let i = 0; i < 42; i += 1) {
    const date = addDays(start, i)
    const iso = toISODate(date)
    cells.push({
      date,
      iso,
      day: date.getDate(),
      inMonth: date.getMonth() === month,
      isToday: iso === todayISO(),
    })
  }

  return cells
}

export function sortByDateAndTime(a, b) {
  if (a.date === b.date) return String(a.time || '').localeCompare(String(b.time || ''))
  return a.date < b.date ? -1 : 1
}
