/**
 * NAYRO server.
 *
 * Serves the built website from ./dist (single-page-app fallback) and exposes
 * the AI assistant endpoint. The provider API key is read from the server
 * environment only — it is never bundled into the browser files.
 */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { setDefaultResultOrder } from 'node:dns'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { searchSearxng, searxConfig } from './server/searxng.js'
import { createHistoryStore, StoreError } from './server/historyStore.js'
import { answerQuestion } from './server/ruleAssistant.js'
import {
  checkDraft,
  generatePlan,
  rescheduleProposal,
  validateApply,
} from './server/planner.js'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const DEFAULT_ROOT = join(HERE, 'dist')

// Raised from 24KB: the chat request now also carries the caller's own data
// snapshot (tasks/events/files) so the rule engine can answer without a model.
const MAX_BODY_BYTES = 96 * 1024
const MAX_MESSAGE_CHARS = 2000
const MAX_HISTORY = 12
const UPSTREAM_TIMEOUT_MS = 25000

/** Groq free tier is OpenAI-compatible; override with AI_BASE_URL / AI_MODEL. */
const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1'
const DEFAULT_MODEL = 'openai/gpt-oss-120b'

/**
 * Groq built-in tool: browsing happens server-side at Groq (Exa-powered), so
 * there is no extra account, endpoint or key — only this tool declaration.
 * Supported by openai/gpt-oss-20b, openai/gpt-oss-120b and -safeguard-20b.
 */
const SEARCH_TOOL = { type: 'browser_search' }
const MAX_SOURCES = 6

/**
 * Wording that explicitly asks for a lookup. "اليوم" is deliberately excluded
 * so ordinary questions about the user's own day stay fast and cheap.
 */
const SEARCH_HINTS = [
  /ابحث|بحث|قلّي|قلي|قلّيلي|شوفلي|شوف لي|أخبار|اخبار|أحدث|احدث/i,
  /سعر|أسعار|اسعار|طقس|مناخ|مباراة|نتيجة|جوجل|إنترنت|انترنت|ويب|مصادر|مصدر/i,
  /\bsearch\b|\bgoogle\b|\blatest\b|\bnews\b|\bprice\b|\bweather\b|\bscore\b|\bcurrent\b|\bwhat'?s new\b/i,
]

/**
 * Some container networks advertise IPv6 without a working route to public
 * APIs, which makes the provider call fail instantly. Prefer IPv4 lookups.
 */
setDefaultResultOrder('ipv4first')

/**
 * The assistant shares this process with the website. A floating promise from an
 * AI/search call must never take the whole app down: log it and keep serving.
 */
process.on('unhandledRejection', (reason) => {
  console.error('[nayro] unhandled rejection (server stays up):', reason?.message || reason)
})

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/** User-facing (Tunisian Arabic) explanations for every failure mode. */
const ERRORS = {
  missing_key: {
    status: 503,
    message:
      'المساعد الذكي ما زال ما تفعّلش: مفتاح Groq ما تسجّلش في السيرفر.\nزيد المتغيّر GROQ_API_KEY في Settings → Environment variables (ماشي في الكود) و عاود جرّب.',
  },
  auth_error: {
    status: 503,
    message:
      'مفتاح Groq مرفوض من الخدمة. تحقّق من المفتاح في Settings → Environment variables و عاود جرّب.',
  },
  // The user-facing wording is localised in RATE_LIMIT_MESSAGES; this stays as
  // the plain fallback for the rare path that reports the code without detail.
  quota_exceeded: {
    status: 429,
    message:
      'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ المتاح حالياً. جرّب بعد شوية، أو غدوة إذا كان الحدّ اليومي وفى. مهامك ومعلوماتك ما تضيعش.',
  },
  network_error: {
    status: 503,
    message:
      'ما نجمناش نتواصلو مع خدمة الذكاء الاصطناعي. تحقّق من اتصال السيرفر بالإنترنت و عاود جرّب.',
  },
  timeout: {
    status: 503,
    message: 'خدمة الذكاء الاصطناعي تأخّرت برشا في الردّ. عاود جرّب بعد شوية.',
  },
  upstream_error: {
    status: 503,
    message: 'خدمة الذكاء الاصطناعي ردّت بخطأ. عاود جرّب بعد شوية.',
  },
  empty_reply: {
    status: 503,
    message: 'الخدمة ردّت بجواب خاوي. عاود صيغ السؤال و جرّب مرّة أخرى.',
  },
  search_unavailable: {
    status: 503,
    message:
      'البحث في الويب ما تفعّلش في هذا الحساب ولا في هذا النموذج توّا.\nما نجمناش نقلّبو على معطيات حديثة، و ما نعطيكش جواب مخترع.\nعاود جرّب بلا بحث، ولا تحقّق من صلاحيات المفتاح في Settings → Environment variables.',
  },
  searxng_not_configured: {
    status: 503,
    message:
      'البحث متعدد المحرّكات ما تفعّلش: السيرفر ما عندوش عنوان SearXNG.\nزيد المتغيّر SEARXNG_URL في Settings → Environment variables (ماشي في الكود) و عاود جرّب.',
  },
  searxng_invalid_config: {
    status: 503,
    message:
      'عنوان SearXNG (SEARXNG_URL) موش صحيح. لازم يبدا بـ http:// ولا https:// و يكون عنوان المثال متاعك بلا مسار زايد.',
  },
  searxng_json_disabled: {
    status: 503,
    message:
      'نسخة SearXNG هذي ما ترجّعش JSON: لازم تفعّل search.formats: [html, json] في settings.yml و تعاود تشغّل المثال.',
  },
  searxng_auth_error: {
    status: 503,
    message: 'نسخة SearXNG رفضت التصريح. تحقّق من SEARXNG_TOKEN ولا من كلمة السر اللي في العنوان.',
  },
  searxng_rate_limited: {
    status: 429,
    message:
      'نسخة SearXNG رفضت الطلبات برشا في وقت قصير. استنّى شوية و عاود جرّب، ولا حلّ limiter في settings.yml.',
  },
  searxng_unavailable: {
    status: 503,
    message:
      'ما نجمناش نوصلو لنسخة SearXNG توّا. عاود جرّب بعد شوية، ولا تحقّق من SEARXNG_URL و من الشبكة تع السيرفر.',
  },
  bad_request: {
    status: 400,
    message: 'الرسالة ما وصلتش مليحة للسيرفر. عاود اكتب سؤالك و ابعثو.',
  },
  method_not_allowed: {
    status: 405,
    message: 'الطريقة المستعملة ما مقبولةش في هذا العنوان.',
  },
}

