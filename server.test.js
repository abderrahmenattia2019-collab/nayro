/**
 * Regression checks for the NAYRO assistant endpoint.
 * Uses a stub provider, so it runs with no API key and no network access.
 * Run with: npm test
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createAppServer } from './server.js'

const listen = (server) =>
  new Promise((resolve) => {
    // Bind the same interface the production server uses, on an ephemeral port.
    server.listen(0, '0.0.0.0', () => {
      const { address, port } = server.address()
      resolve(`http://${address}:${port}`)
    })
  })

const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })

/** Boots the app server on a random port and registers its teardown. */
async function startApp(t) {
  const server = createAppServer({ root: new URL('.', import.meta.url).pathname })
  const url = await listen(server)
  t.after(() => close(server))
  return url
}

/** Fake AI provider: records the request and replies with a scripted response. */
async function startStub(t, respond) {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    seen.push({ headers: req.headers, body })
    const { status, headers, payload } = respond(body)
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(JSON.stringify(payload))
  })
  const url = await listen(server)
  t.after(() => close(server))
  return { url, seen }
}

/** Sets env vars for one test and restores them afterwards. */
function useEnv(t, patch) {
  const previous = {}
  for (const [key, value] of Object.entries(patch)) {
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

const postChat = (base, body) =>
  fetch(`${base}/api/assistant/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const context = {
  today: '2026-12-07',
  tasks: [{ title: 'خلّص تقرير المشروع الشهري', priority: 'high', due: '2026-12-07', time: '17:00', done: false }],
  events: [{ title: 'اجتماع الفريق الأسبوعي', date: '2026-12-07', time: '09:30', place: 'ميتينغ أونلاين' }],
  files: { total: 12, folders: [{ name: 'العمل', count: 4 }] },
}

test('status reports the assistant as not configured when no key is present', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const response = await fetch(`${app}/api/assistant/status`)
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.configured, false)
  assert.equal(data.provider, 'groq')
})

test('chat without a key returns a helpful setup error instead of a fake reply', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  const data = await response.json()

  assert.equal(response.status, 503)
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'missing_key')
  assert.match(data.error.message, /GROQ_API_KEY/)
})

test('chat forwards the user question and app data to the provider and returns its reply', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: {
      choices: [{ message: { content: 'عندك تقرير المشروع الشهري على 17:00 و اجتماع الفريق على 09:30.' } }],
    },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url, AI_MODEL: 'test-model' })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'شنوة عندي اليوم؟',
    context,
    history: [
      { role: 'user', text: 'أهلا' },
      { role: 'assistant', text: 'أهلا بيك 👋' },
    ],
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.reply, 'عندك تقرير المشروع الشهري على 17:00 و اجتماع الفريق على 09:30.')
  assert.equal(data.model, 'test-model')

  assert.equal(stub.seen.length, 1)
  const call = stub.seen[0]
  assert.equal(call.headers.authorization, 'Bearer test-key-not-real')
  assert.equal(call.body.model, 'test-model')
  assert.equal(call.body.messages[0].role, 'system')
  assert.match(call.body.messages[0].content, /خلّص تقرير المشروع الشهري/)
  assert.deepEqual(
    call.body.messages.slice(1).map((message) => message.role),
    ['user', 'assistant', 'user'],
  )
  assert.equal(call.body.messages.at(-1).content, 'شنوة عندي اليوم؟')
})

test('an exhausted free quota surfaces as a quota error with retry guidance', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '12' },
    payload: { error: { message: 'Rate limit reached for requests' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش فمّا مهام باقية؟', context })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'quota_exceeded')
  assert.equal(data.error.retryAfter, 12)
  assert.match(data.error.message, /ما تضيعش/)
})

test('a rejected key is reported as an auth error, not as a model reply', async (t) => {
  const stub = await startStub(t, () => ({ status: 401, payload: { error: { message: 'Invalid API Key' } } }))
  useEnv(t, { GROQ_API_KEY: 'wrong-key', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'كيفاش ننظّم نهاري؟', context })
  const data = await response.json()

  assert.equal(response.status, 503)
  assert.equal(data.error.code, 'auth_error')
})

test('an unreachable provider reports a network error', async (t) => {
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: 'http://0.0.0.0:1' })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش عندي ملفات؟', context })
  const data = await response.json()

  assert.equal(response.status, 503)
  assert.equal(data.error.code, 'network_error')
})

test('malformed requests are rejected without calling the provider', async (t) => {
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real' })
  const app = await startApp(t)

  const broken = await postChat(app, '{not json')
  assert.equal(broken.status, 400)
  assert.equal((await broken.json()).error.code, 'bad_request')

  const empty = await postChat(app, { message: '   ', context })
  assert.equal(empty.status, 400)

  const wrongMethod = await fetch(`${app}/api/assistant/chat`)
  assert.equal(wrongMethod.status, 405)
})

test('a key pasted with wrapping quotes or a Bearer prefix still reaches the provider cleanly', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'باهي، نجم نعاونك.' } }] },
  }))
  useEnv(t, { GROQ_API_KEY: '" gsk_test_quoted "', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  assert.equal(response.status, 200)
  assert.equal(stub.seen[0].headers.authorization, 'Bearer gsk_test_quoted')
})

test('the assistant endpoint never returns the provider key to the browser', async (t) => {
  const stub = await startStub(t, () => ({ status: 200, payload: { choices: [{ message: { content: 'تمام' } }] } }))
  useEnv(t, { GROQ_API_KEY: 'super-secret-key', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'سلام', context })
  const raw = await response.text()

  assert.equal(response.status, 200)
  assert.ok(!raw.includes('super-secret-key'))
})

test('an explicit lookup forces browser_search and returns clickable sources', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: {
      choices: [
        {
          message: {
            content: 'آخر الأخبار: 【1†L2-L4】 تونس رفعـت التوقعات 【2†L1-L3】',
            citations: ['https://example.com/news-a'],
            executed_tools: [
              {
                type: 'browser_search',
                search_results: [
                  { title: 'أخبار تونس', url: 'https://example.com/news-a' },
                  { title: 'World news', url: 'https://news.example.org/b' },
                  { title: 'Unsafe', url: 'javascript:alert(1)' },
                ],
              },
            ],
          },
        },
      ],
    },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url, AI_MODEL: 'test-model' })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'ابحث لي على آخر الأخبار في تونس', context })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.search.requested, true)
  assert.equal(data.search.used, true)
  assert.equal(data.search.unavailable, false)
  assert.equal(data.sources.length, 2, 'duplicates merged and non-http links dropped')
  assert.equal(data.sources[0].url, 'https://example.com/news-a')
  assert.equal(data.sources[0].title, 'أخبار تونس')
  assert.equal(data.sources[1].title, 'World news')
  assert.ok(!data.reply.includes('【'), 'provider citation markers are stripped')
  assert.match(data.reply, /آخر الأخبار/)

  const sent = stub.seen[0].body
  assert.deepEqual(sent.tools, [{ type: 'browser_search' }])
  assert.equal(sent.tool_choice, 'required')
})

test('sources are extracted from Groq\'s real nested search_results and annotation shapes', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'الطقس اليوم في تونس 22 درجة.',
            annotations: [
              {
                type: 'url_citation',
                url_citation: { url: 'https://weather.example.tn/tunis', title: 'طقس تونس' },
              },
            ],
            executed_tools: [
              {
                index: 0,
                type: 'search',
                search_results: {
                  results: [
                    { title: 'Météo Tunis', url: 'https://meteo.example.fr/tunis' },
                    { title: 'Duplicate', url: 'https://weather.example.tn/tunis' },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شنوة الطقس اليوم في تونس؟', context })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.search.used, true)
  assert.equal(data.search.sourcesMissing, false)
  assert.equal(data.sources.length, 2, 'nested results found, duplicate merged')
  const titlesByUrl = new Map(data.sources.map((source) => [source.url, source.title]))
  assert.ok(titlesByUrl.has('https://weather.example.tn/tunis'), 'annotation source kept')
  assert.ok(titlesByUrl.has('https://meteo.example.fr/tunis'), 'nested search result kept')
  for (const [url, title] of titlesByUrl) {
    assert.ok(typeof title === 'string' && title.length > 0, `source ${url} has a title`)
  }
})

test('ordinary questions offer browser_search in auto mode instead of forcing it', async (t) => {
  const stub = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'عندك تقرير المشروع الشهري اليوم.' } }] },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.search.requested, false)
  assert.equal(data.search.used, false)
  assert.deepEqual(data.sources, [])
  assert.deepEqual(stub.seen[0].body.tools, [{ type: 'browser_search' }])
  assert.equal(stub.seen[0].body.tool_choice, 'auto')
})

test('a refused search on an explicit lookup is reported instead of invented', async (t) => {
  const stub = await startStub(t, () => ({
    status: 400,
    payload: { error: { message: "tool 'browser_search' is not supported for this model" } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قلّي على أسعار الذهب توّا', context })
  const data = await response.json()

  assert.equal(response.status, 503)
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'search_unavailable')
  assert.match(data.error.message, /البحث في الويب/)
  assert.equal(stub.seen.length, 2, 'one nudge retry, never an answer without sources')
  assert.equal(stub.seen[1].body.tool_choice, 'required', 'retry still requires search')
  assert.equal(stub.seen[1].body.tools[0].type, 'browser_search')
})

test('a model that skips the search tool is nudged once and still returns sources', async (t) => {
  let call = 0
  const stub = await startStub(t, () => {
    call += 1
    return call === 1
      ? {
          status: 400,
          payload: {
            error: {
              message: 'Tool choice is required, but model did not call a tool',
              code: 'tool_use_failed',
            },
          },
        }
      : {
          status: 200,
          payload: {
            choices: [
              {
                message: {
                  content: 'آخر الأخبار التونسية اليوم 【1】',
                  citations: ['https://www.tunisnow.tn/'],
                },
              },
            ],
          },
        }
  })
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'ابحث لي في الويب على آخر أخبار تونس اليوم',
    context,
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.search.used, true)
  assert.equal(data.sources.length, 1)
  assert.match(data.sources[0].url, /tunisnow\.tn/)
  assert.ok(!data.reply.includes('【'), 'citation markers are stripped from the reply')
  assert.equal(stub.seen.length, 2, 'exactly one nudge')
  assert.match(
    stub.seen[1].body.messages[0].content,
    /browser_search/,
    'the nudge tells the model to call the tool',
  )
})

test('a model that keeps skipping the tool reports search unavailable instead of inventing', async (t) => {
  const stub = await startStub(t, () => ({
    status: 400,
    payload: {
      error: {
        message: 'Tool choice is required, but model did not call a tool',
        code: 'tool_use_failed',
      },
    },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'ابحث لي في الويب على آخر أخبار تونس اليوم',
    context,
  })
  const data = await response.json()

  assert.equal(response.status, 503)
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'search_unavailable')
  assert.match(data.error.message, /البحث في الويب/)
  assert.equal(stub.seen.length, 2, 'nudged exactly once, then reported honestly')
})

test('a refused search on an ordinary question keeps chat working and says search is off', async (t) => {
  let call = 0
  const stub = await startStub(t, () => {
    call += 1
    return call === 1
      ? { status: 400, payload: { error: { message: 'tools are not supported' } } }
      : { status: 200, payload: { choices: [{ message: { content: 'عندك 12 ملف في مجلد العمل.' } }] } }
  })
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش عندي ملفات؟', context })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.search.unavailable, true)
  assert.equal(data.search.used, false)
  assert.equal(stub.seen.length, 2)
  assert.equal(stub.seen[1].body.tools, undefined, 'retry drops the unsupported tools payload')
})

/* ------------------------- multi-engine (SearXNG) ------------------------- */

/** A realistic SearXNG JSON payload: duplicates across engines + one dead engine. */
const searxPayload = {
  query: 'أخبار تونس اليوم',
  results: [
    {
      title: 'أخبار تونس اليوم',
      url: 'https://www.tunisnow.tn/',
      content: 'آخر الأخبار الوطنية و العالمية',
      engine: 'google',
      score: 3,
    },
    {
      // Same page as above, surfaced by another engine with tracking params.
      title: 'أخبار تونس اليوم — تغطية مباشرة',
      url: 'https://tunisnow.tn/?utm_source=searx&utm_medium=referral',
      content: 'تغطية مباشرة 24/7 للأخبار الوطنية و العالمية',
      engine: 'bing',
      score: 1.5,
    },
    {
      title: 'موزاييك أف أم',
      url: 'https://www.mosaiquefm.net/ar/',
      content: 'أخبار محلية و رياضية',
      engine: 'duckduckgo',
      score: 2,
    },
  ],
  unresponsive_engines: [['yahoo', 'timeout']],
}

const postSearch = (base, body) =>
  fetch(`${base}/api/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

test('multi-engine search reports itself unconfigured until SEARXNG_URL is set', async (t) => {
  useEnv(t, { SEARXNG_URL: undefined, SEARXNG_ENGINES: undefined })
  const app = await startApp(t)

  const status = await (await fetch(`${app}/api/search/status`)).json()
  assert.equal(status.configured, false)
  assert.equal(status.instance, null)
  assert.deepEqual(status.engines, ['google', 'bing', 'duckduckgo', 'yahoo'])

  const response = await postSearch(app, { query: 'أخبار تونس' })
  const data = await response.json()
  assert.equal(response.status, 503)
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'searxng_not_configured')
  assert.match(data.error.message, /SEARXNG_URL/)
})

test('the configured instance is queried server-side and its credentials never reach the browser', async (t) => {
  const searx = await startStub(t, () => ({ status: 200, payload: searxPayload }))
  useEnv(t, {
    SEARXNG_URL: searx.url.replace('http://', 'http://nayro:instance-pass@'),
    SEARXNG_TOKEN: 'instance-token',
    SEARXNG_ENGINES: undefined,
  })
  const app = await startApp(t)

  const status = await (await fetch(`${app}/api/search/status`)).json()
  assert.equal(status.configured, true)
  assert.equal(status.authConfigured, true)
  assert.equal(status.instance, '0.0.0.0')
  assert.doesNotMatch(JSON.stringify(status), /instance-pass|instance-token|nayro:/)

  const response = await postSearch(app, { query: 'أخبار تونس اليوم' })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  // Duplicates from two engines collapse into one result that credits both.
  assert.equal(data.results.length, 2)
  const merged = data.results.find((item) => item.url.includes('tunisnow.tn'))
  assert.deepEqual(merged.engines, ['bing', 'google'])
  assert.match(merged.snippet, /تغطية مباشرة 24\/7/, 'keeps the richest snippet')
  assert.deepEqual(data.enginesUsed, ['bing', 'duckduckgo', 'google'])
  assert.deepEqual(data.enginesFailed, [{ engine: 'yahoo', reason: 'timeout' }])
  assert.equal(data.allEnginesConfirmed, false, 'yahoo failed, so not every engine is confirmed')

  // The instance received the token and the basic-auth header from server env only.
  assert.equal(searx.seen.length, 1)
  assert.equal(searx.seen[0].headers['x-api-key'], 'instance-token')
  assert.match(searx.seen[0].headers.authorization, /^Basic /)
})

test('multi-engine mode grounds the answer on retrieved results and confirms which engines answered', async (t) => {
  const searx = await startStub(t, () => ({ status: 200, payload: searxPayload }))
  const groq = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'أهم الأخبار: تغطية مباشرة [1] و أخبار محلية [2].' } }] },
  }))
  useEnv(t, {
    SEARXNG_URL: searx.url,
    SEARXNG_ENGINES: undefined,
    GROQ_API_KEY: 'test-key-not-real',
    AI_BASE_URL: groq.url,
    AI_MODEL: 'test-model',
  })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'ابحث لي في الويب على أخبار تونس اليوم',
    context,
    searchMode: 'multi',
    language: 'ar-TN',
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.search.mode, 'multi')
  assert.equal(data.search.provider, 'searxng')
  assert.equal(data.search.used, true)
  assert.equal(data.search.fallback, false)
  assert.deepEqual(data.search.enginesUsed, ['bing', 'duckduckgo', 'google'])
  assert.deepEqual(data.search.enginesFailed, [{ engine: 'yahoo', reason: 'timeout' }])
  assert.equal(data.search.allEnginesConfirmed, false)
  assert.equal(data.sources.length, 2)
  assert.deepEqual(data.sources.find((item) => item.url.includes('tunisnow.tn')).engines, ['bing', 'google'])

  const sent = groq.seen[0].body
  assert.equal(sent.tools, undefined, 'summarising retrieved results needs no provider search tool')
  assert.match(sent.messages[0].content, /\[1\]/, 'results are numbered for citation')
  assert.match(sent.messages[0].content, /بالدارجة التونسية/, 'Tunisian Arabic requested')
  assert.match(sent.messages[0].content, /محرّكات رجّعت نتائج: bing, duckduckgo, google/)
  assert.match(sent.messages[0].content, /yahoo \(timeout\)/, 'failed engines are disclosed to the model')
})

