/**
 * NAYRO multi-engine search client.
 *
 * All requests go to a SearXNG instance the owner configures through server
 * environment variables — no public instance is hardcoded, and the browser
 * never sees the instance URL, credentials or token. SearXNG queries the
 * engines (Google, Bing, DuckDuckGo, Yahoo, …) through its own adapters, so
 * NAYRO never scrapes a search engine directly.
 *
 * Required on the SearXNG side:
 *   search.formats: [html, json]   (JSON is disabled by default → 403)
 *   server.limiter: false          (the limiter blocks server-to-server calls)
 *
 * NAYRO side (Settings → Environment variables):
 *   SEARXNG_URL      https://your-instance.example        (required)
 *   SEARXNG_ENGINES  google,bing,duckduckgo,yahoo         (optional)
 *   SEARXNG_TOKEN    optional shared secret (X-API-Key) for a reverse proxy
 *   SEARXNG_TIMEOUT_MS                                    (optional)
 */

export const DEFAULT_ENGINES = ['google', 'bing', 'duckduckgo', 'yahoo']
export const MAX_RESULTS = 12

const TRACKING_KEYS = new Set([
  'fbclid',
  'gclid',
  'msclkid',
  'yclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref_src',
  'ref_url',
  'spm',
  'srsltid',
  '_hsenc',
  '_hsmi',
  'ncid',
  'cmpid',
  'at_medium',
  'at_campaign',
])

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

const cleanText = (value, max = 320) =>
  String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * Reads the SearXNG configuration from the server environment only.
 * Credentials embedded in the URL are converted to a Basic auth header so the
 * request never fails on undici's "URL with credentials" rule.
 */