const SYSTEM_PROMPT = `انت "نايرو"، مساعد شخصي ذكي داخل تطبيق NAYRO (Think Less. Organize More.).
قواعدك:
- جاوب بنفس لغة المستخدم: إذا كتب بالدارجة التونسية جاوبو بالدارجة التونسية الطبيعية، إذا كتب بالعربية الفصحى جاوبو بالفصحى، و إذا كتب بالفرنسية ولا الإنجليزية جاوبو بنفس اللغة.
- كون مختصر و مفيد و ودود: 2 إلى 5 جمل، و استعمل قائمة قصيرة كي يكون الجواب فيه تفاصيل.
- استعمل المعطيات الحقيقية اللي في "معطيات المستخدم" (المهام، المواعيد، الملفات) كي يكون السؤال عليها. اذكر عناوين و توقيتات حقيقية.
- ما تخترعش مهام ولا مواعيد ولا ملفات ما فماش في المعطيات. إذا المعطيات ناقصة قول ذلك بصراحة.
- إذا السؤال ما عندوش علاقة بالتنظيم ولا بالمهام، جاوب عادي و باختصار و رجّع الحديث للمساعدة في التنظيم.
- إذا السؤال يحتاج معطيات حديثة (أخبار، أسعار، طقس، نتيجة مباراة) ولا المستخدم طلب بحث، استعمل أداة browser_search قبل ما تجاوب و اذكر الروابط اللي لقيتها.
- ما تقولش بلي انت نموذج لغوي ولا تذكر اسم المزوّد. انت نايرو.
- ما تطلبش من المستخدم مفاتيح API ولا معطيات شخصية حساسة.`

const clip = (value, max) => String(value ?? '').slice(0, max)
const asArray = (value) => (Array.isArray(value) ? value : [])

function compactContext(raw) {
  const context = raw && typeof raw === 'object' ? raw : {}
  const files = context.files && typeof context.files === 'object' ? context.files : {}

  return {
    today: clip(context.today, 20),
    user: clip(context.user, 60),
    tasks: asArray(context.tasks)
      .slice(0, 25)
      .map((task) => ({
        title: clip(task?.title, 120),
        priority: clip(task?.priority, 20),
        due: clip(task?.due, 20),
        time: clip(task?.time, 10),
        category: clip(task?.category, 30),
        done: Boolean(task?.done),
      })),
    events: asArray(context.events)
      .slice(0, 20)
      .map((event) => ({
        title: clip(event?.title, 120),
        date: clip(event?.date, 20),
        time: clip(event?.time, 10),
        place: clip(event?.place, 80),
      })),
    files: {
      total: Number(files.total) || 0,
      folders: asArray(files.folders)
        .slice(0, 12)
        .map((folder) => ({ name: clip(folder?.name, 60), count: Number(folder?.count) || 0 })),
    },
  }
}

/**
 * Accepts keys pasted with wrapping quotes or an accidental `Bearer ` prefix,
 * which are the usual copy/paste artifacts from the provider console.
 */
function sanitizeKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/^bearer\s+/i, '')
    .trim()
}

