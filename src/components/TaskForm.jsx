import { useState } from 'react'
import { PRIORITIES, TASK_CATEGORIES } from '../data/sampleData.js'
import { todayISO } from '../utils/date.js'

const emptyTask = () => ({
  title: '',
  notes: '',
  priority: 'medium',
  due: todayISO(),
  time: '',
  category: TASK_CATEGORIES[0],
})

export default function TaskForm({ initial, onSubmit, onCancel, submitLabel = 'زيد المهمة' }) {
  const [form, setForm] = useState(() => ({ ...emptyTask(), ...initial }))
  const [error, setError] = useState('')

  const update = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    if (key === 'title' && error) setError('')
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    if (!form.title.trim()) {
      setError('لازم تكتب عنوان للمهمة')
      return
    }
    onSubmit({
      ...form,
      title: form.title.trim(),
      notes: form.notes.trim(),
    })
  }

  return (
    <form className="task-form" onSubmit={handleSubmit} noValidate>
      <label className="field">
        <span className="field-label">عنوان المهمة</span>
        <input
          type="text"
          className={`input ${error ? 'is-invalid' : ''}`}
          value={form.title}
          onChange={update('title')}
          placeholder="مثال: خلّص تقرير المشروع"
          autoFocus
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'task-title-error' : undefined}
        />
        {error && (
          <span className="field-error" id="task-title-error">
            {error}
          </span>
        )}
      </label>

      <label className="field">
        <span className="field-label">تفاصيل (اختياري)</span>
        <textarea
          className="input textarea"
          rows={2}
          value={form.notes}
          onChange={update('notes')}
          placeholder="زيد شوية تفاصيل على المهمة..."
        />
      </label>

      <div className="field-row">
        <label className="field">
          <span className="field-label">الأولوية</span>
          <select className="input" value={form.priority} onChange={update('priority')}>
            {Object.values(PRIORITIES).map((priority) => (
              <option key={priority.id} value={priority.id}>
                {priority.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">التصنيف</span>
          <select className="input" value={form.category} onChange={update('category')}>
            {TASK_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span className="field-label">التاريخ</span>
          <input type="date" className="input" value={form.due} onChange={update('due')} />
        </label>

        <label className="field">
          <span className="field-label">الساعة (اختياري)</span>
          <input type="time" className="input" value={form.time} onChange={update('time')} />
        </label>
      </div>

      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          إلغاء
        </button>
        <button type="submit" className="btn btn-primary">
          {submitLabel}
        </button>
      </div>
    </form>
  )
}