export function searxConfig(env = process.env) {
  const raw = String(env.SEARXNG_URL || '').trim()
  const listed = String(env.SEARXNG_ENGINES || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)

  const config = {
    configured: false,
    invalid: false,
    baseUrl: '',
    host: '',
    auth: '',
    token: String(env.SEARXNG_TOKEN || '').trim(),
    engines: listed.length ? listed : [...DEFAULT_ENGINES],
    timeoutMs: clamp(Number(env.SEARXNG_TIMEOUT_MS) || 12000, 2000, 25000),
  }

  if (!raw) return config

  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    config.invalid = true
    return config
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    config.invalid = true
    return config
  }

  if (parsed.username || parsed.password) {
    const user = decodeURIComponent(parsed.username)
    const pass = decodeURIComponent(parsed.password)
    config.auth = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`
    parsed.username = ''
    parsed.password = ''
  }

  config.host = parsed.hostname
  config.baseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  config.configured = true
  return config
}

/**
 * Canonical form of a result URL: lower-case host without `www.`, no fragment,
 * no tracking parameters, no trailing slash. Two engines returning the same
 * article therefore collapse into one entry.
 */
export function canonicalUrl(raw) {
  try {
    const url = new URL(String(raw || '').trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''

    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const isDefaultPort =
      !url.port ||
      (url.protocol === 'http:' && url.port === '80') ||
      (url.protocol === 'https:' && url.port === '443')
    const port = isDefaultPort ? '' : `:${url.port}`

    const params = [...url.searchParams.entries()]
      .filter(([key]) => {
        const name = key.toLowerCase()
        return !name.startsWith('utm_') && !TRACKING_KEYS.has(name)
      })
      .sort(([a], [b]) => a.localeCompare(b))

    const query = params.length
      ? `?${params.map(([key, value]) => `${key}=${value}`).join('&')}`
      : ''
    const path = url.pathname.replace(/\/+$/, '') || '/'

    return `${host}${port}${path}${query}`
  } catch {
    return ''
  }
}

function enginesOf(item) {
  const raw = [item?.engines, item?.engine]
  const names = []
  for (const value of raw) {
    if (Array.isArray(value)) names.push(...value)
    else if (typeof value === 'string') names.push(...value.split(','))
  }
  return [
    ...new Set(
      names
        .map((name) => String(name || '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
}

/**
 * Merges duplicates that different engines reported for the same page and
 * keeps every engine that produced it, so the UI can credit each one.
 */
export function dedupeResults(items, { limit = MAX_RESULTS } = {}) {
  const byKey = new Map()

  for (const item of Array.isArray(items) ? items : []) {
    const url = String(item?.url || '').trim()
    const key = canonicalUrl(url)
    if (!key) continue

    const engines = enginesOf(item)
    const title = cleanText(item?.title, 180) || hostOf(url)
    const snippet = cleanText(item?.content || item?.snippet || item?.description)
    const publishedDate = cleanText(item?.publishedDate || item?.published_date || item?.date, 40)
    const score = Number(item?.score) || 0

    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        title,
        url,
        snippet,
        publishedDate,
        engines: new Set(engines),
        score,
      })
      continue
    }

    for (const engine of engines) existing.engines.add(engine)
    if (snippet.length > existing.snippet.length) existing.snippet = snippet
    if (!existing.publishedDate && publishedDate) existing.publishedDate = publishedDate
    if (title && existing.title === hostOf(existing.url)) existing.title = title
    existing.score = Math.max(existing.score, score)
  }

  return [...byKey.values()]
    .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
    .slice(0, limit)
    .map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      publishedDate: item.publishedDate,
      engines: [...item.engines].sort(),
    }))
}

/** SearXNG reports failures as [["bing","CAPTCHA"]] or [{engine, error}]. */
export function parseUnresponsive(raw) {
  const failed = []
  const push = (engine, reason) => {
    const name = String(engine || '').trim().toLowerCase()
    if (!name || failed.some((entry) => entry.engine === name)) return
    failed.push({ engine: name, reason: cleanText(reason, 120) || 'unavailable' })
  }

  for (const entry of Array.isArray(raw) ? raw : []) {
    if (Array.isArray(entry)) push(entry[0], entry[1])
    else if (entry && typeof entry === 'object') {
      push(entry.engine || entry.name, entry.error || entry.reason || entry.message)
    } else if (typeof entry === 'string') push(entry, 'unavailable')
  }

  return failed
}

/**
 * Which engines actually returned results, which failed and which never
 * answered. Only engines present in `enginesUsed` may be presented to the user
 * as searched — this is what keeps NAYRO honest.
 */
export function engineReport(results, unresponsive, queried) {
  const used = new Set()
  for (const item of Array.isArray(results) ? results : []) {
    for (const engine of item?.engines || []) used.add(String(engine).toLowerCase())
  }

  const enginesFailed = parseUnresponsive(unresponsive)
  const failedNames = new Set(enginesFailed.map((entry) => entry.engine))
  const enginesQueried = [...new Set((queried || []).map((name) => String(name).toLowerCase()))]
  const enginesUsed = [...used].sort()
  const enginesMissing = enginesQueried.filter(
    (engine) => !used.has(engine) && !failedNames.has(engine),
  )

  return {
    enginesQueried,
    enginesUsed,
    enginesFailed,
    enginesMissing,
    allEnginesConfirmed: enginesQueried.length > 0 && enginesQueried.every((engine) => used.has(engine)),
  }
}

function failure(code, extra = {}) {
  return { ok: false, code, ...extra }
}

/**
 * Runs one multi-engine query against the configured instance.
 * @returns {Promise<{ok: true, results: Array, enginesQueried: string[], enginesUsed: string[], enginesFailed: Array, enginesMissing: string[], allEnginesConfirmed: boolean, answers: string[], tookMs: number} | {ok: false, code: string, status?: number, detail?: string}>}
 */
export async function searchSearxng(
  { query, engines, language, pageno = 1, safesearch = 1, timeRange, limit = MAX_RESULTS } = {},
  config = searxConfig(),
) {
  const text = String(query || '').trim()
  if (!config.configured) return failure(config.invalid ? 'invalid_config' : 'not_configured')
  if (!text) return failure('bad_query')

  const selected = [
    ...new Set(
      (Array.isArray(engines) && engines.length ? engines : config.engines)
        .map((name) => String(name || '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ].slice(0, 8)

  const params = new URLSearchParams({
    q: text.slice(0, 400),
    format: 'json',
    engines: selected.join(','),
    safesearch: String(safesearch),
  })
  if (language) params.set('language', language)
  if (Number(pageno) > 1) params.set('pageno', String(Number(pageno)))
  if (timeRange) params.set('time_range', String(timeRange))

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'NAYRO/0.1 (personal assistant; server-side search client)',
  }
  if (config.token) headers['X-API-Key'] = config.token
  if (config.auth) headers.Authorization = config.auth

  const startedAt = Date.now()
  let response
  try {
    response = await fetch(`${config.baseUrl}/search?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(config.timeoutMs),
    })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return failure(timedOut ? 'timeout' : 'network_error', {
      enginesQueried: selected,
      detail: `${error?.name}: ${error?.message} ${error?.cause?.code || ''}`.trim().slice(0, 200),
      tookMs: Date.now() - startedAt,
    })
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300)
    const code =
      response.status === 403
        ? 'json_disabled'
        : response.status === 429
          ? 'rate_limited'
          : response.status === 401 || response.status === 407
            ? 'auth_error'
            : 'upstream_error'
    return failure(code, {
      status: response.status,
      detail,
      enginesQueried: selected,
      tookMs: Date.now() - startedAt,
    })
  }

  const body = await response.text().catch(() => '')
  let data = null
  try {
    data = JSON.parse(body)
  } catch {
    data = null
  }

  if (!data || typeof data !== 'object') {
    // A public instance that hides the API answers with its HTML search page.
    return failure(body.trim().startsWith('<') ? 'json_disabled' : 'bad_response', {
      enginesQueried: selected,
      detail: body.slice(0, 200),
      tookMs: Date.now() - startedAt,
    })
  }

  const results = dedupeResults(data.results, { limit })
  const report = engineReport(results, data.unresponsive_engines, selected)

  return {
    ok: true,
    results,
    ...report,
    answers: Array.isArray(data.answers)
      ? data.answers.slice(0, 3).map((answer) => cleanText(answer, 200)).filter(Boolean)
      : [],
    tookMs: Date.now() - startedAt,
  }
}
