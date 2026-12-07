import { useEffect, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { CURRENT_USER } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import { generateReply, QUICK_PROMPTS } from '../utils/assistant.js'
import { initials } from '../utils/format.js'
import './Assistant.css'

let messageId = 0
const nextId = () => {
  messageId += 1
  return `m-${Date.now()}-${messageId}`
}

const clockNow = () =>
  new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

const WELCOME = {
  id: 'm-welcome',
  role: 'assistant',
  time: '',
  text:
    'أهلا بيك في نايرو 👋\nأنا مساعدك الشخصي. نجم نجاوبك على المهام، المواعيد و الملفات اللي عندك.\nجرّب تسألني: "شنوة عندي اليوم؟" ولا اضغط على واحد من الاقتراحات تحت.',
}

export default function Assistant() {
  const { tasks, events, files, folders } = useAppData()
  const [messages, setMessages] = useState([{ ...WELCOME, time: clockNow() }])
  const [input, setInput] = useState('')
  const [typing, setTyping] = useState(false)
  const listRef = useRef(null)
  const timerRef = useRef(null)

  useEffect(() => {
    const node = listRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, typing])

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const send = (rawText) => {
    const text = String(rawText ?? input).trim()
    if (!text || typing) return

    const userMessage = { id: nextId(), role: 'user', text, time: clockNow() }
    setMessages((prev) => [...prev, userMessage])
    setInput('')
    setTyping(true)

    timerRef.current = setTimeout(() => {
      const reply = generateReply(text, { tasks, events, files, folders })
      setMessages((prev) => [...prev, { id: nextId(), role: 'assistant', text: reply, time: clockNow() }])
      setTyping(false)
    }, 650)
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
    clearTimeout(timerRef.current)
    setTyping(false)
    setMessages([{ ...WELCOME, time: clockNow() }])
  }

  return (
    <div className="assistant-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Icon name="sparkles" size={15} />
            مساعد محلي · بلا أي مفتاح API
          </p>
          <h1>المساعد الذكي</h1>
          <p className="subtitle">اسأل على مهامك و مواعيدك، و نايرو يجاوبك من المعطيات اللي عندك في التطبيق.</p>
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
                <i className="status-dot" />
                متصل · نسخة تجريبية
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
              <div className="msg-bubble">
                <p className="msg-text">{message.text}</p>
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
