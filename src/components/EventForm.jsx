import { useState } from 'react'
import { EVENT_TYPES } from '../data/sampleData.js'
import { todayISO } from '../utils/date.js'

const emptyEvent = () => ({
  title: '',
  date: todayISO(),
  time: '09:00',
  place: '',
  type: 'work',
})

/**
 * Local event form. Writes straight into AppDataContext (localStorage), so the
 * calendar keeps working with no AI call and no server round-trip.
 */
export default function EventForm({ initial, onSubmit, onCancel, submitLabel = 'زيد الموعد' }) {
  const [form, setForm] = useState(() => ({ ...emptyEvent(), ...initial }))
  const [error, setError] = useState('')

  const update = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
    if (error) setError('')
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    if (!form.title.trim()) {
      setError('لازم تكتب عنوان للموعد')
      return
    }
    if (!form.date) {
      setError('لازم تختار نهار للموعد')
      return
    }
    onSubmit({
      ...form,
      title: form.title.trim(),
      place: form.place.trim(),
    })
  }

  return (
    <form className="task-form event-form" onSubmit={handleSubmit} noValidate>
      <label className="field">
        <span className="field-label">عنوان الموعد</span>
        <input
          type="text"
          className={`input ${error ? 'is-invalid' : ''}`}
          value={form.title}
          onChange={update('title')}
          placeholder="مثال: اجتماع مع الفريق"
          autoFocus
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'event-title-error' : undefined}
        />
        {error && (
          <span className="field-error" id="event-title-error">
            {error}
          </span>
        )}
      </label>

      <div className="field-row">
        <label className="field">
          <span className="field-label">النهار</span>
          <input type="date" className="input" value={form.date} onChange={update('date')} />
        </label>

        <label className="field">
          <span className="field-label">الساعة</span>
          <input type="time" className="input" value={form.time} onChange={update('time')} />
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span className="field-label">المكان (اختياري)</span>
          <input
            type="text"
            className="input"
            value={form.place}
            onChange={update('place')}
            placeholder="مثال: ميتينغ أونلاين"
          />
        </label>

        <label className="field">
          <span className="field-label">النوع</span>
          <select className="input" value={form.type} onChange={update('type')}>
            {Object.entries(EVENT_TYPES).map(([id, type]) => (
              <option key={id} value={id}>
                {type.label}
              </option>
            ))}
          </select>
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
