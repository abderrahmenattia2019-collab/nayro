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

/**
 * Machine-readable snapshot for the server-side rule engine. Unlike
 * `buildAssistantContext` (readable labels for the model) this keeps the raw
 * values — real priorities, real ids, full records — so the deterministic
 * answers can be checked against the store and actions can target a task.
 * Only the caller's own records are ever included.
 */
export function buildRuleSnapshot({ tasks = [], events = [], files = [], folders = [] } = {}) {
  const now = new Date()
  return {
    today: todayISO(),
    // The user's own clock: local calendar date + local minutes since midnight,
    // so the deterministic planner never guesses from the server's timezone.
    timezoneOffsetMinutes: now.getTimezoneOffset(),
    nowMinutes: now.getHours() * 60 + now.getMinutes(),
    tasks: tasks.slice(0, 300).map((task) => ({
      id: task.id,
      title: task.title,
      priority: task.priority,
      due: task.due,
      time: task.time,
      due: task.due,
      duration: task.duration ?? null,
      done: Boolean(task.done),
    })),
    events: events.slice(0, 300).map((event) => ({
      id: event.id,
      title: event.title,
      date: event.date,
      time: event.time,
      endTime: event.endTime,
      place: event.place,
      duration: event.duration ?? null,
      source: event.source,
      taskId: event.taskId,
    })),
    files: files.slice(0, 600).map((file) => ({
      id: file.id,
      name: file.name,
      folderId: file.folderId,
      updated: file.updated,
    })),
    folders: folders.slice(0, 60).map((folder) => ({ id: folder.id, name: folder.name })),
  }
}

class AssistantError extends Error {
  constructor(message, { code, status, details } = {}) {
    super(message)
    this.name = 'AssistantError'
    this.code = code || 'unknown'
    this.status = status || 0
    // Rate-limit metadata from the server: { scope, retryAfterSeconds, retryAt }.
    this.details = details || null
    this.retryAfterSeconds = details?.retryAfterSeconds ?? null
  }
}

const OFFLINE_MESSAGE =
  'ما نجمناش نوصلو للسيرفر تع نايرو. تحقّق من الاتصال بالإنترنت و عاود جرّب.'

/** Shown only if the server reports a limit without its own wording. */
const RATE_LIMIT_FALLBACK_MESSAGE =
  'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ المتاح حالياً. جرّب بعد شوية، أو غدوة إذا كان الحدّ اليومي وفى. مهامك ومعلوماتك ما تضيعش.'

/**
 * Ask the model through the server endpoint. The server decides whether to use
 * Groq's built-in browser search, or — in `multi` mode — retrieve results from
 * the configured SearXNG instance first and only summarise them.
 * @param {object} [options] `searchMode`: 'auto' | 'multi' | 'off'; `language`: 'ar-TN' | 'en';
 *   `conversationId` continues a saved conversation instead of starting a new one.
 * @returns {Promise<{reply: string, sources: Array<{title: string, url: string, snippet?: string, engines?: string[]}>, search: object, conversationId: string|null, conversation: object|null, history: object|null}>}
 * @throws {AssistantError} with a message already localised by the server;
 *   rate-limit failures also carry `details`/`retryAfterSeconds`.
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
        // The caller's own records for the rule-based answers (no model).
        data: options.data || undefined,
        history,
        searchMode,
        language: options.language || undefined,
        // Optional: continue an existing conversation so the server appends to it.
        conversationId: options.conversationId || undefined,
      }),
    })
  } catch {
    throw new AssistantError(OFFLINE_MESSAGE, { code: 'offline' })
  }

  const data = await response.json().catch(() => null)

  if (!response.ok || !data?.ok) {
    const code = data?.error?.code
    const message =
      data?.error?.message || (code === 'quota_exceeded' ? RATE_LIMIT_FALLBACK_MESSAGE : OFFLINE_MESSAGE)
    throw new AssistantError(message, {
      code,
      status: response.status,
      details: data?.error?.details || null,
    })
  }

  return {
    reply: data.reply,
    sources: Array.isArray(data.sources) ? data.sources : [],
    // 'rules' means the server answered deterministically from the caller's own
    // records without calling the model; 'model' means it fell back to Groq.
    mode: data.mode || 'model',
    intent: data.intent || null,
    clarification: Boolean(data.clarification),
    // A proposed write (create/complete/reschedule/delete a task). The caller
    // applies it and only reports success after the store confirms it.
    action: data.action || null,
    // The server owns the conversation record; the header also arrives on error
    // responses, so a failed turn keeps its conversation id.
    conversationId: response.headers.get('X-Conversation-Id') || data.conversation?.id || null,
    conversation: data.conversation || null,
    history: data.history || null,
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