test('an instance that refuses the JSON API degrades to the built-in search without claiming engines', async (t) => {
  const searx = await startStub(t, () => ({ status: 403, payload: { error: 'forbidden' } }))
  const groq = await startStub(t, () => ({
    status: 200,
    payload: {
      choices: [
        {
          message: {
            content: 'جواب من البحث العادي.',
            citations: [{ url: 'https://example.com/news', title: 'Example News' }],
          },
        },
      ],
    },
  }))
  useEnv(t, {
    SEARXNG_URL: searx.url,
    SEARXNG_ENGINES: undefined,
    GROQ_API_KEY: 'test-key-not-real',
    AI_BASE_URL: groq.url,
  })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'ابحث لي في الويب على أخبار تونس اليوم',
    context,
    searchMode: 'multi',
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.search.fallback, true)
  assert.equal(data.search.fallbackReason, 'searxng_json_disabled')
  assert.equal(data.search.provider, 'groq_browser_search')
  assert.deepEqual(data.search.enginesUsed, [], 'no engine is credited when the instance never answered')
  assert.equal(data.search.allEnginesConfirmed, false)
  assert.equal(data.sources.length, 1)
})

test('an unreachable instance degrades gracefully and keeps the assistant answering', async (t) => {
  const groq = await startStub(t, () => ({
    status: 200,
    payload: { choices: [{ message: { content: 'جواب من البحث العادي.' } }] },
  }))
  useEnv(t, {
    SEARXNG_URL: 'http://0.0.0.0:1',
    SEARXNG_ENGINES: undefined,
    GROQ_API_KEY: 'test-key-not-real',
    AI_BASE_URL: groq.url,
  })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'شوفلي أسعار الذهب في تونس',
    context,
    searchMode: 'multi',
  })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.search.fallback, true)
  assert.equal(data.search.fallbackReason, 'searxng_unavailable')
})

