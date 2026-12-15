import { useEffect, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { CURRENT_USER } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import {
  buildAssistantContext,
  buildRuleSnapshot,
  fetchSearchStatus,
  generateReply,
  QUICK_PROMPTS,
} from '../utils/assistant.js'
import { fetchConversation, fetchConversations, formatWhen, removeConversation } from '../utils/history.js'
import { initials } from '../utils/format.js'
import './Assistant.css'
import './AssistantHistory.css'

let messageId = 0
const nextId = () => {
  messageId += 1
  return `m-${Date.now()}-${messageId}`
}

const SEARCH_MODE_LABELS = {
  auto: 'بحث عادي',
  multi: 'بحث متعدد المحرّكات',
}

/** Why multi-engine search fell back to the built-in search. */
const FALLBACK_REASONS = {
  searxng_not_configured: 'ما فماش عنوان SearXNG في السيرفر',
  searxng_invalid_config: 'عنوان SearXNG موش صحيح',
  searxng_json_disabled: 'صيغة JSON مسكّرة في نسخة SearXNG',
  searxng_auth_error: 'التصريح ل SearXNG مرفوض',
  searxng_rate_limited: 'SearXNG رفضت الطلبات برشا',
  searxng_unavailable: 'SearXNG ما جاوبتش',
}

const fallbackReasonLabel = (code) => FALLBACK_REASONS[code] || 'خدمة البحث متعدد المحرّكات موش جاهزة'

const clockNow = () => new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

const timeLabel = (iso) => {
  const when = new Date(iso)
  return Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
}

const WELCOME = {
  id: 'm-welcome',
  role: 'assistant',
  time: '',
  text:
    'أهلا بيك في نايرو 👋\nأنا مساعدك الشخصي. نجم نجاوبك على المهام، المواعيد و الملفات اللي عندك.\nجرّب تسألني: "شنوة عندي اليوم؟" ولا اضغط على واحد من الاقتراحات تحت.',
}

const welcomeMessage = () => ({ ...WELCOME, time: clockNow() })

const STATUS_TEXT = {
  ready: 'متصل · ذكاء اصطناعي',
  missing: 'المفتاح ما تسجّلش في السيرفر',
  unknown: 'جاري التحقّق…',
}

const SAVE_FAILED_NOTICE =
  'الجواب هذا ما تسجّلش في سجل المحادثات (مشكل في التخزين). المحادثة تنجم تكمّل، أما التخزين لازم يتراجع.'

/** The task store the app provider persists to — used to prove a write landed. */
const TASKS_STORAGE_KEY = 'nayro:tasks:v1'

/** Ids currently persisted, or null when the storage cannot be read at all. */
const readPersistedTaskIds = () => {
  try {
    const raw = window.localStorage.getItem(TASKS_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.map((task) => task.id) : null
  } catch {
    return null
  }
}

/**
 * Wording for a rule-engine write. Success is claimed only for a write the
 * store actually confirmed; anything else is reported as unconfirmed instead of
 * pretending it worked.
 */
function actionOutcome(applied) {
  if (!applied) return null
  if (!applied.confirmed) {
    return {
      tone: 'error',
      text: '⚠️ ما تأكّدتش العملية في مخزن المهام، فما نقولكش أنها صارت. عاود جرّب من صفحة المهام.',
    }
  }
  const storageNote =
    applied.persisted === false ? ' (التخزين المحلي في هذا المتصفح ما سجّلش)' : ''
  switch (applied.kind) {
    case 'create':
      return { text: `✅ تزادت المهمة «${applied.title}» و تأكّد تخزينها${storageNote}.` }
    case 'complete':
      return { text: `✅ تكمّلت المهمة «${applied.title}» و تأكّد التخزين${storageNote}.` }
    case 'reschedule':
      return { text: `✅ تبدّل آخر أجل «${applied.title}» لـ ${applied.due} و تأكّد التخزين${storageNote}.` }
    case 'delete':
      return { text: `🗑️ تحيّدت المهمة «${applied.title}» و تأكّد الحذف${storageNote}.` }
    case 'delete_event':
      return { text: `🗑️ تحيّد الموعد «${applied.title}» و تأكّد الحذف.` }
    case 'apply_plan':
      return {
        text: `✅ تسجّل البرنامج في الأجندة: ${applied.added} حصة جديدة${applied.removed ? ` و تحيّدت ${applied.removed} حصة قديمة` : ''} — المواعيد العادية ما تمسّتش${storageNote}.`,
      }
    case 'apply_plan_failed':
      return { tone: 'error', text: `⚠️ ما تسجّلش البرنامج: ${applied.message}` }
    default:
      return null
  }
}

/** A stored message as the chat list renders it. */
const fromStoredMessage = (message) => ({
  id: message.id,
  role: message.role,
  text: message.text,
  sources: Array.isArray(message.sources) ? message.sources : [],
  search: message.search || null,
  tone: message.isError ? 'error' : undefined,
  time: timeLabel(message.createdAt),
})

const sortSummaries = (items) =>
  [...items].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())

export default function Assistant() {
  const {
    tasks,
    events,
    files,
    folders,
    addTask,
    updateTask,
    deleteTask,
    deleteEvent,
    applyPlannerSchedule,
    getSnapshot,
  } = useAppData()
  const [messages, setMessages] = useState(() => [welcomeMessage()])
  const [input, setInput] = useState('')
  const [typing, setTyping] = useState(false)
  const [status, setStatus] = useState('unknown')
  const [searchMode, setSearchMode] = useState('auto')
  const [language, setLanguage] = useState('ar-TN')
  const [searx, setSearx] = useState({ configured: false, instance: null, engines: [] })

  // --- persistent history -------------------------------------------------
  const [conversationId, setConversationId] = useState(null)
  const [conversationTitle, setConversationTitle] = useState('')
  const [historyItems, setHistoryItems] = useState([])
  const [historyStatus, setHistoryStatus] = useState('loading')
  const [historyError, setHistoryError] = useState(null)
  const [storageInfo, setStorageInfo] = useState(null)
  const [openStatus, setOpenStatus] = useState('idle')
  const [openError, setOpenError] = useState(null)
  const [pendingDelete, setPendingDelete] = useState(null)
  const [deletingId, setDeletingId] = useState(null)
  const [deleteError, setDeleteError] = useState(null)
  const [saveNotice, setSaveNotice] = useState(null)

  const listRef = useRef(null)
  const aliveRef = useRef(true)
  // Synchronous guard: `typing` state updates on the next render, so two quick
  // submits in the same tick could otherwise both reach the server.
  const pendingRef = useRef(false)
  // The conversation the next message continues (state alone can be stale
  // inside an in-flight request).
  const activeIdRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    const node = listRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, typing])

  useEffect(() => {
    let cancelled = false
    fetchSearchStatus().then((info) => {
      if (!cancelled) setSearx(info)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch('/api/assistant/status')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!cancelled) setStatus(data?.configured ? 'ready' : 'missing')
      })
      .catch(() => {
        if (!cancelled) setStatus('unknown')
      })
    return () => {
      cancelled = true
    }
  }, [])

  /** Loads the conversation list, optionally opening the most recent one. */
  const loadHistory = async ({ openLatest = false } = {}) => {
    setHistoryStatus('loading')
    setHistoryError(null)
    try {
      const { storage, conversations } = await fetchConversations()
      if (!aliveRef.current) return null
      setHistoryItems(conversations)
      setStorageInfo(storage)
      setHistoryStatus('ready')
      if (openLatest && conversations.length > 0 && !activeIdRef.current) {
        await openConversation(conversations[0].id)
      }
      return conversations
    } catch (error) {
      if (!aliveRef.current) return null
      setHistoryStatus('error')
      setHistoryError(error?.message || 'ما نجمناش نقراو سجل المحادثات.')
      return null
    }
  }

  // On first load, reopen the most recent conversation so a refresh (or a
  // browser restart) lands back where the user left off.
  useEffect(() => {
    loadHistory({ openLatest: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openConversation = async (id) => {
    if (pendingRef.current) return
    setOpenStatus('loading')
    setOpenError(null)
    try {
      const conversation = await fetchConversation(id)
      if (!aliveRef.current) return
      setMessages(
        conversation.messages.length > 0
          ? conversation.messages.map(fromStoredMessage)
          : [welcomeMessage()],
      )
      setConversationId(conversation.id)
      setConversationTitle(conversation.title || '')
      activeIdRef.current = conversation.id
      setOpenStatus('idle')
      setSaveNotice(null)
    } catch (error) {
      if (!aliveRef.current) return
      setOpenStatus('error')
      setOpenError(error?.message || 'ما نجمناش نفتحو المحادثة.')
    }
  }

  /** Starts a fresh conversation; saved ones stay in the history list. */
  const startNewChat = () => {
    pendingRef.current = false
    setTyping(false)
    setConversationId(null)
    setConversationTitle('')
    activeIdRef.current = null
    setMessages([welcomeMessage()])
    setOpenStatus('idle')
    setOpenError(null)
    setSaveNotice(null)
  }

  const confirmDelete = async (id) => {
    setDeletingId(id)
    setDeleteError(null)
    try {
      await removeConversation(id)
      if (!aliveRef.current) return
      setHistoryItems((prev) => prev.filter((item) => item.id !== id))
      setPendingDelete(null)
      if (activeIdRef.current === id) startNewChat()
    } catch (error) {
      if (!aliveRef.current) return
      setDeleteError(error?.message || 'ما نجمناش نحذفو المحادثة.')
    } finally {
      if (aliveRef.current) setDeletingId(null)
    }
  }

  const rememberConversation = (summary) => {
    if (!summary?.id) return
    setHistoryItems((prev) =>
      sortSummaries([summary, ...prev.filter((item) => item.id !== summary.id)]),
    )
  }

  /**
   * Applies a rule-engine write and verifies it against the committed store.
   * Nothing here decides the wording — `actionOutcome` only reports what the
   * store confirms.
   */
  const applyAction = async (action) => {
    if (!action?.type) return null
    let applied = null

    if (action.type === 'create_task') {
      const created = addTask({ ...(action.payload || {}), done: false })
      applied = { kind: 'create', taskId: created?.id, title: action.payload?.title || '' }
    } else if (action.type === 'complete_task') {
      updateTask(action.taskId, { done: true })
      applied = { kind: 'complete', taskId: action.taskId, title: action.taskTitle }
    } else if (action.type === 'reschedule_task') {
      updateTask(action.taskId, { due: action.payload?.due })
      applied = {
        kind: 'reschedule',
        taskId: action.taskId,
        title: action.taskTitle,
        due: action.payload?.due,
      }
    } else if (action.type === 'delete_task') {
      deleteTask(action.taskId)
      applied = { kind: 'delete', taskId: action.taskId, title: action.taskTitle }
    } else if (action.type === 'delete_event') {
      deleteEvent(action.eventId)
      applied = { kind: 'delete_event', eventId: action.eventId, title: action.eventTitle }
    } else if (action.type === 'apply_plan') {
      // The server re-validates the approved slots against the current records
      // before anything reaches the calendar.
      try {
        const response = await fetch('/api/planner/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            data: buildRuleSnapshot({ tasks, events, files, folders }),
            date: action.date,
            entries: action.entries || [],
            removeEventIds: action.removeEventIds || [],
          }),
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload?.ok || !payload.result) {
          applied = {
            kind: 'apply_plan_failed',
            message: payload?.error?.message || 'السيرفر ما قبلش البرنامج.',
          }
        } else if (payload.result.rejected?.length > 0) {
          applied = {
            kind: 'apply_plan_failed',
            message: payload.result.rejected[0].message || 'فمّا حصة ما ولّاتش صالحة.',
          }
        } else {
          const stored = applyPlannerSchedule({
            events: payload.result.events,
            removeEventIds: payload.result.removedEventIds,
            date: payload.result.date,
          })
          applied = {
            kind: 'apply_plan',
            date: payload.result.date,
            expectedIds: stored.added.map((event) => event.id),
            removedIds: payload.result.removedEventIds || [],
            added: stored.added.length,
            removed: stored.removed,
          }
        }
      } catch {
        applied = { kind: 'apply_plan_failed', message: 'ما وصلناش للسيرفر. عاود جرّب.' }
      }
    }

    if (!applied) return null

    if (applied.kind === 'apply_plan') {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const live = typeof getSnapshot === 'function' ? getSnapshot() : { events: [] }
      const liveIds = new Set((live.events || []).map((event) => event.id))
      const confirmed =
        applied.expectedIds.every((id) => liveIds.has(id)) &&
        applied.removedIds.every((id) => !liveIds.has(id))
      return { ...applied, confirmed, persisted: null }
    }
    if (applied.kind === 'apply_plan_failed') return applied

    // Let React commit the update and the provider persist it, then verify the
    // real store rather than trusting the intention.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const snapshot = typeof getSnapshot === 'function' ? getSnapshot() : { tasks: [], events: [] }
    const stored =
      applied.kind === 'delete_event'
        ? (snapshot.events || []).find((event) => event.id === applied.eventId)
        : snapshot.tasks.find((task) => task.id === applied.taskId)

    const confirmed =
      applied.kind === 'create'
        ? Boolean(stored)
        : applied.kind === 'complete'
          ? Boolean(stored?.done)
          : applied.kind === 'reschedule'
            ? stored?.due === applied.due
            : !stored

    const persistedIds = applied.kind === 'delete_event' ? null : readPersistedTaskIds()
    return {
      ...applied,
      confirmed,
      persisted: persistedIds === null ? null : persistedIds.includes(applied.taskId),
    }
  }

  const send = async (rawText) => {
    const text = String(rawText ?? input).trim()
    if (!text || pendingRef.current || typing) return

    pendingRef.current = true

    const history = messages
      .filter((message) => !message.tone)
      .slice(-10)
      .map((message) => ({ role: message.role, text: message.text }))

    setMessages((prev) => [...prev, { id: nextId(), role: 'user', text, time: clockNow() }])
    setInput('')
    setTyping(true)
    setSaveNotice(null)

    try {
      const result = await generateReply(
        text,
        buildAssistantContext({ tasks, events, files, folders }),
        history,
        {
          searchMode,
          language,
          conversationId: activeIdRef.current,
          // The caller's own records for the deterministic rule answers (no model).
          data: buildRuleSnapshot({ tasks, events, files, folders }),
        },
      )
      if (!aliveRef.current) return
      // A deterministic answer may carry a proposed write. Apply it before
      // rendering so the appended confirmation reflects the store, not the plan.
      const applied =
        result.action && !result.action.needsConfirmation ? await applyAction(result.action) : null
      if (!aliveRef.current) return

      const outcome = actionOutcome(applied)
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          text: result.reply,
          sources: result.sources,
          search: result.search,
          mode: result.mode,
          intent: result.intent,
          // Deletions stay pending until the user confirms.
          action: result.action?.needsConfirmation ? result.action : null,
          time: clockNow(),
        },
        ...(outcome
          ? [{ id: nextId(), role: 'assistant', text: outcome.text, tone: outcome.tone, time: clockNow() }]
          : []),
      ])
      setStatus('ready')

      // The server owns the conversation: adopt its id/title and refresh the list.
      if (result.conversationId) {
        activeIdRef.current = result.conversationId
        setConversationId(result.conversationId)
      }
      if (result.conversation) {
        setConversationTitle(result.conversation.title || '')
        rememberConversation(result.conversation)
        setHistoryStatus('ready')
      } else if (result.conversationId) {
        loadHistory()
      }
      if (result.history && result.history.saved === false) setSaveNotice(SAVE_FAILED_NOTICE)
    } catch (error) {
      if (!aliveRef.current) return
      // The turn may still have been stored (the user message, at least), so
      // refresh the list instead of pretending nothing happened.
      if (!activeIdRef.current) loadHistory()
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          tone: 'error',
          code: error?.code || 'unknown',
          retryText: text,
          text: error?.message || 'ما نجمناش نجاوبو توّا. عاود جرّب.',
          time: clockNow(),
        },
      ])
      if (error?.code === 'missing_key') setStatus('missing')
    } finally {
      pendingRef.current = false
      if (aliveRef.current) setTyping(false)
    }
  }

  /** Runs a write the assistant asked to confirm (deletions). */
  const confirmAction = async (message) => {
    const action = message?.action
    if (!action || pendingRef.current) return
    pendingRef.current = true
    setMessages((prev) =>
      prev.map((item) => (item.id === message.id ? { ...item, action: null } : item)),
    )
    try {
      const applied = await applyAction(action)
      if (!aliveRef.current) return
      const outcome = actionOutcome(applied)
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          text: outcome?.text || 'ما نجمناش نأكّدو العملية.',
          tone: outcome?.tone,
          time: clockNow(),
        },
      ])
    } finally {
      pendingRef.current = false
    }
  }

  /** Drops a pending write without touching the store. */
  const cancelAction = (message) => {
    setMessages((prev) => [
      ...prev.map((item) => (item.id === message.id ? { ...item, action: null } : item)),
      {
        id: nextId(),
        role: 'assistant',
        text: 'ما عملناش حتى حاجة — كل شيء باقي كيما هو.',
        time: clockNow(),
      },
    ])
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    send()
  }

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const storageNote = storageInfo
    ? storageInfo.durable === false
      ? 'محفوظ في السيرفر (بلا قاعدة بيانات): يصمد بعد تحديث الصفحة، أما إعادة النشر تحتاج DATABASE_URL.'
      : 'محفوظ في قاعدة البيانات — يصمد حتى بعد إعادة النشر.'
    : null

  return (
    <div className="assistant-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Icon name="sparkles" size={15} />
            مساعد ذكي · نموذج حقيقي عبر السيرفر
          </p>
          <h1>المساعد الذكي</h1>
          <p className="subtitle">
            اسأل على مهامك و مواعيدك، و نايرو يجاوبك من المعطيات اللي عندك في التطبيق — و ينجم يقلّب في الويب
            كي تحتاج معطيات حديثة، و يعطيك الروابط.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost" onClick={startNewChat} disabled={typing}>
            <Icon name="plus" size={16} />
            محادثة جديدة
          </button>
        </div>
      </header>

      <div className="assistant-layout">
        <aside className="history-panel card" aria-label="سجل المحادثات">
          <div className="history-head">
            <strong>
              <Icon name="message" size={15} />
              سجل المحادثات
            </strong>
            <button
              type="button"
              className="history-new"
              onClick={startNewChat}
              disabled={typing}
              title="محادثة جديدة"
            >
              <Icon name="plus" size={14} />
              جديد
            </button>
          </div>

          {historyStatus === 'loading' && (
            <div className="history-skeleton" aria-live="polite">
              <span />
              <span />
              <span />
              <p>جاري تحميل المحادثات…</p>
            </div>
          )}

          {historyStatus === 'error' && (
            <div className="history-state is-error" role="alert">
              <p>{historyError}</p>
              <button type="button" className="msg-retry" onClick={() => loadHistory()}>
                <Icon name="refresh" size={13} />
                عاود جرّب
              </button>
            </div>
          )}

          {historyStatus === 'ready' && historyItems.length === 0 && (
            <div className="history-state">
              <p>ما فماش محادثات محفوظة توّا.</p>
              <p className="history-hint">ابدأ محادثة جديدة، و تولّي تلقاها هنا كل مرّة.</p>
            </div>
          )}

          {historyItems.length > 0 && (
            <ul className="history-list">
              {historyItems.map((item) => {
                const isActive = item.id === conversationId
                const isConfirming = pendingDelete === item.id
                return (
                  <li
                    key={item.id}
                    className={`history-item${isActive ? ' is-active' : ''}${
                      isConfirming ? ' is-confirming' : ''
                    }`}
                  >
                    <button
                      type="button"
                      className="history-open"
                      onClick={() => openConversation(item.id)}
                      disabled={typing || deletingId === item.id}
                      aria-current={isActive ? 'true' : undefined}
                    >
                      <span className="history-title">{item.title || 'محادثة بلا عنوان'}</span>
                      <span className="history-meta">
                        {formatWhen(item.updatedAt)} · {item.messageCount || 0} رسالة
                      </span>
                    </button>

                    {isConfirming ? (
                      <div className="history-confirm" role="group" aria-label="تأكيد الحذف">
                        <span>تحذف هالمحادثة نهائياً؟</span>
                        <div>
                          <button
                            type="button"
                            className="history-danger"
                            onClick={() => confirmDelete(item.id)}
                            disabled={deletingId === item.id}
                          >
                            {deletingId === item.id ? 'جاري الحذف…' : 'نعم، احذف'}
                          </button>
                          <button
                            type="button"
                            className="history-cancel"
                            onClick={() => {
                              setPendingDelete(null)
                              setDeleteError(null)
                            }}
                            disabled={deletingId === item.id}
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="history-delete"
                        onClick={() => {
                          setPendingDelete(item.id)
                          setDeleteError(null)
                        }}
                        disabled={typing || deletingId === item.id}
                        aria-label={`احذف محادثة: ${item.title || 'بلا عنوان'}`}
                        title="احذف المحادثة"
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {deleteError && (
            <p className="history-error" role="alert">
              {deleteError}
            </p>
          )}

          {storageNote && <p className="history-storage">{storageNote}</p>}
        </aside>

        <div className="chat-shell card">
          <div className="chat-head">
            <div className="chat-identity">
              <span className="chat-avatar">
                <Icon name="sparkles" size={19} />
              </span>
              <div>
                <strong>نايرو</strong>
                <span className="chat-status">
                  <i className={`status-dot${status === 'missing' ? ' is-warn' : ''}`} />
                  {STATUS_TEXT[status] || STATUS_TEXT.unknown}
                </span>
              </div>
            </div>
            <span className="badge badge-neutral">
              {conversationTitle ? conversationTitle : 'Think Less. Organize More.'}
            </span>
          </div>

          {openStatus === 'error' && (
            <p className="chat-banner is-error" role="alert">
              {openError}
            </p>
          )}
          {saveNotice && <p className="chat-banner is-warn">{saveNotice}</p>}

          <div className="chat-list" ref={listRef} aria-live="polite" aria-label="محادثة المساعد">
            {openStatus === 'loading' ? (
              <div className="chat-loading" aria-live="polite">
                <span />
                <span />
                <span />
                <p>جاري تحميل المحادثة…</p>
              </div>
            ) : (
              messages.map((message) => (
                <div key={message.id} className={`msg msg-${message.role}`}>
                  <span className="msg-avatar">
                    {message.role === 'assistant' ? (
                      <Icon name="sparkles" size={15} />
                    ) : (
                      initials(CURRENT_USER.name)
                    )}
                  </span>
                  <div className={`msg-bubble${message.tone === 'error' ? ' is-error' : ''}`}>
                    <p className="msg-text">{message.text}</p>

                    {message.sources?.length > 0 && (
                      <div className="msg-sources">
                        <span className="msg-sources-title">المصادر</span>
                        <ul>
                          {message.sources.map((source, index) => (
                            <li key={source.url}>
                              <a href={source.url} target="_blank" rel="noopener noreferrer">
                                <span className="msg-source-index">{index + 1}</span>
                                <span className="msg-source-label">{source.title}</span>
                              </a>
                              {source.engines?.length > 0 && (
                                <span className="msg-source-engines">
                                  {source.engines.map((engine) => (
                                    <span key={engine} className="engine-chip">
                                      {engine}
                                    </span>
                                  ))}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {message.search?.used && (
                      <span className="msg-search-badge">
                        {message.search.provider === 'searxng'
                          ? `بحث متعدد المحرّكات · ${message.search.enginesUsed.length} محرّك · ${message.sources?.length || 0} مصدر`
                          : `بحث في الويب · ${message.sources?.length || 0} مصدر`}
                      </span>
                    )}

                    {message.search?.provider === 'searxng' && message.search.enginesFailed?.length > 0 && (
                      <p className="msg-note">
                        محرّكات ما خدمتش توّا: {message.search.enginesFailed.map((entry) => entry.engine).join('، ')} — النتائج من المحرّكات اللي خدمت فقط.
                      </p>
                    )}

                    {message.search?.fallback && (
                      <p className="msg-note">
                        البحث متعدد المحرّكات ما تفعّلش ({fallbackReasonLabel(message.search.fallbackReason)})،
                        فاستعملنا البحث العادي تع نايرو — الروابط هذي ماشي من محرّكات SearXNG.
                      </p>
                    )}

                    {message.search?.unavailable && (
                      <p className="msg-note">البحث في الويب ما تفعّلش توّا، فالجواب هذا من معطيات التطبيق فقط.</p>
                    )}

                    {message.search?.requested && !message.search.used && !message.search.unavailable && (
                      <p className="msg-note">ما لقيناش مصادر في الويب لهذا السؤال، و ما نعرضولكش روابط مخترعة.</p>
                    )}
                    {message.mode === 'rules' && (
                      <p className="msg-note">⚡ جواب مباشر من معطياتك — بلا ذكاء اصطناعي.</p>
                    )}

                    {message.action?.needsConfirmation && (
                      <div className="msg-actions">
                        <button
                          type="button"
                          className="msg-action-confirm"
                          onClick={() => confirmAction(message)}
                          disabled={typing}
                        >
                          {message.action?.type === 'apply_plan' ? 'أكّد و طبّق البرنامج' : 'أكّد الحذف'}
                        </button>
                        <button
                          type="button"
                          className="msg-action-cancel"
                          onClick={() => cancelAction(message)}
                          disabled={typing}
                        >
                          ألغي
                        </button>
                      </div>
                    )}

                    {message.tone === 'error' && message.code === 'quota_exceeded' && (
                      <p className="msg-note">
                        ما عاودناش الطلب وحدنا باش ما نزيدوش نستهلكو الحدّ المجاني — إنت اللي تقرّر وقتاش تعاود.
                      </p>
                    )}
                    {message.tone === 'error' && message.retryText && (
                      <button
                        type="button"
                        className="msg-retry"
                        onClick={() => send(message.retryText)}
                        disabled={typing}
                      >
                        <Icon name="refresh" size={13} />
                        عاود جرّب
                      </button>
                    )}
                    <span className="msg-time">{message.time}</span>
                  </div>
                </div>
              ))
            )}

            {typing && (
              <div className="msg msg-assistant">
                <span className="msg-avatar">
                  <Icon name="sparkles" size={15} />
                </span>
                <div className="msg-bubble msg-typing" aria-label="نايرو يكتب">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
          </div>

          <div className="chat-prompts">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="chip chip-sm"
                onClick={() => send(prompt)}
                disabled={typing}
              >
                {prompt}
              </button>
            ))}
          </div>

          <div className="chat-options">
            <div className="chat-modes" role="group" aria-label="طريقة البحث">
              {['auto', 'multi'].map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`chat-mode-btn${searchMode === mode ? ' is-active' : ''}`}
                  aria-pressed={searchMode === mode}
                  onClick={() => setSearchMode(mode)}
                  disabled={typing}
                  title={
                    mode === 'multi' && !searx.configured
                      ? 'لازم عنوان SearXNG في إعدادات السيرفر'
                      : mode === 'multi'
                        ? `محرّكات: ${searx.engines.join(', ')}`
                        : 'البحث الافتراضي تع نايرو'
                  }
                >
                  <Icon name={mode === 'multi' ? 'layers' : 'search'} size={13} />
                  {SEARCH_MODE_LABELS[mode]}
                </button>
              ))}
            </div>

            <label className="chat-lang">
              <span>لغة الجواب</span>
              <select
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
                disabled={typing}
              >
                <option value="ar-TN">دارجة تونسية</option>
                <option value="en">English</option>
              </select>
            </label>
          </div>

          {searchMode === 'multi' && (
            <p className="chat-hint">
              {searx.configured
                ? `محرّكات متاحة: ${searx.engines.join(' · ')}${searx.instance ? ` — عبر ${searx.instance}` : ''}`
                : 'البحث متعدد المحرّكات ما تفعّلش في السيرفر: لازم SEARXNG_URL في Settings → Environment variables. توّا نستعملو البحث العادي تع نايرو.'}
            </p>
          )}

          <form className="chat-form" onSubmit={handleSubmit}>
            <input
              type="text"
              className="chat-input"
              placeholder="اكتب سؤالك هنا... مثلاً: شنوة عندي اليوم؟"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              aria-label="اكتب رسالة للمساعد"
              autoComplete="off"
            />
            <button type="submit" className="btn btn-primary chat-send" disabled={!input.trim() || typing}>
              <Icon name="send" size={17} />
              <span className="chat-send-label">أرسل</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
