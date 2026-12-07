/**
 * NAYRO — persistent chat history.
 *
 * Two interchangeable drivers behind one interface, chosen from the environment:
 *
 *   postgres — when DATABASE_URL (or SUPABASE_DB_URL / POSTGRES_URL) is set.
 *              The data lives outside the container, so conversations survive
 *              redeployments. Tables are created on first use.
 *
 *   file     — a JSON document on the server's own disk (DATA_DIR). This is real
 *              server-side persistence: it survives page refreshes, browser
 *              restarts and every browser that shares the owner cookie. On
 *              ephemeral hosting the file is lost when the container is
 *              recreated, so the driver reports `durable: false` and the UI says
 *              so instead of promising something it cannot keep.
 *
 * Every query is scoped by the owner id (`user_id`), so one visitor can never
 * read, continue or delete another visitor's conversations.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const MAX_TITLE_CHARS = 64
const MAX_LAST_MESSAGE_CHARS = 90
const MAX_MESSAGE_CHARS = 8000

export class StoreError extends Error {
  constructor(message, code = 'storage_error', cause) {
    super(message)
    this.name = 'StoreError'
    this.code = code
    this.cause = cause
  }
}

/** A readable title taken from the first message — never empty. */
export function titleFromMessage(raw) {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return 'محادثة جديدة'
  if (text.length <= MAX_TITLE_CHARS) return text
  const cut = text.slice(0, MAX_TITLE_CHARS)
  const boundary = cut.lastIndexOf(' ')
  return `${(boundary > 24 ? cut.slice(0, boundary) : cut).trim()}…`
}

const iso = (value) => {
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value ?? ''))
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString()
}

const clipText = (value, max) => String(value ?? '').slice(0, max)

const asJson = (value) => (value && typeof value === 'object' ? value : null)

/** Shape a stored message for the browser. */
function publicMessage(row) {
  return {
    id: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    text: row.text,
    sources: Array.isArray(row.sources) ? row.sources : [],
    search: asJson(row.search),
    isError: Boolean(row.isError ?? row.is_error),
    createdAt: iso(row.createdAt ?? row.created_at),
  }
}

function summary(conversation) {
  const messages = conversation.messages || []
  const last = [...messages].reverse().find((message) => !message.isError && message.text)
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: iso(conversation.createdAt ?? conversation.created_at),
    updatedAt: iso(conversation.updatedAt ?? conversation.updated_at),
    messageCount: messages.filter((message) => !message.isError).length,
    lastMessage: last ? clipText(last.text, MAX_LAST_MESSAGE_CHARS) : '',
  }
}

const byUpdatedDesc = (a, b) => iso(b.updatedAt).localeCompare(iso(a.updatedAt))

/* ------------------------------------------------------------------ *
 * File driver — portable, no native dependency, atomic writes.
 * ------------------------------------------------------------------ */

class FileStore {
  constructor({ dir }) {
    this.kind = 'file'
    this.durable = false
    this.dir = dir
    this.file = join(dir, 'chat-history.json')
    // Every mutation is serialised: read → change → atomic rename.
    this.queue = Promise.resolve()
  }

  describe() {
    return { driver: this.kind, durable: this.durable }
  }