test('the default chat path still uses the provider search tool when no mode is chosen', async (t) => {
  const groq = await startStub(t, () => ({
    status: 200,
    payload: {
      choices: [
        {
          message: {
            content: 'أخبار اليوم.',
            citations: [{ url: 'https://example.com/a', title: 'A' }],
          },
        },
      ],
    },
  }))
  useEnv(t, { SEARXNG_URL: undefined, GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: groq.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'ابحث لي على أخبار تونس', context })
  const data = await response.json()

  assert.equal(response.status, 200)
  assert.equal(data.search.mode, 'auto')
  assert.equal(data.search.provider, 'groq_browser_search')
  assert.equal(data.search.fallback, false)
  assert.deepEqual(groq.seen[0].body.tools, [{ type: 'browser_search' }])
})

/* ------------------------------------------------------------------ *
 * Free-tier rate limits
 * ------------------------------------------------------------------ */

test('a per-minute 429 is named as a minute limit and shows the real retry time', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '30' },
    payload: { error: { message: 'Rate limit reached for requests per minute (RPM)' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'قداش فمّا مهام باقية؟',
    context,
    language: 'ar-TN',
  })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.code, 'quota_exceeded')
  assert.equal(data.error.details.scope, 'minute')
  assert.equal(data.error.details.retryAfterSeconds, 30)
  assert.equal(response.headers.get('retry-after'), '30')
  assert.match(data.error.message, /في هذي الدقيقة/)
  assert.match(data.error.message, /بعد 30 ثانية/)
  assert.match(data.error.message, /مهامك ومعلوماتك ما تضيعش/)
})

