/**
 * Local demo assistant.
 * It answers from the data already loaded in the app — no network call,
 * no API key, no paid service. Swap `generateReply` with a real provider later.
 */
import { formatShortDate, relativeDay, sortByDateAndTime, todayISO } from './date.js'
import { PRIORITIES } from '../data/sampleData.js'

export const QUICK_PROMPTS = [
  'شنوة عندي اليوم؟',
  'قداش فمّا مهام باقية؟',
  'وريّني المواعيد تع هذا الأسبوع',
  'قداش عندي ملفات؟',
  'كيفاش ننظّم نهاري؟',
]

const listTasks = (tasks, limit = 4) =>
  tasks
    .slice(0, limit)
    .map((task) => `• ${task.title}${task.time ? ` (${task.time})` : ''} — أولوية ${
      PRIORITIES[task.priority]?.label || 'متوسطة'
    }`)
    .join('\n')

const countLine = (tasks) => {
  const pending = tasks.filter((t) => !t.done).length
  const done = tasks.filter((t) => t.done).length
  return `عندك ${pending} مهمة باقية و ${done} مكمّلة.`
}

export function generateReply(rawInput, context) {
  const text = String(rawInput || '').trim()
  const lower = text.toLowerCase()
  const has = (...keys) => keys.some((key) => lower.includes(key))
  const { tasks = [], events = [], files = [], folders = [] } = context || {}

  if (!text) return 'اكتبلي حاجة صغيرة و أنا نعاونك بيها 🙂'

  if (has('سلام', 'أهلا', 'اهلا', 'هلا', 'صباح', 'مسا', 'بونجور', 'عسلامة', 'أهلاً')) {
    return `أهلا بيك 👋\nأنا نايرو، مساعدك الشخصي.\n${countLine(
      tasks,
    )}\nنجم نعاونك تorganizّي نهارك، نجاوبك على المهام و المواعيد، ولا نلوجلك في الملفات. شنوة تحب تبدا بيه؟`
  }

  if (has('مهم', 'مهام', 'تاسك', 'todo')) {
    const pending = tasks.filter((t) => !t.done)
    if (!pending.length) return 'برافو! ما فماش مهام باقية 🎉\nتحب نزيدلك مهمة جديدة؟ أمشي للقائمة تع المهام و اضغط "زيد مهمة".'
    return `هاذي المهام اللي باقية عليك (${pending.length}):\n${listTasks(
      pending,
      6,
    )}\n\nتحب تبدا بأول واحدة؟ تنجم تكمّلها من صفحة المهام.`
  }

  if (has('موعد', 'مواعيد', 'أجندة', 'اجندة', 'برنامج', 'نهار', 'يومي', 'يوم')) {
    const today = todayISO()
    const todayEvents = events.filter((e) => e.date === today).sort(sortByDateAndTime)
    const todayTasks = tasks.filter((t) => t.due === today && !t.done)

    if (!todayEvents.length && !todayTasks.length) {
      return 'اليوم ما فماش مواعيد ولا مهام مسجّلة.\nنهار خالي — فرصة ترتاح ولا تزيد حاجة جديدة في التقويم 🙂'
    }

    const parts = ['هاذي نظرة على نهارك اليوم:']
    if (todayEvents.length) {
      parts.push(
        `\n📅 المواعيد (${todayEvents.length}):`,
        ...todayEvents.map((e) => `• ${e.time} — ${e.title}${e.place ? ` (${e.place})` : ''}`),
      )
    }
    if (todayTasks.length) {
      parts.push(`\n✅ المهام (${todayTasks.length}):`, ...todayTasks.map((t) => `• ${t.title}`))
    }
    parts.push('\nنصيحة: خلّي المواعيد الثقيلة في الصباح و خلي المسا للراحة 🌙')
    return parts.join('\n')
  }

  if (has('أسبوع', 'اسبوع', 'تقويم', 'شهر', 'جاي', 'قادم')) {
    const upcoming = events
      .filter((e) => e.date >= todayISO())
      .sort(sortByDateAndTime)
      .slice(0, 5)
    if (!upcoming.length) return 'ما فماش مواعيد جاية في التقويم. تحب تزيد واحد؟'
    return `هاذي أقرب المواعيد الجاية:\n${upcoming
      .map((e) => `• ${relativeDay(e.date)} (${formatShortDate(e.date)}) ${e.time} — ${e.title}`)
      .join('\n')}\n\nكل شي موجود في صفحة التقويم.`
  }

  if (has('ملف', 'ملفات', 'مجلد', 'وثائق', 'صور')) {
    const totalSize = files.reduce((sum, file) => sum + (file.size || 0), 0)
    const biggest = [...files].sort((a, b) => b.size - a.size)[0]
    return `عندك ${files.length} ملف في ${folders.length} مجلد، الحجم الجملي حوالي ${(
      totalSize / 1024 / 1024
    ).toFixed(1)} مغ.\n${
      biggest ? `أكبر ملف هو "${biggest.name}".` : ''
    }\nتنجم تلوج على أي ملف من صفحة الملفات.`
  }

  if (has('زيد', 'أضف', 'اضف', 'سجّل', 'سجل')) {
    return 'باش تزيد حاجة جديدة:\n1) أمشي لصفحة "المهام" و اضغط "زيد مهمة".\n2) اكتب العنوان، الأولوية و التاريخ.\n3) اضغط "زيد المهمة" و تلقاها في القائمة توّا.\n\n(النسخة الأولى ما تنجمش تزيد من الشات، أما هذا جاي في التحديث الجاي 💡)'
  }

  if (has('كمّل', 'كمل', 'مكملة', 'مكمّلة', 'تقدم', 'تقدّم')) {
    const done = tasks.filter((t) => t.done).length
    const total = tasks.length
    const pct = total ? Math.round((done / total) * 100) : 0
    return `تقدّمك اليوم: ${done} من ${total} مهمة (${pct}%).\n${
      pct >= 70 ? 'برافو، نهار منتج! 🔥' : 'مازال شوية، كمّل وحدة وحدة و تفرح 💪'
    }`
  }

  if (has('شكرا', 'شكراً', 'يعيشك', 'مرسي', 'ثانكس')) {
    return 'يعيشك! 🌿\nأنا هنا وقت ما تحتاجني — تنجم تسألني على المهام، المواعيد ولا الملفات.'
  }

  return `ما فهمتش بالضبط، أما نجم نعاونك في:\n• المهام و الأولويات\n• مواعيد اليوم و الأسبوع\n• تنظيم الملفات\n• نصائح باش تنظّم نهارك\n\nجرّب مثلاً: "شنوة عندي اليوم؟" ولا "قداش فمّا مهام باقية؟"`
}