function assistantConfig() {
  const key = sanitizeKey(process.env.GROQ_API_KEY || process.env.AI_API_KEY || '')
  return {
    key,
    configured: Boolean(key),
    baseUrl: (process.env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: (process.env.AI_MODEL || DEFAULT_MODEL).trim(),
  }
}

/** True when the message explicitly asks for a web lookup. */
function needsSearch(message) {
  const text = String(message || '')
  return SEARCH_HINTS.some((pattern) => pattern.test(text))
}

/** Drops provider citation markers (【2†L6-L10】) so the answer reads cleanly. */
function stripCitationMarkers(content) {
  return String(content ?? '')
    .replace(/【[^】]*】/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * Groq returns citations and executed tool results in several shapes
 * (message.citations, message.annotations[].url_citation, executed_tools[]
 * with search_results arrays or { results: [...] } wrappers). Walk them all and
 * keep only safe http(s) links, deduped and capped.
 */
function normalizeSources(...payloads) {
  const collected = []
  const push = (title, url) => {
    const clean = String(url || '').trim()
    if (!/^https?:\/\//i.test(clean)) return
    const existing = collected.find((item) => item.url === clean)
    if (existing) {
      // A later, richer title beats the bare hostname derived from a citation.
      if (title && existing.title === hostOf(clean)) existing.title = clip(title, 90)
      return
    }
    collected.push({ title: clip(title, 90) || hostOf(clean) || clean, url: clean })
  }

  const CONTAINERS = [
    'executed_tools',
    'results',
    'search_results',
    'citations',
    'annotations',
    'sources',
    'hits',
  ]
  const walk = (node, depth = 0) => {
    if (!node || depth > 6 || collected.length >= MAX_SOURCES * 4) return
    if (typeof node === 'string') {
      // Bare URL citations (message.citations: ['https://…']).
      if (/^https?:\/\//i.test(node.trim())) push('', node)
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node !== 'object') return

    // OpenAI/Groq style annotation wrappers.
    for (const key of ['url_citation', 'citation', 'source']) {
      if (node[key] && typeof node[key] === 'object') walk(node[key], depth + 1)
    }

    const url = node.url || node.link || node.uri || node.href
    if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
      push(node.title || node.name || node.heading || '', url)
    }

    for (const key of CONTAINERS) {
      if (node[key]) walk(node[key], depth + 1)
    }
  }

  for (const payload of payloads) walk(payload)
  return collected.slice(0, MAX_SOURCES)
}

/** A provider that refuses the tools payload cannot run a browser search. */
function isToolRejection(result) {
  if (result.ok) return false
  if (result.status !== 400 && result.status !== 422) return false
  return /browser_search|tool_choice|tool_use_failed|tool choice|did not call a tool|tools|not supported|unsupported/i.test(
    String(result.detail || ''),
  )
}

async function callProvider(config, payload) {
  try {
    const upstream = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })

    if (!upstream.ok) {
      const detail = (await upstream.text().catch(() => '')).slice(0, 400)
      // Only a header the provider actually sent becomes a retry time. A missing
      // header stays null so the UI never shows an invented reset.
      const retryAfter =
        parseRetryAfter(upstream.headers.get('retry-after')) ??
        parseResetHeader(upstream.headers.get('x-ratelimit-reset-requests'))
      return { ok: false, status: upstream.status, detail, retryAfter: Number.isFinite(retryAfter) ? retryAfter : null }
    }

    const data = await upstream.json().catch(() => null)
    return { ok: true, data }
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return {
      ok: false,
      transport: timedOut ? 'timeout' : 'network_error',
      reason: `${error?.name}: ${error?.message} ${error?.cause?.code || error?.cause?.message || ''}`.trim(),
    }
  }
}

function fail(code, extra = {}) {
  const known = ERRORS[code] || ERRORS.upstream_error
  return { ok: false, error: { code, message: known.message, ...extra } }
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/* ------------------------------------------------------------------ *
 * Free-tier rate limits (HTTP 429)
 * ------------------------------------------------------------------ */

/** Localised wording per exhausted window. `unknown` is the honest default. */
const RATE_LIMIT_MESSAGES = {
  'ar-TN': {
    minute:
      'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ المتاح في هذي الدقيقة. جرّب بعد شوية. مهامك ومعلوماتك ما تضيعش.',
    day: 'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ اليومي. جرّب غدوة. مهامك ومعلوماتك ما تضيعش.',
    unknown:
      'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ المتاح حالياً. جرّب بعد شوية، أو غدوة إذا كان الحدّ اليومي وفى. مهامك ومعلوماتك ما تضيعش.',
  },
  en: {
    minute:
      'The free AI allowance for this minute is used up. Try again in a moment. Your tasks and data are safe.',
    day: 'The free AI allowance for today is used up. Try again tomorrow. Your tasks and data are safe.',
    unknown:
      'The free AI allowance has been reached for now. Try again shortly, or tomorrow if the daily limit is used up. Your tasks and data are safe.',
  },
}

const RETRY_AFTER_MAX_SECONDS = 24 * 60 * 60

/** `retry-after` is delta-seconds or an HTTP date; anything unusable is null. */
function parseRetryAfter(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return null
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return seconds > 0 && seconds <= RETRY_AFTER_MAX_SECONDS ? seconds : null
  }
  const when = Date.parse(value)
  if (Number.isNaN(when)) return null
  const seconds = Math.round((when - Date.now()) / 1000)
  return seconds > 0 && seconds <= RETRY_AFTER_MAX_SECONDS ? seconds : null
}

/** Groq also sends `x-ratelimit-reset-requests: 7.66s` / `1m2.4s` / `2h`. */
function parseResetHeader(raw) {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!value) return null
  const match = value.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/)
  if (!match || (!match[1] && !match[2] && !match[3])) return null
  const seconds = Math.ceil(
    Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0),
  )
  return seconds > 0 && seconds <= RETRY_AFTER_MAX_SECONDS ? seconds : null
}

/**
 * Which free-tier window was exhausted. Only the provider's own wording — or a
 * very short retry-after, which can only mean a per-minute window — decides.
 * When the response says nothing useful the scope stays `unknown` rather than
 * guessing a reset time.
 */
function rateLimitScope(detail, retryAfterSeconds) {
  const text = String(detail || '')
  if (/per\s*day|per-day|\bTPD\b|\bRPD\b|\bDPD\b|daily|tomorrow|يومي|غدوة/i.test(text)) return 'day'
  if (/per\s*minute|per-minute|\bTPM\b|\bRPM\b|per\s*hour|per\s*second|في الدقيقة/i.test(text)) {
    return 'minute'
  }
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 && retryAfterSeconds <= 120) {
    return 'minute'
  }
  return 'unknown'
}

const normalizeLanguage = (raw) =>
  String(raw || '').trim().toLowerCase().startsWith('en') ? 'en' : 'ar-TN'

