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
  assert.match(data.error.message, /الحد المجاني/)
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
