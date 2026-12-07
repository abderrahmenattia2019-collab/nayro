import Icon from '../components/Icon.jsx'
import { CURRENT_USER, EVENT_TYPES, PRIORITIES } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import {
  formatFullDate,
  greetingForHour,
  relativeDay,
  sortByDateAndTime,
  todayISO,
} from '../utils/date.js'
import { pluralTasks } from '../utils/format.js'
import './Dashboard.css'

const RING_RADIUS = 50
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export default function Dashboard({ onNavigate }) {
  const { tasks, files, stats, events, toggleTask } = useAppData()
  const today = todayISO()

  const todayTasks = tasks.filter((task) => task.due === today)
  const todayEvents = events.filter((event) => event.date === today).sort(sortByDateAndTime)

  const focusTasks = todayTasks.length
    ? todayTasks.slice(0, 4)
    : [...tasks].filter((task) => !task.done).slice(0, 4)

  const upcoming = events
    .filter((event) => event.date >= today && !(event.date === today))
    .sort(sortByDateAndTime)
    .slice(0, 4)

  const nextEvents = todayEvents.length ? todayEvents.slice(0, 4) : upcoming

  const statCards = [
    {
      id: 'today',
      label: 'مهام اليوم',
      value: stats.todayTotal,
      meta: `${stats.todayDone} مكمّلة`,
      icon: 'tasks',
      tone: 'accent',
    },
    {
      id: 'pending',
      label: 'مهام باقية',
      value: stats.pending,
      meta: 'مازالت تستنّى',
      icon: 'clock',
      tone: 'warning',
    },
    {
      id: 'done',
      label: 'مكمّلة',
      value: stats.completed,
      meta: `من ${stats.total} مهمة`,
      icon: 'circleCheck',
      tone: 'success',
    },
    {
      id: 'files',
      label: 'ملفات محفوظة',
      value: files.length,
      meta: 'في 5 مجلدات',
      icon: 'folder',
      tone: 'info',
    },
  ]

  return (
    <div className="dashboard">
      <section className="hero">
        <div className="hero-glow" aria-hidden="true" />
        <div className="hero-main">
          <p className="hero-eyebrow">
            <Icon name="calendar" size={15} />
            {formatFullDate()}
          </p>
          <h1 className="hero-title">
            {greetingForHour()}، {CURRENT_USER.name} 👋
          </h1>
          <p className="hero-sub">
            نايرو نظّمليك نهارك: المهام، المواعيد و الملفات كاملين في بلاصة واحدة. خمّم أقل، نظّم أكثر.
          </p>
          <div className="hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => onNavigate('tasks')}>
              <Icon name="plus" size={17} />
              زيد مهمة
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => onNavigate('calendar')}>
              <Icon name="calendar" size={17} />
              شوف التقويم
            </button>
          </div>
        </div>

        <div className="hero-side">
          <div className="ring-wrap">
            <svg viewBox="0 0 120 120" className="ring" role="img" aria-label={`تقدّمك ${stats.progress}%`}>
              <circle className="ring-track" cx="60" cy="60" r={RING_RADIUS} />
              <circle
                className="ring-value"
                cx="60"
                cy="60"
                r={RING_RADIUS}
                style={{
                  strokeDasharray: RING_CIRCUMFERENCE,
                  strokeDashoffset: RING_CIRCUMFERENCE * (1 - stats.progress / 100),
                }}
              />
            </svg>
            <div className="ring-label">
              <strong>{stats.progress}%</strong>
              <span>تقدّمك</span>
            </div>
          </div>
          <p className="ring-note">
            {stats.completed} من {stats.total} مهمة تكمّلت
          </p>
        </div>
      </section>

      <section className="stat-grid" aria-label="ملخص سريع">
        {statCards.map((card) => (
          <article className="stat-card" key={card.id}>
            <div className={`stat-icon tone-${card.tone}`}>
              <Icon name={card.icon} size={19} />
            </div>
            <div className="stat-body">
              <span className="stat-label">{card.label}</span>
              <strong className="stat-value">{card.value}</strong>
              <span className="stat-meta">{card.meta}</span>
            </div>
          </article>
        ))}
      </section>

      <div className="dashboard-grid">
        <section className="card">
          <div className="card-head">
            <h2 className="card-title">
              <Icon name="tasks" size={18} />
              {todayTasks.length ? 'مهام اليوم' : 'أقرب المهام'}
              <span className="count-pill">{focusTasks.length}</span>
            </h2>
            <button type="button" className="card-link" onClick={() => onNavigate('tasks')}>
              شوف الكل
              <Icon name="chevronRight" size={15} />
            </button>
          </div>

          {focusTasks.length ? (
            <ul className="mini-task-list">
              {focusTasks.map((task) => (
                <li className={`mini-task ${task.done ? 'is-done' : ''}`} key={task.id}>
                  <button
                    type="button"
                    className="check-btn"
                    onClick={() => toggleTask(task.id)}
                    aria-label={task.done ? 'رجّع المهمة للقائمة' : 'كمّل المهمة'}
                    aria-pressed={task.done}
                  >
                    {task.done && <Icon name="check" size={13} />}
                  </button>
                  <div className="mini-task-body">
                    <span className="mini-task-title">{task.title}</span>
                    <span className="mini-task-meta">
                      <Icon name="clock" size={12} />
                      {task.time || 'بلا وقت'} · {relativeDay(task.due)} · {task.category}
                    </span>
                  </div>
                  <span className={`badge badge-${PRIORITIES[task.priority]?.tone || 'info'}`}>
                    {PRIORITIES[task.priority]?.label || 'متوسطة'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-state">
              <span className="empty-emoji">🌤️</span>
              <strong>ما فماش مهام اليوم</strong>
              <p>نهارك خالي. تحب تزيد مهمة جديدة باش تبدا؟</p>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => onNavigate('tasks')}>
                زيد مهمة
              </button>
            </div>
          )}

          <p className="card-foot-note">{pluralTasks(stats.pending)} باقية في القائمة الكاملة</p>
        </section>

        <section className="card">
          <div className="card-head">
            <h2 className="card-title">
              <Icon name="calendar" size={18} />
              {todayEvents.length ? 'مواعيد اليوم' : 'المواعيد الجاية'}
            </h2>
            <button type="button" className="card-link" onClick={() => onNavigate('calendar')}>
              التقويم
              <Icon name="chevronRight" size={15} />
            </button>
          </div>

          {nextEvents.length ? (
            <ul className="event-list">
              {nextEvents.map((event) => (
                <li className="event-item" key={event.id}>
                  <div className="event-time">
                    <strong>{event.time}</strong>
                    <small>{relativeDay(event.date)}</small>
                  </div>
                  <div className="event-body">
                    <span className="event-title">{event.title}</span>
                    <span className="event-place">
                      <Icon name="target" size={12} />
                      {event.place}
                    </span>
                  </div>
                  <span className={`badge badge-${EVENT_TYPES[event.type]?.tone || 'neutral'}`}>
                    {EVENT_TYPES[event.type]?.label || 'موعد'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-state">
              <span className="empty-emoji">📅</span>
              <strong>ما فماش مواعيد</strong>
              <p>التقويم فارغ. تنجم تزيد موعد في التحديثات الجاية.</p>
            </div>
          )}
        </section>
      </div>

      <section className="card ai-cta">
        <div className="ai-cta-icon" aria-hidden="true">
          <Icon name="sparkles" size={22} />
        </div>
        <div className="ai-cta-text">
          <h2>تحب شوية مساعدة؟</h2>
          <p>اسأل المساعد الذكي: "شنوة عندي اليوم؟" ولا "قداش فمّا مهام باقية؟" و هو يجاوبك من معطياتك.</p>
        </div>
        <button type="button" className="btn btn-soft" onClick={() => onNavigate('assistant')}>
          افتح الشات
        </button>
      </section>
    </div>
  )
}
