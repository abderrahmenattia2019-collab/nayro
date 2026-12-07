import { useEffect, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { CURRENT_USER } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import { buildAssistantContext, fetchSearchStatus, generateReply, QUICK_PROMPTS } from '../utils/assistant.js'
import { initials } from '../utils/format.js'
import './Assistant.css'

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

const clockNow = () =>  new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

const WELCOME = {
  id: 'm-welcome',
  role: 'assistant',
  time: '',
  text:
    'أهلا بيك في نايرو 👋\nأنا مساعدك الشخصي. نجم نجاوبك على المهام، المواعيد و الملفات اللي عندك.\nجرّب تسألني: "شنوة عندي اليوم؟" ولا اضغط على واحد من الاقتراحات تحت.',
}

const STATUS_TEXT = {
  ready: 'متصل · ذكاء اصطناعي',
  missing: 'المفتاح ما تسجّلش في السيرفر',
  unknown: 'جاري التحقّق…',
}

export default function Assistant() {
  const { tasks, events, files, folders } = useAppData()
  const [messages, setMessages] = useState([{ ...WELCOME, time: clockNow() }])
  const [input, setInput] = useState('')
  const [typing, setTyping] = useState(false)
  const [status, setStatus] = useState('unknown')
  const [searchMode, setSearchMode] = useState('auto')
  const [language, setLanguage] = useState('ar-TN')
  const [searx, setSearx] = useState({ configured: false, instance: null, engines: [] })
  const listRef = useRef(null)
  const aliveRef = useRef(true)
  // Synchronous guard: `typing` state updates on the next render, so two quick
  // submits in the same tick could otherwise both reach the server.
  const pendingRef = useRef(false)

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

    try {
      const result = await generateReply(
        text,
        buildAssistantContext({ tasks, events, files, folders }),
        history,
        { searchMode, language },
      )
      if (!aliveRef.current) return
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          text: result.reply,
          sources: result.sources,
          search: result.search,
          time: clockNow(),
        },
      ])
      setStatus('ready')
    } catch (error) {
      if (!aliveRef.current) return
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

  const clearChat = () => {
    pendingRef.current = false
    setTyping(false)
    setMessages([{ ...WELCOME, time: clockNow() }])
  }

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
          <button type="button" className="btn btn-ghost" onClick={clearChat}>
            <Icon name="refresh" size={16} />
            امسح المحادثة
          </button>
        </div>
      </header>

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
          <span className="badge badge-neutral">Think Less. Organize More.</span>
        </div>

        <div className="chat-list" ref={listRef} aria-live="polite" aria-label="محادثة المساعد">
          {messages.map((message) => (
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
          ))}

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
  )
}