  async #read() {
    try {
      const raw = await readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed?.conversations) ? parsed : { conversations: [] }
    } catch (error) {
      if (error?.code === 'ENOENT') return { conversations: [] }
      throw new StoreError('chat history file is unreadable', 'storage_error', error)
    }
  }

  async #write(data) {
    try {
      await mkdir(this.dir, { recursive: true })
      const temp = `${this.file}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(data), 'utf8')
      await rename(temp, this.file)
    } catch (error) {
      throw new StoreError('chat history file is not writable', 'storage_error', error)
    }
  }

  #mutate(change) {
    const run = this.queue.then(async () => {
      const data = await this.#read()
      const result = await change(data)
      await this.#write(data)
      return result
    })
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  #owned(data, userId, id) {
    return data.conversations.find((conversation) => conversation.id === id && conversation.userId === userId)
  }

  async listConversations(userId) {
    const data = await this.#read()
    return data.conversations
      .filter((conversation) => conversation.userId === userId)
      .sort(byUpdatedDesc)
      .map(summary)
  }

  async createConversation(userId, { title } = {}) {
    const now = new Date().toISOString()
    const conversation = {
      id: randomUUID(),
      userId,
      title: clipText(title, MAX_TITLE_CHARS) || 'محادثة جديدة',
      createdAt: now,
      updatedAt: now,
      messages: [],
    }
    await this.#mutate((data) => {
      data.conversations.push(conversation)
    })
    return summary(conversation)
  }

  async getConversation(userId, id) {
    const data = await this.#read()
    const conversation = this.#owned(data, userId, id)
    if (!conversation) return null
    return {
      ...summary(conversation),
      messages: [...conversation.messages].sort((a, b) => a.seq - b.seq).map(publicMessage),
    }
  }

  async appendMessage(userId, id, message) {
    return this.#mutate((data) => {
      const conversation = this.#owned(data, userId, id)
      if (!conversation) return null
      const messages = conversation.messages
      const last = messages[messages.length - 1]

      // A retry of an unanswered question must not duplicate the transcript.
      if (message.role === 'user' && last?.role === 'user' && last.text === message.text) {
        conversation.updatedAt = new Date().toISOString()
        return summary(conversation)
      }

      messages.push({
        id: randomUUID(),
        seq: messages.length + 1,
        role: message.role,
        text: clipText(message.text, MAX_MESSAGE_CHARS),
        sources: Array.isArray(message.sources) ? message.sources : [],
        search: asJson(message.search),
        isError: Boolean(message.isError),
        createdAt: new Date().toISOString(),
      })
      conversation.updatedAt = new Date().toISOString()
      return summary(conversation)
    })
  }

  async deleteConversation(userId, id) {
    return this.#mutate((data) => {
      const before = data.conversations.length
      data.conversations = data.conversations.filter(
        (conversation) => !(conversation.id === id && conversation.userId === userId),
      )
      return data.conversations.length < before
    })
  }
}

/* ------------------------------------------------------------------ *
 * Postgres driver — used when a database connection string exists.
 * ------------------------------------------------------------------ */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  search JSONB,
  is_error BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_owner_updated ON conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS messages_conversation_seq ON messages (conversation_id, seq);
`

class PostgresStore {
  constructor({ pool }) {
    this.kind = 'postgres'
    this.durable = true
    this.pool = pool
    this.ready = null
  }

  describe() {
    return { driver: this.kind, durable: this.durable }
  }

  async #init() {
    if (!this.ready) {
      this.ready = this.pool.query(SCHEMA).catch((error) => {
        this.ready = null
        throw new StoreError('chat history tables are not reachable', 'storage_error', error)
      })
    }
    await this.ready
  }

  async #query(text, params) {
    await this.#init()
    try {
      return await this.pool.query(text, params)
    } catch (error) {
      throw new StoreError('chat history query failed', 'storage_error', error)
    }
  }

  async listConversations(userId) {
    const { rows } = await this.#query(
      `SELECT c.id, c.title, c.created_at, c.updated_at,
              (SELECT count(*)::int FROM messages m WHERE m.conversation_id = c.id AND m.is_error = FALSE) AS message_count,
              COALESCE((SELECT m.text FROM messages m WHERE m.conversation_id = c.id AND m.is_error = FALSE
                        ORDER BY m.seq DESC LIMIT 1), '') AS last_message
         FROM conversations c
        WHERE c.user_id = $1
        ORDER BY c.updated_at DESC`,
      [userId],
    )
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      messageCount: Number(row.message_count) || 0,
      lastMessage: clipText(row.last_message, MAX_LAST_MESSAGE_CHARS),
    }))
  }

  async createConversation(userId, { title } = {}) {
    const { rows } = await this.#query(
      `INSERT INTO conversations (id, user_id, title, created_at, updated_at)
       VALUES ($1, $2, $3, now(), now())
       RETURNING id, title, created_at, updated_at`,
      [randomUUID(), userId, clipText(title, MAX_TITLE_CHARS) || 'محادثة جديدة'],
    )
    const row = rows[0]
    return {
      id: row.id,
      title: row.title,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      messageCount: 0,
      lastMessage: '',
    }
  }

  async getConversation(userId, id) {
    const { rows } = await this.#query(
      `SELECT id, title, created_at, updated_at FROM conversations WHERE id = $1 AND user_id = $2`,
      [id, userId],
    )
    if (!rows.length) return null
    const conversation = rows[0]
    const { rows: messages } = await this.#query(
      `SELECT id, role, text, sources, search, is_error, created_at
         FROM messages WHERE conversation_id = $1 ORDER BY seq ASC`,
      [id],
    )
    return {
      id: conversation.id,
      title: conversation.title,
      createdAt: iso(conversation.created_at),
      updatedAt: iso(conversation.updated_at),
      messageCount: messages.filter((message) => !message.is_error).length,
      lastMessage: clipText(
        [...messages].reverse().find((message) => !message.is_error)?.text || '',
        MAX_LAST_MESSAGE_CHARS,
      ),
      messages: messages.map(publicMessage),
    }
  }

  async appendMessage(userId, id, message) {
    const { rows } = await this.#query(`SELECT id FROM conversations WHERE id = $1 AND user_id = $2`, [
      id,
      userId,
    ])
    if (!rows.length) return null

    if (message.role === 'user') {
      const { rows: last } = await this.#query(
        `SELECT role, text FROM messages WHERE conversation_id = $1 ORDER BY seq DESC LIMIT 1`,
        [id],
      )
      // Retrying an unanswered question must not duplicate the transcript.
      if (last[0]?.role === 'user' && last[0].text === message.text) {
        await this.#query(`UPDATE conversations SET updated_at = now() WHERE id = $1`, [id])
        return { id }
      }
    }

    await this.#query(
      `INSERT INTO messages (id, conversation_id, seq, role, text, sources, search, is_error, created_at)
       VALUES ($1, $2,
               (SELECT COALESCE(max(seq), 0) + 1 FROM messages WHERE conversation_id = $2),
               $3, $4, $5::jsonb, $6::jsonb, $7, now())`,
      [
        randomUUID(),
        id,
        message.role,
        clipText(message.text, MAX_MESSAGE_CHARS),
        JSON.stringify(Array.isArray(message.sources) ? message.sources : []),
        message.search ? JSON.stringify(message.search) : null,
        Boolean(message.isError),
      ],
    )
    await this.#query(`UPDATE conversations SET updated_at = now() WHERE id = $1`, [id])
    return { id }
  }

  async deleteConversation(userId, id) {
    const { rowCount } = await this.#query(`DELETE FROM conversations WHERE id = $1 AND user_id = $2`, [id, userId])
    return rowCount > 0
  }
}

