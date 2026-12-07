/**
 * Regression checks for persistent chat history.
 *
 * Runs against the real HTTP server with a stub AI provider, so it needs no
 * API key and no network access. Conversations are written to a temporary
 * directory (the file driver) and read back through the public API.
 *
 * Run with: npm test
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

async function startApp(t) {
  const server = createAppServer({ root: new URL('.', import.meta.url).pathname })
  const url = await listen(server)
  t.after(() => close(server))
  return url
}

/** Fake AI provider: records requests and replies with a scripted answer. */
async function startStub(t) {
  const seen = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    seen.push({ body: raw ? JSON.parse(raw) : {} })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: `رد تجريبي رقم ${seen.length}` } }],
      }),
    )
  })
  const url = await listen(server)
  t.after(() => close(server))
  return { url, seen }
}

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

/** A temporary DATA_DIR, plus the env patch that points the store at it. */
async function tempDataDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nayro-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** Boots the app with a stub provider writing history into `dir`. */
async function boot(t, dir) {
  const stub = await startStub(t)
  useEnv(t, {
    DATA_DIR: dir,
    GROQ_API_KEY: 'test-key',
    AI_BASE_URL: stub.url,
    // Force the portable file driver for these checks.
    DATABASE_URL: undefined,
    SUPABASE_DB_URL: undefined,
    POSTGRES_URL: undefined,
    SEARXNG_URL: undefined,
  })
  return { base: await startApp(t), stub }
}

const cookieOf = (res) => {
  const all = res.headers.getSetCookie?.() ?? []
  const found = all.find((entry) => entry.startsWith('nayro_uid='))
  return found ? found.split(';')[0] : null
}

const call = (base, path, { method = 'GET', cookie, body } = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

/** Chat as `cookie`, creating a conversation or continuing `conversationId`. */
async function chat(base, cookie, message, conversationId) {
  const res = await call(base, '/api/assistant/chat', {
    method: 'POST',
    cookie,
    body: { message, language: 'ar-TN', searchMode: 'off', conversationId },
  })
  return { res, data: await res.json(), cookie: cookieOf(res) || cookie }
}

test('history: a chat turn creates a conversation titled from the first message', async (t) => {
  const dir = await tempDataDir(t)
  const { base } = await boot(t, dir)

  // The first history read issues the owner cookie.
  const first = await call(base, '/api/conversations')
  const owner = cookieOf(first)
  assert.ok(owner, 'the server issues an owner cookie')
  const empty = await first.json()
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.conversations, [])
  assert.equal(empty.storage.driver, 'file', 'reports the storage method in use')

  const { res, data } = await chat(base, owner, 'نظّملي مهام اليوم', null)
  assert.equal(res.status, 200)
  assert.ok(data.conversation?.id, 'the reply carries its conversation id')
  assert.equal(res.headers.get('X-Conversation-Id'), data.conversation.id)
  assert.equal(data.conversation.title, 'نظّملي مهام اليوم', 'title comes from the first message')

  const list = await (await call(base, '/api/conversations', { cookie: owner })).json()
  assert.equal(list.conversations.length, 1)
  const [entry] = list.conversations
  assert.equal(entry.id, data.conversation.id)
  assert.equal(entry.messageCount, 2, 'user message + AI response are both saved')
  assert.ok(entry.createdAt && entry.updatedAt, 'timestamps are stored')
})

test('history: opening a conversation returns its messages and continuing appends to it', async (t) => {
  const dir = await tempDataDir(t)
  const { base } = await boot(t, dir)

  const owner = cookieOf(await call(base, '/api/conversations'))
  const first = await chat(base, owner, 'شكون عندي غدوة؟', null)
  const id = first.data.conversation.id

  // Open it: full message history comes back.
  const opened = await (await call(base, `/api/conversations/${id}`, { cookie: owner })).json()
  assert.equal(opened.conversation.id, id)
  assert.equal(opened.conversation.messages.length, 2)
  assert.equal(opened.conversation.messages[0].role, 'user')
  assert.equal(opened.conversation.messages[0].text, 'شكون عندي غدوة؟')
  assert.equal(opened.conversation.messages[1].role, 'assistant')

  // Continue it: same conversation, not a new one.
  const second = await chat(base, owner, 'و بعد غدوة؟', id)
  assert.equal(second.res.status, 200)
  assert.equal(second.data.conversation.id, id, 'continues the same conversation')

  const reopened = await (await call(base, `/api/conversations/${id}`, { cookie: owner })).json()
  assert.equal(reopened.conversation.messages.length, 4)
  assert.equal(reopened.conversation.messages[2].text, 'و بعد غدوة؟')
  assert.equal(reopened.conversation.title, 'شكون عندي غدوة؟', 'title stays the first message')

  // New Chat starts a separate conversation and keeps the old one.
  const fresh = await chat(base, owner, 'موضوع جديد', null)
  assert.notEqual(fresh.data.conversation.id, id, 'new chat gets its own id')
  const list = await (await call(base, '/api/conversations', { cookie: owner })).json()
  assert.equal(list.conversations.length, 2, 'previous conversation is preserved')
})

