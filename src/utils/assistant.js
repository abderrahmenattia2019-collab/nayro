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
 * Groq's built-in browser search, or — in `multi` mode — retrieve results from
 * the configured SearXNG instance first and only summarise them.
 * @param {object} [options] `searchMode`: 'auto' | 'multi' | 'off'; `language`: 'ar-TN' | 'en'
 * @returns {Promise<{reply: string, sources: Array<{title: string, url: string, snippet?: string, engines?: string[]}>, search: object}>}
 * @throws {AssistantError} with a Tunisian-Arabic message ready to display
 */
export async function generateReply(text, context, history = [], options = {}) {
  const message = String(text || '').trim()
  if (!message) return ''

  const searchMode = ['auto', 'multi', 'off'].includes(options.searchMode)
    ? options.searchMode
    : 'auto'

  let response
  try {
    response = await fetch('/api/assistant/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        context,
        history,
        searchMode,
        language: options.language || undefined,
      }),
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
      mode: data.search?.mode || searchMode,
      provider: data.search?.provider || 'groq_browser_search',
      requested: Boolean(data.search?.requested),
      used: Boolean(data.search?.used),
      unavailable: Boolean(data.search?.unavailable),
      fallback: Boolean(data.search?.fallback),
      fallbackReason: data.search?.fallbackReason || null,
      enginesUsed: Array.isArray(data.search?.enginesUsed) ? data.search.enginesUsed : [],
      enginesFailed: Array.isArray(data.search?.enginesFailed) ? data.search.enginesFailed : [],
      enginesMissing: Array.isArray(data.search?.enginesMissing) ? data.search.enginesMissing : [],
      allEnginesConfirmed: Boolean(data.search?.allEnginesConfirmed),
      resultsCount: Number(data.search?.resultsCount) || 0,
    },
  }
}

/**
 * Whether multi-engine search is ready on the server. Only the instance
 * hostname is returned — the URL, token and credentials stay server-side.
 * @returns {Promise<{configured: boolean, instance: string|null, engines: string[]}>}
 */
export async function fetchSearchStatus() {
  try {
    const response = await fetch('/api/search/status')
    const data = await response.json().catch(() => null)
    return {
      configured: Boolean(data?.configured),
      invalid: Boolean(data?.invalid),
      instance: typeof data?.instance === 'string' ? data.instance : null,
      engines: Array.isArray(data?.engines) ? data.engines : [],
    }
  } catch {
    return { configured: false, invalid: false, instance: null, engines: [] }
  }
}
