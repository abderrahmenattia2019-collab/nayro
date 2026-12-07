import { useMemo, useState } from 'react'
import EventForm from '../components/EventForm.jsx'
import Icon from '../components/Icon.jsx'
import Modal from '../components/Modal.jsx'
import { EVENT_TYPES, PRIORITIES } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import {
  AR_WEEKDAYS_SHORT,
  buildMonthMatrix,
  formatFullDate,
  formatMonthLabel,
  parseISODate,
  relativeDay,
  todayISO,
} from '../utils/date.js'
import './Calendar.css'

function groupByDate(list) {
  const map = {}
  list.forEach((item) => {
    if (!map[item.date]) map[item.date] = []
    map[item.date].push(item)
  })
  Object.values(map).forEach((group) =>
    group.sort((a, b) => String(a.time || '').localeCompare(String(b.time || ''))),
  )
  return map
}

export default function CalendarPage() {
  const { events, tasks, addEvent, updateEvent, deleteEvent } = useAppData()
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
  const [selected, setSelected] = useState(todayISO())
  const [modal, setModal] = useState(null)
  const [toDelete, setToDelete] = useState(null)

  const cells = useMemo(() => buildMonthMatrix(cursor.year, cursor.month), [cursor])
  const eventsByDate = useMemo(() => groupByDate(events), [events])
  const tasksByDate = useMemo(() => groupByDate(tasks), [tasks])

  const selectedEvents = eventsByDate[selected] || []
  const selectedTasks = tasksByDate[selected] || []
  const monthEvents = events.filter((event) => {
    const date = parseISODate(event.date)
    return date.getMonth() === cursor.month && date.getFullYear() === cursor.year
  })

  const move = (delta) => {
    setCursor((current) => {
      const next = new Date(current.year, current.month + delta, 1)
      return { year: next.getFullYear(), month: next.getMonth() }
    })
  }

  const goToday = () => {
    const now = new Date()
    setCursor({ year: now.getFullYear(), month: now.getMonth() })
    setSelected(todayISO())
  }

  /** All event writes stay in the browser (AppDataContext + localStorage). */
  const handleSubmit = (values) => {
    if (modal?.mode === 'edit' && modal.event) {
      updateEvent(modal.event.id, values)
    } else {
      addEvent(values)
      setSelected(values.date)
    }
    setModal(null)
  }

  const confirmDelete = () => {
    if (toDelete) deleteEvent(toDelete.id)
    setToDelete(null)
  }

  return (
    <div className="calendar-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Icon name="calendar" size={15} />
            {monthEvents.length} مواعيد هذا الشهر
          </p>
          <h1>التقويم</h1>
          <p className="subtitle">شوف مواعيدك و مهامك مرتّبة بالنهار. اضغط على أي نهار باش تشوف التفاصيل.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost" onClick={goToday}>
            <Icon name="target" size={16} />
            اليوم
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setModal({ mode: 'add' })}
          >
            <Icon name="plus" size={16} />
            زيد موعد
          </button>
        </div>
      </header>

      <div className="calendar-layout">
        <section className="card calendar-card">
          <div className="calendar-head">
            <div className="calendar-title">
              <h2>{formatMonthLabel(new Date(cursor.year, cursor.month, 1))}</h2>
              <span className="calendar-sub">{monthEvents.length} مواعيد · {cells.filter((c) => c.inMonth).length} أيام</span>
            </div>
            <div className="calendar-nav">
              <button type="button" className="icon-btn" onClick={() => move(-1)} aria-label="الشهر الفايت">
                <Icon name="chevronRight" size={18} />
              </button>
              <button type="button" className="icon-btn" onClick={() => move(1)} aria-label="الشهر الجاي">
                <Icon name="chevronLeft" size={18} />
              </button>
            </div>
          </div>

          <div className="calendar-weekdays" aria-hidden="true">
            {AR_WEEKDAYS_SHORT.map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>

          <div className="calendar-grid" role="grid" aria-label="أيام الشهر">
            {cells.map((cell) => {
              const dayEvents = eventsByDate[cell.iso] || []
              const dayTasks = (tasksByDate[cell.iso] || []).filter((task) => !task.done)
              const isSelected = selected === cell.iso
              return (
                <button
                  type="button"
                  key={cell.iso}
                  className={`calendar-day ${cell.inMonth ? '' : 'is-outside'} ${
                    cell.isToday ? 'is-today' : ''
                  } ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => setSelected(cell.iso)}
                  aria-pressed={isSelected}
                  aria-label={`${cell.day} — ${dayEvents.length} مواعيد، ${dayTasks.length} مهام`}
                >
                  <span className="day-number">{cell.day}</span>
                  <span className="day-dots">
                    {dayEvents.slice(0, 3).map((event) => (
                      <span key={event.id} className={`dot dot-${EVENT_TYPES[event.type]?.tone || 'accent'}`} />
                    ))}
                    {dayTasks.length > 0 && <span className="dot dot-task" />}
                  </span>
                  {dayEvents.length > 0 && <span className="day-count">{dayEvents.length}</span>}
                </button>
              )
            })}
          </div>

          <div className="calendar-legend">
            <span><i className="dot dot-accent" /> عمل</span>
            <span><i className="dot dot-pink" /> شخصي</span>
            <span><i className="dot dot-info" /> دراسة</span>
            <span><i className="dot dot-success" /> صحة</span>
            <span><i className="dot dot-task" /> مهمة</span>
          </div>
        </section>

        <section className="card day-panel">
          <div className="card-head">
            <div>
              <h2 className="card-title">
                <Icon name="calendar" size={18} />
                {selected === todayISO() ? 'اليوم' : formatFullDate(parseISODate(selected))}
              </h2>
              <p className="day-panel-sub">{relativeDay(selected)}</p>
            </div>
            <span className="badge badge-neutral">{selectedEvents.length + selectedTasks.length} عنصر</span>
          </div>

          {selectedEvents.length > 0 && (
            <div className="day-section">
              <p className="day-section-title">المواعيد</p>
              <ul className="day-events">
                {selectedEvents.map((event) => (
                  <li key={event.id} className={`day-event event-${EVENT_TYPES[event.type]?.tone || 'accent'}`}>
                    <span className="day-event-time">{event.time}</span>
                    <div className="day-event-body">
                      <span className="day-event-title">{event.title}</span>
                      <span className="day-event-place">{event.place}</span>
                    </div>
                    <span className={`badge badge-${EVENT_TYPES[event.type]?.tone || 'neutral'}`}>
                      {EVENT_TYPES[event.type]?.label || 'موعد'}
                    </span>
                    <span className="day-event-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setModal({ mode: 'edit', event })}
                        aria-label={`عدّل الموعد: ${event.title}`}
                      >
                        <Icon name="edit" size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn is-danger"
                        onClick={() => setToDelete(event)}
                        aria-label={`حيّد الموعد: ${event.title}`}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {selectedTasks.length > 0 && (
            <div className="day-section">
              <p className="day-section-title">المهام</p>
              <ul className="day-tasks">
                {selectedTasks.map((task) => (
                  <li key={task.id} className={task.done ? 'is-done' : ''}>
                    <Icon name="circleCheck" size={15} />
                    <span>{task.title}</span>
                    <span className={`badge badge-${PRIORITIES[task.priority]?.tone || 'info'}`}>
                      {PRIORITIES[task.priority]?.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!selectedEvents.length && !selectedTasks.length && (
            <div className="empty-state">
              <span className="empty-emoji">🍃</span>
              <strong>نهار خالي</strong>
              <p>ما فماش مواعيد ولا مهام في هذا النهار. استغلّها للراحة 🙂</p>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setModal({ mode: 'add' })}
              >
                <Icon name="plus" size={16} />
                زيد موعد لهالنهار
              </button>
            </div>
          )}
        </section>
      </div>

      {modal && (
        <Modal
          title={modal.mode === 'edit' ? 'عدّل الموعد' : 'موعد جديد'}
          subtitle={
            modal.mode === 'edit'
              ? 'بدّل اللي تحب و اضغط حفظ.'
              : 'المواعيد تتسجّل في الجهاز متاعك، بلا إنترنت و بلا ذكاء اصطناعي.'
          }
          onClose={() => setModal(null)}
        >
          <EventForm
            initial={modal.mode === 'edit' ? modal.event : { date: selected }}
            onSubmit={handleSubmit}
            onCancel={() => setModal(null)}
            submitLabel={modal.mode === 'edit' ? 'حفظ التعديل' : 'زيد الموعد'}
          />
        </Modal>
      )}

      {toDelete && (
        <Modal
          title="تحيّد الموعد؟"
          subtitle={toDelete.title}
          onClose={() => setToDelete(null)}
          footer={
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setToDelete(null)}>
                إلغاء
              </button>
              <button type="button" className="btn btn-danger" onClick={confirmDelete}>
                <Icon name="trash" size={16} />
                حيّد
              </button>
            </div>
          }
        >
          <p className="modal-note">الموعد يتحيّد من التقويم نهائياً. تنجم ترجّعو من بعد بيدك.</p>
        </Modal>
      )}
    </div>
  )
}