test('history: conversations are written to disk, so they survive a restart', async (t) => {
  const dir = await tempDataDir(t)
  const { base } = await boot(t, dir)

  const owner = cookieOf(await call(base, '/api/conversations'))
  const { data } = await chat(base, owner, 'سجّل هذا في التاريخ', null)
  const id = data.conversation.id

  // The record is on disk, not only in memory.
  const raw = await readFile(join(dir, 'chat-history.json'), 'utf8')
  assert.match(raw, /سجّل هذا في التاريخ/)

  // A second app instance (a restart / redeploy) reads the same directory back.
  const restarted = await startApp(t)
  const list = await (await call(restarted, '/api/conversations', { cookie: owner })).json()
  assert.equal(list.conversations.length, 1)
  assert.equal(list.conversations[0].id, id)
})

test('history: one visitor can never read or delete another visitor’s conversation', async (t) => {
  const dir = await tempDataDir(t)
  const { base } = await boot(t, dir)

  const ownerA = cookieOf(await call(base, '/api/conversations'))
  const { data } = await chat(base, ownerA, 'سري للغاية', null)
  const id = data.conversation.id

  // A different browser gets its own identity and sees nothing.
  const ownerB = cookieOf(await call(base, '/api/conversations'))
  assert.ok(ownerB && ownerB !== ownerA, 'each visitor gets a distinct identity')

  const listB = await (await call(base, '/api/conversations', { cookie: ownerB })).json()
  assert.deepEqual(listB.conversations, [], 'the other visitor sees an empty history')

  const readB = await call(base, `/api/conversations/${id}`, { cookie: ownerB })
  assert.equal(readB.status, 404, 'another visitor cannot open the conversation')
  assert.equal((await readB.json()).error.code, 'conversation_not_found')

  const deleteB = await call(base, `/api/conversations/${id}`, { method: 'DELETE', cookie: ownerB })
  assert.equal(deleteB.status, 404, 'another visitor cannot delete the conversation')

  // An anonymous request (no cookie) is refused too.
  const anon = await call(base, `/api/conversations/${id}`)
  assert.equal(anon.status, 404)

  // The owner still has it.
  const still = await call(base, `/api/conversations/${id}`, { cookie: ownerA })
  assert.equal(still.status, 200)
})

test('history: deleting removes only that conversation', async (t) => {
  const dir = await tempDataDir(t)
  const { base } = await boot(t, dir)

  const owner = cookieOf(await call(base, '/api/conversations'))
  const keep = (await chat(base, owner, 'خلّيها', null)).data.conversation.id
  const drop = (await chat(base, owner, 'امسحها', null)).data.conversation.id

  const res = await call(base, `/api/conversations/${drop}`, { method: 'DELETE', cookie: owner })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).deleted, drop)

  const list = await (await call(base, '/api/conversations', { cookie: owner })).json()
  assert.deepEqual(
    list.conversations.map((c) => c.id),
    [keep],
    'the other conversation is untouched',
  )
  assert.equal((await call(base, `/api/conversations/${drop}`, { cookie: owner })).status, 404)
})

test('history: a storage failure is reported clearly and never breaks the chat', async (t) => {
  const dir = await tempDataDir(t)
  // Point DATA_DIR at a file: the store cannot create its directory there.
  const blocked = join(dir, 'not-a-directory')
  await writeFile(blocked, 'x')
  await mkdir(dir, { recursive: true })

  const { base } = await boot(t, blocked)

  const list = await call(base, '/api/conversations')
  assert.equal(list.status, 503, 'history reports a storage problem')
  const payload = await list.json()
  assert.equal(payload.error.code, 'history_unavailable')
  assert.ok(payload.error.message.length > 0, 'the message is human readable')

  // The assistant itself still answers.
  const { res, data } = await chat(base, null, 'واش راك؟', null)
  assert.equal(res.status, 200, 'chat keeps working when history storage fails')
  assert.ok(data.reply.length > 0)
  assert.equal(data.conversation ?? null, null, 'no conversation is claimed when it cannot be saved')
})