test('a daily 429 is named as a daily limit and invents no reset time', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    payload: { error: { message: 'Rate limit reached for tokens per day (TPD): limit 200000' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'كيفاش ننظّم نهاري؟', context, language: 'ar-TN' })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.details.scope, 'day')
  assert.equal(data.error.details.retryAfterSeconds, null, 'no header means no retry time')
  assert.equal(data.error.details.retryAt, null)
  assert.equal(response.headers.get('retry-after'), null)
  assert.match(data.error.message, /اليومي/)
  assert.doesNotMatch(data.error.message, /تعاود بعد/, 'must not promise a reset it does not know')
})

test('an unqualified 429 falls back to the general Tunisian message', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    payload: { error: { message: 'Rate limit reached for requests' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش عندي ملفات؟', context })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.details.scope, 'unknown')
  assert.equal(
    data.error.message,
    'استهلاك الذكاء الاصطناعي المجاني وصل للحدّ المتاح حالياً. جرّب بعد شوية، أو غدوة إذا كان الحدّ اليومي وفى. مهامك ومعلوماتك ما تضيعش.',
  )
})

test('the rate-limit message follows the selected language', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '45' },
    payload: { error: { message: 'Rate limit reached for requests per minute' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'What is left today?', context, language: 'en' })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.match(data.error.message, /free AI allowance/i)
  assert.match(data.error.message, /Your tasks and data are safe/)
  assert.match(data.error.message, /45 seconds/)
})

