/**
 * NAYRO assistant client.
 *
 * The browser never talks to the AI provider and never sees an API key:
 * `generateReply` posts to the server endpoint /api/assistant/chat, which
 * holds the secret and calls the model.
 */

export const QUICK_PROMPTS = [
  'شنوة عندي اليوم؟',
  'قداش فمّا مهام باقية؟',
  'وريّني المواعيد تع هذا الأسبوع',
  'قداش عندي ملفات؟',
  'كيفاش ننظّم نهاري؟',
]

export const PRIORITY_LABELS = { high: 'عالية', medium: 'متوسطة', low: 'ضعيفة' }

const todayISO = () => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

const byDateAndTime = (a, b) =>
  `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`)

/** Compact snapshot of the user's data that the server can safely forward to the model. */
export function buildAssistantContext({ tasks = [], events = [], files = [], folders = [] } = {}) {
  const pendingFirst = [...tasks].sort((a, b) => Number(a.done) - Number(b.done))
  const folderCounts = folders.map((folder) => ({
    name: folder.name,
    count: files.filter((file) => file.folderId === folder.id).length,
  }))

  return {
    today: todayISO(),
    tasks: pendingFirst.map((task) => ({
      title: task.title,
      priority: PRIORITY_LABELS[task.priority] || 'متوسطة',
      due: task.due,
      time: task.time,
      category: task.category,
      done: Boolean(task.done),
    })),
    events: [...events]
      .filter((event) => (event.date || '') >= todayISO())
      .sort(byDateAndTime)
      .map((event) => ({
        title: event.title,
        date: event.date,
        time: event.time,
        place: event.place,
      })),
    files: { total: files.length, folders: folderCounts },
  }
}

class AssistantError extends Error {
  constructor(message, { code, status } = {}) {
    super(message)
    this.name = 'AssistantError'
    this.code = code || 'unknown'
    this.status = status || 0
  }
}

const OFFLINE_MESSAGE =
  'ما نجمناش نوصلو للسيرفر تع نايرو. تحقّق من الاتصال بالإنترنت و عاود جرّب.'

/**
 * Ask the model through the server endpoint. The server decides whether to use
 * Groq's built-in browser search and returns the sources it cited.
 * @returns {Promise<{reply: string, sources: Array<{title: string, url: string}>, search: {requested: boolean, used: boolean, unavailable: boolean}}>}
 * @throws {AssistantError} with a Tunisian-Arabic message ready to display
 */
export async function generateReply(text, context, history = []) {
  const message = String(text || '').trim()
  if (!message) return ''

  let response
  try {
    response = await fetch('/api/assistant/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, context, history }),
    })
  } catch {
    throw new AssistantError(OFFLINE_MESSAGE, { code: 'offline' })
  }

  const data = await response.json().catch(() => null)

  if (!response.ok || !data?.ok) {
    throw new AssistantError(data?.error?.message || OFFLINE_MESSAGE, {
      code: data?.error?.code,
      status: response.status,
    })
  }

  return {
    reply: data.reply,
    sources: Array.isArray(data.sources) ? data.sources : [],
    search: {
      requested: Boolean(data.search?.requested),
      used: Boolean(data.search?.used),
      unavailable: Boolean(data.search?.unavailable),
    },
  }
}
