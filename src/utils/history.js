/**
 * NAYRO — chat history client.
 *
 * Conversations live in the server's store (Postgres when a database is
 * configured, otherwise the server's own disk). Nothing is kept in
 * localStorage: the browser only holds an httpOnly owner cookie that the
 * server uses to scope every conversation to this visitor.
 */

export class HistoryError extends Error {
  constructor(message, { code, status } = {}) {
    super(message)
    this.name = 'HistoryError'
    this.code = code || 'history_unavailable'
    this.status = status || 0
  }
}

const LOAD_FAILED = 'ما نجمناش نقراو سجل المحادثات توّا. عاود جرّب بعد شوية.'
const DELETE_FAILED = 'ما نجمناش نحذفو المحادثة. عاود جرّب.'
const OPEN_FAILED = 'ما نجمناش نفتحو المحادثة. عاود جرّب.'

async function request(path, { method = 'GET', failure = LOAD_FAILED } = {}) {
  let response
  try {
    response = await fetch(path, { method, headers: { Accept: 'application/json' } })
  } catch {
    throw new HistoryError(LOAD_FAILED, { code: 'offline' })
  }

  const data = await response.json().catch(() => null)

  if (!response.ok || !data?.ok) {
    throw new HistoryError(data?.error?.message || failure, {
      code: data?.error?.code,
      status: response.status,
    })
  }
  return data
}

/** @returns {Promise<{storage: object|null, conversations: Array}>} */
export async function fetchConversations() {
  const data = await request('/api/conversations')
  return {
    storage: data.storage || null,
    conversations: Array.isArray(data.conversations) ? data.conversations : [],
  }
}

/** @returns {Promise<{id, title, createdAt, updatedAt, messages: Array}>} */
export async function fetchConversation(id) {
  const data = await request(`/api/conversations/${encodeURIComponent(id)}`, { failure: OPEN_FAILED })
  return data.conversation
}

/** @returns {Promise<void>} */
export async function removeConversation(id) {
  await request(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    failure: DELETE_FAILED,
  })
}

/** Short relative label for the history list. */
export function formatWhen(iso) {
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return ''
  const minutes = Math.round((Date.now() - when.getTime()) / 60000)
  if (minutes < 1) return 'توّا'
  if (minutes < 60) return `قبل ${minutes} دقيقة`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `قبل ${hours} ساعة`
  const days = Math.round(hours / 24)
  if (days === 1) return 'أمس'
  if (days < 7) return `قبل ${days} أيام`
  return when.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