test('the reset header supplies the retry time when retry-after is absent', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'x-ratelimit-reset-requests': '1m2s' },
    payload: { error: { message: 'Rate limit reached for requests' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'قداش فمّا مهام باقية؟', context })
  const data = await response.json()

  assert.equal(data.error.details.retryAfterSeconds, 62)
  assert.equal(response.headers.get('retry-after'), '62')
  assert.match(data.error.message, /بعد حوالي 2 دقايق/)
})

test('a 429 is reported once and never retried automatically', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '5' },
    payload: { error: { message: 'Rate limit reached for requests' } },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  // An explicit lookup normally triggers a tool nudge; a 429 must not be retried.
  const response = await postChat(app, { message: 'ابحث لي على أخبار تونس اليوم', context })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.code, 'quota_exceeded')
  assert.equal(stub.seen.length, 1, 'exactly one provider call, no automatic retry')
})

test('a 429 during the search nudge is reported as a limit, not a missing permission', async (t) => {
  let call = 0
  const stub = await startStub(t, () => {
    call += 1
    if (call === 1) {
      return {
        status: 400,
        payload: {
          error: {
            message: 'Tool choice is required, but model did not call a tool',
            code: 'tool_use_failed',
          },
        },
      }
    }
    return {
      status: 429,
      headers: { 'retry-after': '9' },
      payload: { error: { message: 'Rate limit reached for requests' } },
    }
  })
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url })
  const app = await startApp(t)

  const response = await postChat(app, { message: 'شوفلي آخر أخبار تونس', context })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.code, 'quota_exceeded')
  assert.equal(data.error.details.retryAfterSeconds, 9)
  assert.equal(stub.seen.length, 2, 'one nudge retry, then the limit is reported')
})

