import { useMemo, useState } from 'react'
import Icon from '../components/Icon.jsx'
import Modal from '../components/Modal.jsx'
import TaskForm from '../components/TaskForm.jsx'
import { PRIORITIES } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import { relativeDay, todayISO } from '../utils/date.js'
import { pluralTasks } from '../utils/format.js'
import './Tasks.css'

const FILTERS = [
  { id: 'all', label: 'الكل' },
  { id: 'pending', label: 'باقية' },
  { id: 'done', label: 'مكمّلة' },
  { id: 'today', label: 'اليوم' },
]

function TaskRow({ task, onToggle, onEdit, onDelete }) {
  const priority = PRIORITIES[task.priority] || PRIORITIES.medium
  return (
    <article className={`task-row ${task.done ? 'is-done' : ''}`}>
      <button
        type="button"
        className="check-btn check-btn-lg"
        onClick={onToggle}
        aria-pressed={task.done}
        aria-label={task.done ? `رجّع المهمة ${task.title}` : `كمّل المهمة ${task.title}`}
      >
        {task.done && <Icon name="check" size={14} />}
      </button>

      <div className="task-content">
        <h3 className="task-title">{task.title}</h3>
        {task.notes && <p className="task-notes">{task.notes}</p>}
        <div className="task-meta">
          <span className="badge badge-neutral">{task.category}</span>
          <span className={`badge badge-${priority.tone}`}>{priority.label}</span>
          <span className="task-meta-item">
            <Icon name="calendar" size={12} />
            {relativeDay(task.due)}
          </span>
          {task.time && (
            <span className="task-meta-item">
              <Icon name="clock" size={12} />
              {task.time}
            </span>
          )}
        </div>
      </div>

      <div className="task-actions">
        <button type="button" className="icon-btn" onClick={onEdit} aria-label={`عدّل المهمة ${task.title}`}>
          <Icon name="edit" size={17} />
        </button>
        <button
          type="button"
          className="icon-btn is-danger"
          onClick={onDelete}
          aria-label={`حيّد المهمة ${task.title}`}
        >
          <Icon name="trash" size={17} />
        </button>
      </div>
    </article>
  )
}

export default function Tasks() {
  const { tasks, stats, addTask, updateTask, toggleTask, deleteTask, resetSampleData } = useAppData()
  const [filter, setFilter] = useState('all')
  const [priority, setPriority] = useState('all')
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState(null)
  const [toDelete, setToDelete] = useState(null)

  const counts = useMemo(
    () => ({
      all: tasks.length,
      pending: tasks.filter((task) => !task.done).length,
      done: tasks.filter((task) => task.done).length,
      today: tasks.filter((task) => task.due === todayISO()).length,
    }),
    [tasks],
  )

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    return tasks
      .filter((task) => {
        if (filter === 'pending') return !task.done
        if (filter === 'done') return task.done
        if (filter === 'today') return task.due === todayISO()
        return true
      })
      .filter((task) => priority === 'all' || task.priority === priority)
      .filter((task) => {
        if (!term) return true
        return (
          task.title.toLowerCase().includes(term) ||
          (task.notes || '').toLowerCase().includes(term) ||
          task.category.includes(term)
        )
      })
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1
        if (a.due !== b.due) return a.due < b.due ? -1 : 1
        return String(a.time || '99:99').localeCompare(String(b.time || '99:99'))
      })
  }, [tasks, filter, priority, query])

  const handleSubmit = (values) => {
    if (modal?.mode === 'edit' && modal.task) {
      updateTask(modal.task.id, values)
    } else {
      addTask(values)
    }
    setModal(null)
  }

  const confirmDelete = () => {
    if (!toDelete) return
    deleteTask(toDelete.id)
    setToDelete(null)
  }

  return (
    <div className="tasks-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Icon name="tasks" size={15} />
            {pluralTasks(stats.pending)} باقية
          </p>
          <h1>المهام</h1>
          <p className="subtitle">زيد، عدّل، كمّل ولا حيّد أي مهمة — كل شي يتسجّل مباشرة في المتصفح.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost" onClick={resetSampleData}>
            <Icon name="refresh" size={16} />
            رجّع التجريبي
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModal({ mode: 'add' })}>
            <Icon name="plus" size={17} />
            زيد مهمة
          </button>
        </div>
      </header>

      <section className="tasks-toolbar" aria-label="فلترة المهام">
        <div className="filter-row">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`chip ${filter === item.id ? 'is-active' : ''}`}
              onClick={() => setFilter(item.id)}
              aria-pressed={filter === item.id}
            >
              {item.label}
              <span className="chip-count">{counts[item.id]}</span>
            </button>
          ))}
        </div>

        <div className="toolbar-right">
          <div className="search">
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="لوّج على مهمة..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="لوّج على مهمة"
            />
          </div>
          <select
            className="input select-sm"
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
            aria-label="فلترة حسب الأولوية"
          >
            <option value="all">كل الأولويات</option>
            {Object.values(PRIORITIES).map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="task-list" aria-live="polite">
        {visible.length ? (
          visible.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              onToggle={() => toggleTask(task.id)}
              onEdit={() => setModal({ mode: 'edit', task })}
              onDelete={() => setToDelete(task)}
            />
          ))
        ) : (
          <div className="card empty-state">
            <span className="empty-emoji">🔍</span>
            <strong>ما لقيناش مهام</strong>
            <p>بدّل الفلتر ولا لوّج بكلمة أخرى، ولا زيد مهمة جديدة.</p>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => setModal({ mode: 'add' })}>
              زيد مهمة
            </button>
          </div>
        )}
      </section>

      <p className="tasks-foot">
        {visible.length} من {tasks.length} مهمة معروضة · {stats.completed} مكمّلة ({stats.progress}%)
      </p>

      {modal && (
        <Modal
          title={modal.mode === 'edit' ? 'عدّل المهمة' : 'مهمة جديدة'}
          subtitle={modal.mode === 'edit' ? 'بدّل اللي تحب و اضغط حفظ.' : 'اكتب التفاصيل و نايرو يرتّبها لك.'}
          onClose={() => setModal(null)}
        >
          <TaskForm
            initial={modal.task}
            onSubmit={handleSubmit}
            onCancel={() => setModal(null)}
            submitLabel={modal.mode === 'edit' ? 'حفظ التعديل' : 'زيد المهمة'}
          />
        </Modal>
      )}

      {toDelete && (
        <Modal
          title="تحيّد المهمة؟"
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
          <p className="muted small">
            المهمة باش تتحيّد من القائمة. تنجم ترجّع المعطيات التجريبية من فوق وقت ما تحب.
          </p>
        </Modal>
      )}
    </div>
  )
}