/* ------------------------------------------------------------------ *
 * Factory
 * ------------------------------------------------------------------ */

export function databaseUrl() {
  const raw =
    process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || process.env.POSTGRES_URL || ''
  return String(raw).trim()
}

export function dataDir() {
  const configured = String(process.env.DATA_DIR || '').trim()
  if (configured) return configured
  return process.env.NODE_ENV === 'production' ? '/app/data' : join(process.cwd(), '.data')
}

/** Trust the project CA when the platform provides one, otherwise the URL decides. */
function postgresSsl(connectionString) {
  const ca = String(process.env.SUPABASE_DB_CA_CERT || process.env.DATABASE_CA_CERT || '').trim()
  if (ca) return { ca, rejectUnauthorized: true }
  if (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString)) {
    // A managed provider without a pinned CA: encrypt, but the certificate
    // chain is not verified. Documented in the README instead of hidden.
    return { rejectUnauthorized: false }
  }
  return undefined
}

export function createFileStore({ dir = dataDir() } = {}) {
  return new FileStore({ dir })
}

/**
 * Build the store for this process. Postgres when a connection string exists,
 * otherwise the on-disk file driver.
 * @returns {Promise<FileStore|PostgresStore>}
 */
export async function createHistoryStore({ connectionString = databaseUrl(), dir } = {}) {
  if (!connectionString) return createFileStore({ dir })

  let pg
  try {
    pg = await import('pg')
  } catch (error) {
    throw new StoreError('the pg driver is not installed', 'storage_error', error)
  }

  // `pg` reads sslmode from the URL; drop it so the explicit ssl option wins.
  const url = connectionString.replace(/([?&])sslmode=[^&]*&?/gi, '$1').replace(/[?&]$/, '')
  const Pool = pg.Pool || pg.default?.Pool
  const pool = new Pool({
    connectionString: url,
    ssl: postgresSsl(connectionString),
    max: Number(process.env.PGPOOL_MAX) || 4,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 8000,
  })
  // A pool error must never take the process down.
  pool.on?.('error', (error) => console.error('[history] postgres pool error:', error?.message))
  return new PostgresStore({ pool })
}