test('multi-engine mode reports the same limit, localised, with no extra provider calls', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '15' },
    payload: { error: { message: 'Rate limit reached for requests per minute' } },
  }))
  useEnv(t, {
    SEARXNG_URL: undefined,
    GROQ_API_KEY: 'test-key-not-real',
    AI_BASE_URL: stub.url,
  })
  const app = await startApp(t)

  const response = await postChat(app, {
    message: 'Search the web for today\'s news',
    context,
    searchMode: 'multi',
    language: 'en',
  })
  const data = await response.json()

  assert.equal(response.status, 429)
  assert.equal(data.error.code, 'quota_exceeded')
  assert.match(data.error.message, /free AI allowance/i)
  assert.equal(stub.seen.length, 1)
})


/* ---------------------------------------------------------------------------
 * Non-AI independence: the website, Tasks/Calendar/Files data and the normal
 * API surface must keep working whether or not the AI provider is usable.
 * ------------------------------------------------------------------------- */

test('the website keeps serving when no AI key is configured', async (t) => {
  useEnv(t, { GROQ_API_KEY: undefined, AI_API_KEY: undefined })
  const app = await startApp(t)

  const page = await fetch(`${app}/`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type') || '', /text\/html/)
  assert.match(await page.text(), /id="root"/)

  const status = await fetch(`${app}/api/assistant/status`)
  assert.equal(status.status, 200)
  assert.equal((await status.json()).configured, false)

  const chat = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  assert.equal(chat.status, 503)
  assert.equal((await chat.json()).error.code, 'missing_key')
})

test('a rate-limited provider never breaks the website or the rest of the API', async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { 'retry-after': '30' },
    payload: {
      error: { message: 'Rate limit reached for model openai/gpt-oss-120b on requests per minute (RPM)' },
    },
  }))
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url, AI_MODEL: 'test-model' })
  const app = await startApp(t)

  const chat = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  assert.equal(chat.status, 429)
  const data = await chat.json()
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'quota_exceeded')

  // Everything that is not the assistant must be untouched by the AI limit.
  const page = await fetch(`${app}/`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /id="root"/)

  const status = await fetch(`${app}/api/assistant/status`)
  assert.equal(status.status, 200)
  assert.equal((await status.json()).configured, true)
})

test('the assistant still answers after a rate limit, once the provider recovers', async (t) => {
  let limited = true
  const stub = await startStub(t, () => {
    if (limited) {
      limited = false
      return {
        status: 429,
        headers: { 'retry-after': '5' },
        payload: { error: { message: 'Rate limit reached ... requests per minute (RPM)' } },
      }
    }
    return {
      status: 200,
      payload: { choices: [{ message: { content: 'عندك تقرير المشروع الشهري على 17:00.' } }] },
    }
  })
  useEnv(t, { GROQ_API_KEY: 'test-key-not-real', AI_BASE_URL: stub.url, AI_MODEL: 'test-model' })
  const app = await startApp(t)

  const first = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  assert.equal(first.status, 429)

  const second = await postChat(app, { message: 'شنوة عندي اليوم؟', context })
  assert.equal(second.status, 200)
  const data = await second.json()
  assert.equal(data.ok, true)
  assert.match(data.reply, /تقرير المشروع/)
})