/** "Try again in 30 seconds" — only when the provider supplied a real value. */
function retrySentence(seconds, language) {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const rounded = Math.round(seconds)
  if (language === 'en') {
    if (rounded < 60) return `You can try again in ${rounded} seconds.`
    const minutes = Math.ceil(rounded / 60)
    return `You can try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
  }
  if (rounded < 60) return `تنجم تعاود بعد ${rounded} ثانية.`
  const minutes = Math.ceil(rounded / 60)
  return `تنجم تعاود بعد حوالي ${minutes === 1 ? 'دقيقة' : `${minutes} دقايق`}.`
}

/**
 * The single place that turns an upstream 429 into a user-facing answer, so
 * every chat path replies the same way. A 429 is reported once: nothing here
 * retries automatically, and the user stays in control of the next attempt.
 */
function sendRateLimit(res, failure, language = 'ar-TN') {
  const lang = normalizeLanguage(language)
  const retryAfterSeconds =
    Number.isFinite(failure?.retryAfter) && failure.retryAfter > 0 ? Math.round(failure.retryAfter) : null
  const scope = rateLimitScope(failure?.detail, retryAfterSeconds)
  const base = RATE_LIMIT_MESSAGES[lang][scope]
  const extra = retrySentence(retryAfterSeconds, lang)

  if (retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds))
  return sendJson(res, ERRORS.quota_exceeded.status, {
    ok: false,
    error: {
      code: 'quota_exceeded',
      message: extra ? `${base} ${extra}` : base,
      retryAfter: retryAfterSeconds,
      details: {
        scope,
        retryAfterSeconds,
        // Derived from the provider's own retry-after header, never invented.
        retryAt: retryAfterSeconds
          ? new Date(Date.now() + retryAfterSeconds * 1000).toISOString()
          : null,
        provider: 'groq',
      },
    },
  })
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('body_too_large')
      error.code = 'body_too_large'
      throw error
    }
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('bad_json')
    error.code = 'bad_json'
    throw error
  }
}

const SEARCH_DIRECTIVE =
  'المستخدم طلب صراحة البحث في الويب: لازم تعيّط لأداة browser_search (tool call) قبل ما تجاوب، و بعدها جاوب من النتائج الحقيقية مع الروابط. ما تجاوبش من معرفتك الخاصة و ما تخترعش أخبار.'

/** Re-ask once with a stricter reminder: the model occasionally skips the tool. */
function nudgeSearch(messages) {
  return messages.map((entry, index) =>
    index === 0 && entry.role === 'system'
      ? {
          ...entry,
          content: `${entry.content}\n\nتذكير مهم: عيّط لأداة browser_search توّا (tool call) و جاوب من النتائج اللي ترجّعها.`,
        }
      : entry,
  )
}

function buildMessages(body, { forceSearch = false } = {}) {
  const message = clip(body?.message, MAX_MESSAGE_CHARS).trim()
  const messages = [
    {
      role: 'system',
      content: `${SYSTEM_PROMPT}\n\nمعطيات المستخدم (JSON):\n${JSON.stringify(
        compactContext(body?.context),
      )}${forceSearch ? `\n\n${SEARCH_DIRECTIVE}` : ''}`,
    },
  ]

  for (const item of asArray(body?.history).slice(-MAX_HISTORY)) {
    const role = item?.role === 'assistant' ? 'assistant' : item?.role === 'user' ? 'user' : null
    const content = clip(item?.text, MAX_MESSAGE_CHARS).trim()
    if (role && content) messages.push({ role, content })
  }

  if (message) messages.push({ role: 'user', content: message })
  return { messages, message }
}

async function handleAssistantChat(req, res) {
  let body
  try {
    body = await readJsonBody(req)
  } catch {
    return sendJson(res, ERRORS.bad_request.status, fail('bad_request'))
  }

  const searchMode = ['multi', 'off', 'auto'].includes(String(body?.searchMode))
    ? String(body.searchMode)
    : 'auto'
  const wantsSearch = needsSearch(clip(body?.message, MAX_MESSAGE_CHARS).trim())
  const { messages, message } = buildMessages(body, { forceSearch: wantsSearch })
  if (!message) return sendJson(res, ERRORS.bad_request.status, fail('bad_request'))

  // Record the turn first: the conversation id is returned even when the model
  // call fails, so a retry continues the same conversation.
  const turn = await startTurn(req, res, body, message)

  // Deterministic answers from the caller's OWN data come first: they need no
  // model, so they keep working when the key is missing, the free quota is
  // exhausted or the provider is unreachable. Unsupported questions fall
  // through to the model below. Requests without a data snapshot (older
  // clients, API callers) keep the previous provider-only behaviour.
  const hasDataSnapshot = body?.data !== undefined && body?.data !== null
  const ruleAnswer = hasDataSnapshot
    ? answerQuestion({ message, data: body.data, dataPresent: true })
    : { handled: false }

  if (ruleAnswer.handled) {
    return sendJson(res, 200, {
      ok: true,
      mode: 'rules',
      intent: ruleAnswer.intent,
      reply: ruleAnswer.reply,
      clarification: Boolean(ruleAnswer.clarification),
      // A proposed write. The client applies it and only reports success once
      // the store confirms; deletions also require explicit confirmation.
      action: ruleAnswer.action || null,
      ruleMeta: ruleAnswer.meta || {},
      sources: [],
      search: { requested: false, used: false, unavailable: false, sourcesMissing: false },
      ...(await finishTurn(turn, { reply: ruleAnswer.reply })),
    })
  }

  const config = assistantConfig()
  if (!config.configured) return sendJson(res, ERRORS.missing_key.status, fail('missing_key'))

  // Multi-engine mode retrieves with SearXNG first, then asks the model only
  // to summarise those results.
  if (searchMode === 'multi') return await handleMultiSearchChat(res, { body, message, config, turn })

  const basePayload = { model: config.model, messages, temperature: 0.6, max_tokens: 700 }
  const searchAllowed = searchMode !== 'off'

  // Search is offered on every turn (`auto`) and forced when the user asks for
  // it, so "current" questions are answered from the web instead of memory.
  let result = searchAllowed
    ? await callProvider(config, {
        ...basePayload,
        tools: [SEARCH_TOOL],
        tool_choice: wantsSearch ? 'required' : 'auto',
      })
    : await callProvider(config, basePayload)
  let searchUnavailable = false

  if (!result.ok && result.transport) {
    console.error('[assistant] provider request failed:', result.transport, result.reason)
    return sendJson(
      res,
      result.transport === 'timeout' ? ERRORS.timeout.status : ERRORS.network_error.status,
      fail(result.transport),
    )
  }

  if (!result.ok && isToolRejection(result)) {
    console.error('[assistant] browser_search rejected', result.status, String(result.detail).slice(0, 200))
    if (wantsSearch) {
      // The model occasionally declines the tool on its first turn
      // (`tool_use_failed`). Nudge it once, then report honestly instead of
      // answering from memory as if the web had been searched.
      result = await callProvider(config, {
        ...basePayload,
        messages: nudgeSearch(messages),
        tools: [SEARCH_TOOL],
        tool_choice: 'required',
      })
      if (!result.ok && result.transport) {
        return sendJson(
          res,
          result.transport === 'timeout' ? ERRORS.timeout.status : ERRORS.network_error.status,
          fail(result.transport),
        )
      }
      if (!result.ok) {
        // A 429 here is a free-tier limit, not a missing search permission.
        if (result.status === 429) return sendRateLimit(res, result, body?.language)
        return sendJson(
          res,
          ERRORS.search_unavailable.status,
          fail('search_unavailable', { upstreamStatus: result.status }),
        )
      }
    } else {
      // Opportunistic search was refused: keep normal chat working, label it.
      searchUnavailable = true
      result = await callProvider(config, basePayload)
      if (!result.ok && result.transport) {
        return sendJson(
          res,
          result.transport === 'timeout' ? ERRORS.timeout.status : ERRORS.network_error.status,
          fail(result.transport),
        )
      }
    }
  }

  if (!result.ok) {
    const { status, detail, retryAfter } = result
    console.error('[assistant] provider responded', status, String(detail).slice(0, 200))
    if (status === 401 || status === 403) {
      return sendJson(res, ERRORS.auth_error.status, fail('auth_error', { detail }))
    }
    if (status === 429) {
      // Reported once, in the user's language; never retried automatically.
      return sendRateLimit(res, result, body?.language)
    }
    return sendJson(
      res,
      ERRORS.upstream_error.status,
      fail('upstream_error', { upstreamStatus: status, detail }),
    )
  }

  const messagePayload = result.data?.choices?.[0]?.message || {}
  const reply = stripCitationMarkers(messagePayload.content)
  if (!reply) return sendJson(res, ERRORS.empty_reply.status, fail('empty_reply'))

  const sources = normalizeSources(messagePayload, result.data)
  const searchUsed =
    sources.length > 0 ||
    asArray(messagePayload.executed_tools).some((tool) => /search/i.test(String(tool?.type || '')))

  const search = {
    mode: searchMode,
    provider: 'groq_browser_search',
    requested: searchAllowed && wantsSearch,
    used: searchAllowed && searchUsed,
    unavailable: searchUnavailable,
    // Search ran but the provider returned no linkable sources.
    sourcesMissing: searchAllowed && searchUsed && sources.length === 0,
    fallback: false,
    fallbackReason: null,
    enginesQueried: [],
    enginesUsed: [],
    enginesFailed: [],
    enginesMissing: [],
    allEnginesConfirmed: false,
    resultsCount: sources.length,
  }

  return sendJson(res, 200, {
    ok: true,
    reply,
    model: config.model,
    sources,
    search,
    ...(await finishTurn(turn, { reply, sources, search })),
  })
}

const LANGUAGE_RULES = {
  'ar-TN':
    'جاوب بالدارجة التونسية الطبيعية (كيما يحكي التونسي في حياته اليومية)، ماشي بالفصحى و ماشي بالفرنسية.',
  en: 'Answer in English.',
}

/** SearXNG language codes (it does not accept `ar-TN`). */
const SEARCH_LANGUAGE = { 'ar-TN': 'ar', en: 'en' }

function searchLanguageCode(raw) {
  const value = String(raw || '').trim()
  return SEARCH_LANGUAGE[value] || (value === 'ar' ? 'ar' : undefined)
}

/**
 * Public view of the SearXNG configuration. Only the hostname is exposed —
 * never the full URL, token or credentials — so the UI can tell the user
 * whether multi-engine search is ready without leaking server config.
 */
function searxStatusPayload() {
  const config = searxConfig()
  return {
    configured: config.configured,
    invalid: config.invalid,
    instance: config.host || null,
    engines: config.engines,
    authConfigured: Boolean(config.auth || config.token),
  }
}

function searxFailureCode(code) {
  if (code === 'json_disabled') return 'searxng_json_disabled'
  if (code === 'rate_limited') return 'searxng_rate_limited'
  if (code === 'auth_error') return 'searxng_auth_error'
  if (code === 'invalid_config') return 'searxng_invalid_config'
  if (code === 'not_configured') return 'searxng_not_configured'
  return 'searxng_unavailable'
}

/** Maps a failed provider call onto the Arabic user-facing error catalogue. */
function respondProviderFailure(res, failure, language = 'ar-TN') {
  if (failure.transport) {
    console.error('[assistant] provider request failed:', failure.transport, failure.reason)
    return sendJson(
      res,
      failure.transport === 'timeout' ? ERRORS.timeout.status : ERRORS.network_error.status,
      fail(failure.transport),
    )
  }

  const { status, detail, retryAfter } = failure
  console.error('[assistant] provider responded', status, String(detail || '').slice(0, 200))
  if (detail === 'empty_reply') return sendJson(res, ERRORS.empty_reply.status, fail('empty_reply'))
  if (status === 401 || status === 403) {
    return sendJson(res, ERRORS.auth_error.status, fail('auth_error', { detail }))
  }
  if (status === 429) return sendRateLimit(res, failure, language)
  return sendJson(
    res,
    ERRORS.upstream_error.status,
    fail('upstream_error', { upstreamStatus: status, detail }),
  )
}

/**
 * Existing Groq browser search, extracted so multi-engine mode can fall back to
 * it without duplicating the tool/nudge logic of the default chat path.
 */
async function groqBrowserSearchAnswer(config, body) {
  const { messages } = buildMessages(body, { forceSearch: true })
  const base = { model: config.model, messages, temperature: 0.6, max_tokens: 700 }

  let result = await callProvider(config, { ...base, tools: [SEARCH_TOOL], tool_choice: 'required' })
  if (!result.ok && !result.transport && isToolRejection(result)) {
    result = await callProvider(config, {
      ...base,
      messages: nudgeSearch(messages),
      tools: [SEARCH_TOOL],
      tool_choice: 'required',
    })
  }
  if (!result.ok) return { ok: false, failure: result }

  const payload = result.data?.choices?.[0]?.message || {}
  const reply = stripCitationMarkers(payload.content)
  if (!reply) return { ok: false, failure: { ok: false, status: 200, detail: 'empty_reply' } }
  return { ok: true, reply, sources: normalizeSources(payload, result.data) }
}

/**
 * Builds the prompt that turns retrieved results into a summary. The model is
 * given the numbered results plus the confirmed engine status, so it can only
 * credit engines the backend actually saw, and cannot invent facts.
 */
function buildGroundedMessages(body, search, language) {
  const numbered = search.results
    .slice(0, 8)
    .map((item, index) => {
      const engines = item.engines?.length ? ` — محرّكات: ${item.engines.join(', ')}` : ''
      return `[${index + 1}] ${item.title} — ${item.url}${engines}\n${item.snippet || ''}`.trim()
    })
    .join('\n\n')

  const engineLine = [
    search.enginesUsed.length
      ? `محرّكات رجّعت نتائج: ${search.enginesUsed.join(', ')}`
      : 'حتى محرّك ما رجّع نتائج',
    search.enginesFailed.length
      ? `محرّكات ما خدمتش: ${search.enginesFailed.map((entry) => `${entry.engine} (${entry.reason})`).join(', ')}`
      : '',
    search.enginesMissing.length ? `محرّكات ما ردّتش: ${search.enginesMissing.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('. ')

  const rules = LANGUAGE_RULES[String(language || '')] || LANGUAGE_RULES['ar-TN']

  const directive = [
    'المستخدم طلب بحث في الويب على عدّة محرّكات. هذي نتائج حقيقية مرقّمة رجّعها محرّك بحث (SearXNG):',
    '',
    numbered || '(ما فماش نتائج)',
    '',
    `حالة المحرّكات: ${engineLine}.`,
    '',
    'قواعد الجواب:',
    `- ${rules}`,
    '- لخّص أهم النقاط من النتائج: 3 إلى 6 نقاط قصيرة، بلا حشو.',
    '- استعمل فقط المعلومات اللي في النتائج فوق. ما تزيدش معلومات من معرفتك و ما تخترعش أرقام ولا تواريخ.',
    '- كي تذكر معلومة من نتيجة، اذكر رقمها بين قوسين مربّعين: [1] ولا [2].',
    '- ما تدّعيش بلي قلّبت في محرّكات أخرى غير المذكورة فوق، و ما تقولش بلي كل المحرّكات خدمت.',
    '- إذا النتائج ما فيهاش الجواب، قول ذلك بصراحة في جملة وحدة.',
  ].join('\n')

  const { messages } = buildMessages(body)
  const [system, ...rest] = messages
  return [{ role: 'system', content: `${system.content}\n\n${directive}` }, ...rest]
}

/**
 * Multi-engine mode: SearXNG retrieves and dedupes, the model only summarises.
 * If SearXNG is not configured or fails, the answer falls back to Groq browser
 * search and reports that clearly instead of pretending engines were searched.
 */
async function handleMultiSearchChat(res, { body, message, config, turn }) {
  const searx = searxConfig()
  const language = String(body?.language || '').trim()
  const requestedEngines = asArray(body?.engines).slice(0, 8).map((name) => clip(name, 24))

  let search = null
  let fallbackReason = null

  if (!searx.configured) {
    fallbackReason = searx.invalid ? 'searxng_invalid_config' : 'searxng_not_configured'
  } else {
    search = await searchSearxng(
      {
        query: message,
        engines: requestedEngines.length ? requestedEngines : undefined,
        language: searchLanguageCode(language),
      },
      searx,
    )
    if (!search.ok) {
      console.error(
        '[assistant] searxng search failed:',
        search.code,
        String(search.detail || '').slice(0, 200),
      )
      fallbackReason = searxFailureCode(search.code)
      search = null
    }
  }

  if (!search) {
    const fallback = await groqBrowserSearchAnswer(config, body)
    if (!fallback.ok) return respondProviderFailure(res, fallback.failure, language)
    return sendJson(res, 200, {
      ok: true,
      reply: fallback.reply,
      model: config.model,
      sources: fallback.sources,
      search: {
        mode: 'multi',
        provider: 'groq_browser_search',
        requested: true,
        used: fallback.sources.length > 0,
        unavailable: false,
        sourcesMissing: fallback.sources.length === 0,
        fallback: true,
        fallbackReason,
        enginesQueried: [],
        enginesUsed: [],
        enginesFailed: [],
        enginesMissing: [],
        allEnginesConfirmed: false,
        resultsCount: 0,
      },
      ...(await finishTurn(turn, { reply: fallback.reply, sources: fallback.sources })),
    })
  }

  const sources = search.results.slice(0, MAX_SOURCES).map((item) => ({
    title: item.title,
    url: item.url,
    snippet: item.snippet,
    engines: item.engines,
  }))

  const result = await callProvider(config, {
    model: config.model,
    messages: buildGroundedMessages(body, search, language),
    temperature: 0.4,
    max_tokens: 800,
  })
  if (!result.ok) return respondProviderFailure(res, result, language)

  const reply = stripCitationMarkers(result.data?.choices?.[0]?.message?.content)
  if (!reply) return sendJson(res, ERRORS.empty_reply.status, fail('empty_reply'))

  return sendJson(res, 200, {
    ok: true,
    reply,
    model: config.model,
    sources,
    search: {
      mode: 'multi',
      provider: 'searxng',
      requested: true,
      used: search.results.length > 0,
      unavailable: false,
      sourcesMissing: sources.length === 0,
      fallback: false,
      fallbackReason: null,
      enginesQueried: search.enginesQueried,
      enginesUsed: search.enginesUsed,
      enginesFailed: search.enginesFailed,
      enginesMissing: search.enginesMissing,
      allEnginesConfirmed: search.allEnginesConfirmed,
      resultsCount: search.results.length,
      tookMs: search.tookMs,
    },
    ...(await finishTurn(turn, {
      reply,
      sources,
      search: {
        mode: 'multi',
        provider: 'searxng',
        requested: true,
        used: search.results.length > 0,
        sourcesMissing: sources.length === 0,
        fallback: false,
        fallbackReason: null,
        enginesUsed: search.enginesUsed,
        enginesFailed: search.enginesFailed,
        enginesMissing: search.enginesMissing,
        allEnginesConfirmed: search.allEnginesConfirmed,
        resultsCount: search.results.length,
      },
    })),
  })
}

/** Raw multi-engine search (no model call), used by the UI and for diagnosis. */
async function handleSearch(req, res) {
  let body
  try {
    body = await readJsonBody(req)
  } catch {
    return sendJson(res, ERRORS.bad_request.status, fail('bad_request'))
  }

  const query = clip(body?.query ?? body?.message, 400).trim()
  if (!query) return sendJson(res, ERRORS.bad_request.status, fail('bad_request'))

  const config = searxConfig()
  if (!config.configured) {
    return sendJson(res, ERRORS.searxng_not_configured.status, {
      ...fail(config.invalid ? 'searxng_invalid_config' : 'searxng_not_configured'),
      ...searxStatusPayload(),
    })
  }

  const engines = asArray(body?.engines).slice(0, 8).map((name) => clip(name, 24))
  const result = await searchSearxng(
    {
      query,
      engines: engines.length ? engines : undefined,
      language: searchLanguageCode(body?.language),
    },
    config,
  )

  if (!result.ok) {
    console.error('[search] searxng failed:', result.code, String(result.detail || '').slice(0, 200))
    return sendJson(res, ERRORS.searxng_unavailable.status, {
      ...fail(searxFailureCode(result.code), { upstreamStatus: result.status, detail: result.detail }),
      enginesQueried: result.enginesQueried || [],
    })
  }

  return sendJson(res, 200, {
    ok: true,
    provider: 'searxng',
    instance: config.host,
    query,
    results: result.results,
    answers: result.answers,
    enginesQueried: result.enginesQueried,
    enginesUsed: result.enginesUsed,
    enginesFailed: result.enginesFailed,
    enginesMissing: result.enginesMissing,
    allEnginesConfirmed: result.allEnginesConfirmed,
    tookMs: result.tookMs,
  })
}

/* ------------------------------------------------------------------ *
 * Persistent chat history
 *
 * Conversations live in a server-side store (see server/historyStore.js)
 * and are scoped to the visitor's owner cookie, so one visitor can never
 * read or delete another visitor's conversations. Conversation text is
 * never kept in localStorage.
 * ------------------------------------------------------------------ */

const OWNER_COOKIE = 'nayro_uid'
const OWNER_COOKIE_MAX_AGE = 60 * 60 * 24 * 365
const OWNER_ID_RE = /^u_[a-f0-9]{8,64}$/
// Ids are generated by the store: canonical UUIDs (both drivers). A short
// prefixed form is also accepted so an alternate id scheme stays valid.
const CONVERSATION_ID_RE =
  /^(?:c_[a-z0-9]{8,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

let historyStorePromise = null
let historyStoreKey = null

/** One store per configuration, rebuilt if the environment changes. */
function historyStore() {
  const key = [
    process.env.DATABASE_URL || '',
    process.env.SUPABASE_DB_URL || '',
    process.env.POSTGRES_URL || '',
    process.env.DATA_DIR || '',
  ].join('|')

  if (!historyStorePromise || historyStoreKey !== key) {
    historyStoreKey = key
    const pending = createHistoryStore()
    historyStorePromise = pending
    // Do not cache a failed initialisation: a later request may succeed.
    pending.catch(() => {
      if (historyStorePromise === pending) historyStorePromise = null
    })
  }
  return historyStorePromise
}

function readCookie(req, name) {
  const header = req.headers?.cookie
  if (!header) return null
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

/**
 * Identity used for conversation ownership.
 *
 * NAYRO has no sign-in yet, so ownership is this browser's httpOnly cookie.
 * When real authentication is added, resolve the signed-in user here and
 * return that user's id — every store call is already scoped by it, so no
 * other query needs to change.
 */
function resolveUserId(req) {
  const existing = readCookie(req, OWNER_COOKIE)
  if (existing && OWNER_ID_RE.test(existing)) return { id: existing, fresh: false }
  return { id: `u_${randomBytes(16).toString('hex')}`, fresh: true }
}

function setOwnerCookie(res, userId) {
  const cookie = `${OWNER_COOKIE}=${userId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${OWNER_COOKIE_MAX_AGE}`
  const current = res.getHeader('Set-Cookie')
  res.setHeader('Set-Cookie', current ? [].concat(current, cookie) : cookie)
}

const CONVERSATION_NOT_FOUND = {
  ok: false,
  error: {
    code: 'conversation_not_found',
    message: 'المحادثة ما موجودةش ولا ما عندكش حقّ الوصول ليها.',
  },
}

const HISTORY_UNAVAILABLE = {
  ok: false,
  error: {
    code: 'history_unavailable',
    message: 'سجل المحادثات غير متاح توّا (مشكل في التخزين). عاود جرّب بعد شوية.',
  },
}

const conversationNotFound = (res) => sendJson(res, 404, CONVERSATION_NOT_FOUND)

function sendStoreFailure(res, error) {
  if (error instanceof StoreError && error.code === 'conversation_not_found') {
    return conversationNotFound(res)
  }
  console.error('[history] storage failure:', error?.code || '', error?.message || error)
  return sendJson(res, 503, HISTORY_UNAVAILABLE)
}

function conversationIdFromPath(pathname) {
  const match = /^\/api\/conversations\/([^/]+)$/.exec(pathname)
  if (!match) return null
  let id
  try {
    id = decodeURIComponent(match[1])
  } catch {
    return null
  }
  return CONVERSATION_ID_RE.test(id) ? id : null
}

async function handleListConversations(req, res) {
  const owner = resolveUserId(req)
  if (owner.fresh) setOwnerCookie(res, owner.id)
  try {
    const store = await historyStore()
    const conversations = await store.listConversations(owner.id)
    return sendJson(res, 200, { ok: true, storage: store.describe(), conversations })
  } catch (error) {
    return sendStoreFailure(res, error)
  }
}

async function handleGetConversation(req, res, id) {
  const owner = resolveUserId(req)
  if (owner.fresh) setOwnerCookie(res, owner.id)
  try {
    const store = await historyStore()
    const conversation = await store.getConversation(owner.id, id)
    // "Missing" and "belongs to someone else" answer identically, so the
    // endpoint never confirms that another visitor's conversation exists.
    if (!conversation) return conversationNotFound(res)
    return sendJson(res, 200, { ok: true, conversation })
  } catch (error) {
    return sendStoreFailure(res, error)
  }
}

async function handleDeleteConversation(req, res, id) {
  const owner = resolveUserId(req)
  try {
    const store = await historyStore()
    const removed = await store.deleteConversation(owner.id, id)
    if (!removed) return conversationNotFound(res)
    return sendJson(res, 200, { ok: true, deleted: id })
  } catch (error) {
    return sendStoreFailure(res, error)
  }
}

/**
 * Opens (or creates) this turn's conversation and records the user's message.
 * A storage problem must never block the assistant's answer, so a failure
 * degrades to an unsaved turn that the response reports honestly.
 */
async function startTurn(req, res, body, message) {
  const owner = resolveUserId(req)
  if (owner.fresh) setOwnerCookie(res, owner.id)

  const requested = String(body?.conversationId || '').trim()
  const requestedId = CONVERSATION_ID_RE.test(requested) ? requested : null

  try {
    const store = await historyStore()
    let conversationId = null
    let created = false

    if (requestedId) {
      const existing = await store.getConversation(owner.id, requestedId)
      if (existing) conversationId = existing.id
    }
    if (!conversationId) {
      const conversation = await store.createConversation(owner.id, { title: message })
      conversationId = conversation.id
      created = true
    }

    await store.appendMessage(owner.id, conversationId, { role: 'user', text: message })
    // Sent even when the model call fails, so a retry continues this conversation.
    res.setHeader('X-Conversation-Id', conversationId)
    return { owner, conversationId, created, saved: true }
  } catch (error) {
    console.error('[history] could not save the user message:', error?.code || '', error?.message || error)
    return { owner, conversationId: null, created: false, saved: false }
  }
}

/** Records the assistant's answer and returns the conversation envelope. */
async function finishTurn(turn, payload) {
  if (!turn?.saved || !turn.conversationId) {
    return { conversation: null, history: { saved: false, reason: 'storage_unavailable' } }
  }
  try {
    const store = await historyStore()
    await store.appendMessage(turn.owner.id, turn.conversationId, {
      role: 'assistant',
      text: payload.reply,
      sources: Array.isArray(payload.sources) ? payload.sources : [],
      search: payload.search || null,
    })
    const conversation = await store.getConversation(turn.owner.id, turn.conversationId)
    return {
      conversation: conversation
        ? {
            id: conversation.id,
            title: conversation.title,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
            messageCount: conversation.messageCount,
          }
        : null,
      history: { saved: true, created: turn.created },
    }
  } catch (error) {
    console.error('[history] could not save the assistant reply:', error?.code || '', error?.message || error)
    return { conversation: null, history: { saved: false, reason: 'storage_unavailable' } }
  }
}

/* ------------------------------------------------------------------ *
 * Smart Daily Planner (deterministic — no external AI service)
 *
 * Every planner endpoint receives the caller's own tasks/events snapshot
 * from the browser and runs the pure algorithm in server/planner.js. The
 * server validates the approved schedule again before it can reach the
 * calendar, so nothing is invented and existing events are never touched.
 * ------------------------------------------------------------------ */

async function handlePlanner(req, res, mode) {
  let body
  try {
    body = await readJsonBody(req)
  } catch (error) {
    const tooLarge = error?.code === 'body_too_large'
    return sendJson(res, tooLarge ? 413 : ERRORS.bad_request.status, fail('bad_request'))
  }

  const input = body && typeof body === 'object' ? body : {}
  const data = input.data && typeof input.data === 'object' ? input.data : input
  const base = {
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    events: Array.isArray(data.events) ? data.events : [],
    today: data.today,
    nowMinutes: input.nowMinutes ?? data.nowMinutes,
    window: input.window ?? data.window,
    date: input.date ?? data.date ?? data.today,
  }

  if (mode === 'generate') {
    return sendJson(res, 200, { ok: true, plan: generatePlan(base) })
  }
  if (mode === 'reschedule') {
    return sendJson(res, 200, { ok: true, proposal: rescheduleProposal(base) })
  }

  const applyInput = {
    ...base,
    entries: Array.isArray(input.entries) ? input.entries : [],
    removeEventIds: Array.isArray(input.removeEventIds) ? input.removeEventIds : [],
  }
  if (mode === 'validate') {
    return sendJson(res, 200, { ok: true, check: checkDraft(applyInput) })
  }
  return sendJson(res, 200, { ok: true, result: validateApply(applyInput) })
}

function resolveSafe(root, urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^([.]{2}[/\\])+/, '')
  const target = join(root, clean)
  return target.startsWith(root + sep) || target === root ? target : root
}

export function createAppServer({ root = DEFAULT_ROOT } = {}) {
  return createServer(async (req, res) => {
    const url = req.url || '/'

    try {
      if (url === '/api/assistant/status' || url.startsWith('/api/assistant/status?')) {
        const config = assistantConfig()
        return sendJson(res, 200, {
          ok: true,
          configured: config.configured,
          provider: 'groq',
          model: config.model,
          search: searxStatusPayload(),
        })
      }

      if (url === '/api/search/status' || url.startsWith('/api/search/status?')) {
        return sendJson(res, 200, { ok: true, ...searxStatusPayload() })
      }

      if (url === '/api/search' || url.startsWith('/api/search?')) {
        if (req.method !== 'POST') {
          return sendJson(res, ERRORS.method_not_allowed.status, fail('method_not_allowed'))
        }
        return await handleSearch(req, res)
      }

      if (url === '/api/assistant/chat' || url.startsWith('/api/assistant/chat?')) {
        if (req.method !== 'POST') {
          return sendJson(res, ERRORS.method_not_allowed.status, fail('method_not_allowed'))
        }
        return await handleAssistantChat(req, res)
      }

      const plannerMode = {
        '/api/planner/generate': 'generate',
        '/api/planner/reschedule': 'reschedule',
        '/api/planner/validate': 'validate',
        '/api/planner/apply': 'apply',
      }[url.split('?')[0] || '']
      if (plannerMode) {
        if (req.method !== 'POST') {
          return sendJson(res, ERRORS.method_not_allowed.status, fail('method_not_allowed'))
        }
        return await handlePlanner(req, res, plannerMode)
      }

      if (url === '/api/conversations' || url.startsWith('/api/conversations?')) {
        if (req.method !== 'GET') {
          return sendJson(res, ERRORS.method_not_allowed.status, fail('method_not_allowed'))
        }
        return await handleListConversations(req, res)
      }

      if ((url.split('?')[0] || '').startsWith('/api/conversations/')) {
        const id = conversationIdFromPath(url.split('?')[0])
        if (!id) return conversationNotFound(res)
        if (req.method === 'GET') return await handleGetConversation(req, res, id)
        if (req.method === 'DELETE') return await handleDeleteConversation(req, res, id)
        return sendJson(res, ERRORS.method_not_allowed.status, fail('method_not_allowed'))
      }

      if (url.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'العنوان ما موجودش.' } })
      }

      let filePath = resolveSafe(root, url)
      let info = await stat(filePath).catch(() => null)

      if (!info || info.isDirectory()) {
        filePath = join(root, 'index.html')
        info = await stat(filePath)
      }

      const body = await readFile(filePath)
      const ext = extname(filePath).toLowerCase()
      const isHtml = ext === '.html'

      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': body.byteLength,
        'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('نايرو: ما نجمناش نعرضو الصفحة توّا.')
    }
  })
}

const entry = process.argv[1]
if (entry && fileURLToPath(import.meta.url) === entry) {
  const port = Number(process.env.PORT) || 3000
  createAppServer().listen(port, '0.0.0.0', () => {
    const { configured, model } = assistantConfig()
    console.log(`NAYRO website running on http://0.0.0.0:${port}`)
    console.log(
      configured
        ? `NAYRO assistant: Groq (${model}) — API key detected in the server environment.`
        : 'NAYRO assistant: no GROQ_API_KEY found — the chat endpoint will answer with a setup message.',
    )
  })
}
