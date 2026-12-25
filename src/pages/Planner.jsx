import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import Modal from '../components/Modal.jsx'
import { useAppData } from '../state/AppDataContext.jsx'
import { PRIORITY_LABELS, buildRuleSnapshot } from '../utils/assistant.js'
import { formatFullDate, todayISO } from '../utils/date.js'
import './Planner.css'

const UNSCHEDULED_REASONS = {
  day_over: 'وقت النهار وفى على البرنامج',
  too_long: 'المدة أطول من الوقت المتوفّر',
  no_time: 'ما فماش وقت كافي بين المواعيد',
}

const priorityText = (priority) => PRIORITY_LABELS[priority] || priority || 'عادية'

function minutesToTime(minutes) {
  const safe = Math.max(0, Math.min(24 * 60, Math.round(Number(minutes) || 0)))
  const h = Math.floor(safe / 60)
  const m = safe % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function timeToMinutes(time) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''))
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

function endTimeOf(entry) {
  const start = timeToMinutes(entry.start)
  if (start === null || !entry.duration) return ''
  return minutesToTime(start + entry.duration)
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) {
    const error = new Error(payload?.error?.message || 'ما نجمناش نتّصلو بالمخطّط اليومي.')
    error.code = payload?.error?.code || 'planner_unavailable'
    throw error
  }
  return payload
}

export default function PlannerPage({ onNavigate }) {
  const { applyPlannerSchedule, getSnapshot } = useAppData()
  const snapshot = () => buildRuleSnapshot(getSnapshot())
  const [status, setStatus] = useState('loading')
  const [loadError, setLoadError] = useState('')
  const [plan, setPlan] = useState(null)
  const [draft, setDraft] = useState([])
  const [removed, setRemoved] = useState([])
  const [check, setCheck] = useState(null)
  const [checking, setChecking] = useState(false)
  const [confirming, setConfirming] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [proposal, setProposal] = useState(null)
  const [rescheduleBusy, setRescheduleBusy] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadPlan = useCallback(async () => {
    setStatus('loading')
    setLoadError('')
    setProposal(null)
    setCheck(null)
    try {
      const payload = await postJson('/api/planner/generate', { data: snapshot() })
      if (!mountedRef.current) return null
      const nextPlan = payload.plan
      setPlan(nextPlan)
      setDraft(
        (nextPlan.proposal || []).map((item) => ({
          taskId: item.taskId,
          title: item.title,
          priority: item.priority,
          duration: item.duration,
          durationEstimated: Boolean(item.durationEstimated),
          overdue: Boolean(item.overdue),
          due: item.due || '',
          // The server returns BOTH numeric minutes (`start`) and the "HH:MM"
          // label (`time`); the draft and the <input type="time"> need "HH:MM".
          start: item.time || '',
        })),
      )
      setRemoved([])
      setStatus('ready')
      return nextPlan
    } catch (error) {
      if (!mountedRef.current) return null
      setLoadError(error?.message || 'ما نجمناش نجيبو معطيات المخطّط.')
      setStatus('error')
      return null
    }
  }, [])

  useEffect(() => {
    loadPlan()
  }, [loadPlan])

  // Live server-side validation of the current draft (conflicts, duplicates,
  // invalid times). Nothing is written to the calendar before confirmation.
  useEffect(() => {
    if (status !== 'ready' || !plan) return undefined
    if (draft.length === 0) {
      setCheck({ ok: true, rejected: [], warnings: [], acceptedCount: 0 })
      setChecking(false)
      return undefined
    }
    let cancelled = false
    setChecking(true)
    const timer = setTimeout(async () => {
      try {
        const payload = await postJson('/api/planner/validate', {
          data: snapshot(),
          date: plan.date,
          entries: draft.map((item) => ({ taskId: item.taskId, start: item.start, duration: item.duration })),
          removeEventIds: [],
        })
        if (!cancelled) setCheck(payload.check)
      } catch (error) {
        if (!cancelled) {
          setCheck({
            ok: false,
            rejected: [{ code: 'network', message: error?.message || 'ما نجمناش نتحقّقو من البرنامج.' }],
            warnings: [],
            acceptedCount: 0,
          })
        }
      } finally {
        if (!cancelled) setChecking(false)
      }
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [draft, plan, status])

  const moveEntry = (index, direction) => {
    setDraft((current) => {
      const target = index + direction
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const setEntryStart = (index, value) => {
    setDraft((current) => current.map((item, i) => (i === index ? { ...item, start: value } : item)))
  }

  const removeEntry = (index) => {
    setDraft((current) => {
      const item = current[index]
      if (!item) return current
      setRemoved((list) => [...list, item])
      return current.filter((_, i) => i !== index)
    })
  }

  const restoreRemoved = (index) => {
    setRemoved((current) => {
      const item = current[index]
      if (!item) return current
      setDraft((list) => [...list, item])
      return current.filter((_, i) => i !== index)
    })
  }

  const regenerate = async () => {
    setNotice(null)
    const fresh = await loadPlan()
    if (fresh) setNotice({ tone: 'default', text: 'جدّدنا المقترح من معطياتك الحالية.' })
  }

  const proposeReschedule = async () => {
    setRescheduleBusy(true)
    setNotice(null)
    try {
      const payload = await postJson('/api/planner/reschedule', { data: snapshot() })
      if (mountedRef.current) setProposal(payload.proposal)
    } catch (error) {
      if (mountedRef.current) setNotice({ tone: 'error', text: error?.message || 'ما نجمناش نحضّرو مقترح إعادة الجدولة.' })
    } finally {
      if (mountedRef.current) setRescheduleBusy(false)
    }
  }

  const openApplyConfirm = () => {
    if (!plan) return
    setConfirming({
      mode: 'apply',
      date: plan.date,
      entries: draft.map((item) => ({ taskId: item.taskId, title: item.title, start: item.start, duration: item.duration })),
      removeEventIds: [],
    })
  }

  const openRescheduleConfirm = () => {
    if (!proposal?.hasChanges) return
    setConfirming({
      mode: 'reschedule',
      date: proposal.date,
      entries: (proposal.entries || []).map((item) => ({
        taskId: item.taskId,
        title: item.title,
        start: item.start || item.time,
        duration: item.duration || 30,
      })),
      removeEventIds: proposal.removeEventIds || [],
    })
  }

  const confirmAndApply = async () => {
    const pending = confirming
    if (!pending) return
    setBusy(true)
    setNotice(null)
    try {
      const payload = await postJson('/api/planner/apply', {
        data: snapshot(),
        date: pending.date,
        entries: pending.entries,
        removeEventIds: pending.removeEventIds,
      })
      if (!mountedRef.current) return
      const result = payload.result
      const rejects = [...(result.rejected || []), ...(result.rejectedRemovals || [])]
      if (rejects.length > 0) {
        setCheck({ ok: false, rejected: rejects, warnings: result.warnings || [], acceptedCount: result.events?.length || 0 })
        setConfirming(null)
        setNotice({ tone: 'error', text: 'ما تسجّل شي في الأجندة: فمّا حصص ما صلحتش. راجع التحذيرات.' })
        return
      }
      const applied = applyPlannerSchedule({
        events: result.events,
        removeEventIds: result.removedEventIds,
        date: result.date,
      })
      setConfirming(null)
      setProposal(null)
      await loadPlan()
      if (!mountedRef.current) return
      setNotice({
        tone: 'success',
        text: `تسجّل البرنامج في الأجندة: ${applied.added.length} حصة جديدة${
          applied.removed ? ` و تحيّدت ${applied.removed} حصة قديمة` : ''
        }. المواعيد العادية ما تمسّتش.`,
      })
    } catch (error) {
      if (!mountedRef.current) return
      setConfirming(null)
      setNotice({ tone: 'error', text: error?.message || 'ما نجمناش نطبّقو البرنامج.' })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const totals = plan?.totals || {}
  const rejects = check?.rejected || []
  const canApply = Boolean(plan && draft.length > 0 && !checking && check?.ok && !busy)

  const overviewCards = useMemo(
    () => [
      { id: 'available', label: 'الوقت المتاح اليوم', value: `${totals.effectiveMinutes ?? 0} د`, meta: plan ? `${plan.window?.time || ''}–${plan.window?.endTime || ''}` : '' },
      { id: 'planned', label: 'وقت مقترح للمهام', value: `${totals.plannedMinutes ?? 0} د`, meta: `${draft.length} مهمة في البرنامج` },
      { id: 'breaks', label: 'راحات', value: `${totals.breakMinutes ?? 0} د`, meta: `${plan?.breaks?.length || 0} راحة` },
      { id: 'free', label: 'وقت حر متبقّي', value: `${totals.freeMinutes ?? 0} د`, meta: 'بعد البرنامج و الراحات' },
    ],
    [plan, totals, draft.length],
  )

  return (
    <div className="planner-page">
      <div className="page-head">
        <div>
          <span className="eyebrow">المخطّط اليومي</span>
          <h1>خطّط نهارك بلا ذكاء اصطناعي</h1>
          <p className="subtitle">
            {formatFullDate(todayISO())} · تنظيم بمهامك و مواعيدك الحقيقية فقط — بلا أي خدمة AI.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost" onClick={regenerate} disabled={status === 'loading'}>
            <Icon name="refresh" size={16} />
            جدّد المقترح
          </button>
          <button type="button" className="btn btn-soft" onClick={proposeReschedule} disabled={rescheduleBusy || status !== 'ready'}>
            <Icon name="clock" size={16} />
            {rescheduleBusy ? 'جاري التحضير…' : 'إعادة الجدولة'}
          </button>
        </div>
      </div>

      {notice && (
        <div className={`planner-notice is-${notice.tone || 'default'}`} role="status">
          {notice.text}
        </div>
      )}

      {status === 'loading' && (
        <section className="card planner-state">
          <Icon name="clock" size={22} />
          <p>جاري تحضير مقترح البرنامج…</p>
        </section>
      )}

      {status === 'error' && (
        <section className="card planner-state is-error">
          <Icon name="close" size={22} />
          <p>{loadError}</p>
          <div className="planner-state-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={loadPlan}>
              عاود جرّب
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate?.('tasks')}>
              روح للمهام
            </button>
          </div>
        </section>
      )}

      {status === 'ready' && plan && (
        <>
          <div className="planner-stats">
            {overviewCards.map((card) => (
              <article key={card.id} className="planner-stat">
                <span className="planner-stat-label">{card.label}</span>
                <strong className="planner-stat-value">{card.value}</strong>
                <small className="planner-stat-meta">{card.meta}</small>
              </article>
            ))}
          </div>

          {(plan.warnings?.length > 0 || plan.conflicts?.length > 0) && (
            <section className="planner-alerts">
              {plan.conflicts?.map((conflict, index) => (
                <p key={`c-${index}`} className="planner-alert is-danger">
                  ⚠️ {conflict.message}
                </p>
              ))}
              {plan.warnings?.map((warning, index) => (
                <p key={`w-${index}`} className="planner-alert is-warning">
                  ℹ️ {warning}
                </p>
              ))}
            </section>
          )}

          {proposal && (
            <section className="card planner-reschedule">
              <div className="card-head">
                <h2 className="card-title">مقترح إعادة الجدولة</h2>
                <button type="button" className="icon-btn" aria-label="سدّ المقترح" onClick={() => setProposal(null)}>
                  <Icon name="close" size={16} />
                </button>
              </div>
              {proposal.hasChanges ? (
                <>
                  <ul className="planner-change-list">
                    {(proposal.changes || []).map((change, index) => (
                      <li key={index}>• {change.message}</li>
                    ))}
                  </ul>
                  <p className="planner-hint">ما نطبّقو شي قبل ما تأكّد. المواعيد العادية ما نمسّوهاش.</p>
                  <div className="planner-reschedule-actions">
                    <button type="button" className="btn btn-primary btn-sm" onClick={openRescheduleConfirm}>
                      <Icon name="check" size={15} />
                      أكّد و طبّق التغييرات
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProposal(null)}>
                      خلّيها
                    </button>
                  </div>
                </>
              ) : (
                <p className="planner-hint">البرنامج المسجّل مازالو صالح — ما فماش تغيير لازم.</p>
              )}
            </section>
          )}

          <div className="planner-grid">
            <section className="card planner-preview">
              <div className="card-head">
                <div>
                  <h2 className="card-title">معاينة البرنامج المقترح</h2>
                  <p className="planner-hint">
                    اقتراح من نايرو — ماشي مواعيد مسجّلة. عدّل التوقيت، بدّل الترتيب، ولا حيّد مهمة بلا ما تحيّدها من قائمة مهامك.
                  </p>
                </div>
              </div>

              {draft.length === 0 ? (
                <p className="planner-empty">
                  ما فماش مهام في البرنامج المقترح. زيد مهامكم ولا جدّد المقترح.
                </p>
              ) : (
                <ol className="planner-slots">
                  {draft.map((item, index) => {
                    const end = endTimeOf(item)
                    return (
                      <li key={item.taskId} className={`planner-slot priority-${item.priority || 'medium'}`}>
                        <div className="planner-slot-main">
                          <span className={`planner-priority-dot is-${item.priority || 'medium'}`} aria-hidden="true" />
                          <div className="planner-slot-text">
                            <strong>{item.title}</strong>
                            <div className="planner-slot-tags">
                              <span>أولوية {priorityText(item.priority)}</span>
                              <span>{item.duration} د{item.durationEstimated ? ' (تقديرية)' : ''}</span>
                              {item.due === plan.date && <span>آخر أجل اليوم</span>}
                              {item.overdue && <span>آخر أجلها فات</span>}
                            </div>
                          </div>
                        </div>
                        <div className="planner-slot-controls">
                          <label className="planner-time-field">
                            <span>البداية</span>
                            <input
                              type="time"
                              step="300"
                              value={item.start}
                              aria-label={`توقيت بداية ${item.title}`}
                              onChange={(event) => setEntryStart(index, event.target.value)}
                            />
                          </label>
                          <span className="planner-slot-end">{end ? `لـ ${end}` : '—'}</span>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`طلّع ${item.title}`}
                            disabled={index === 0}
                            onClick={() => moveEntry(index, -1)}
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`نزّل ${item.title}`}
                            disabled={index === draft.length - 1}
                            onClick={() => moveEntry(index, 1)}
                          >
                            ▼
                          </button>
                          <button
                            type="button"
                            className="icon-btn is-danger"
                            aria-label={`حيّد ${item.title} من البرنامج`}
                            onClick={() => removeEntry(index)}
                          >
                            <Icon name="trash" size={16} />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ol>
              )}

              {checking && <p className="planner-hint">جاري التحقّق من التعارضات…</p>}

              {!checking && rejects.length > 0 && (
                <div className="planner-conflicts" role="alert">
                  {rejects.map((item, index) => (
                    <p key={`${item.code}-${index}`}>⚠️ {item.message}</p>
                  ))}
                </div>
              )}

              <div className="planner-apply-row">
                <button type="button" className="btn btn-primary" disabled={!canApply} onClick={openApplyConfirm}>
                  <Icon name="check" size={16} />
                  طبّق البرنامج في الأجندة
                </button>
                <span className="planner-hint">
                  {draft.length === 0
                    ? 'ما فماش حصص باش تتسجّل.'
                    : rejects.length > 0
                      ? 'صلّح التعارضات قبل التطبيق.'
                      : 'باش يتبع خطوة تأكيد قبل ما نكتبو في الأجندة.'}
                </span>
              </div>
            </section>

            <div className="planner-side">
              <section className="card planner-panel">
                <h2 className="card-title">المواعيد المثبتة اليوم</h2>
                {(plan.calendarEvents || []).length === 0 ? (
                  <p className="planner-empty">ما فماش مواعيد مثبتة اليوم في الأجندة.</p>
                ) : (
                  <ul className="planner-list">
                    {plan.calendarEvents.map((event) => (
                      <li key={event.id || `${event.title}-${event.start}`}>
                        <span className="planner-chip">{minutesToTime(event.start)}–{minutesToTime(event.end)}</span>
                        <span>{event.title}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {(plan.scheduledExisting || []).length > 0 && (
                <section className="card planner-panel">
                  <h2 className="card-title">حصص البرنامج المسجّلة</h2>
                  <ul className="planner-list">
                    {plan.scheduledExisting.map((entry) => (
                      <li key={entry.id || `${entry.title}-${entry.start}`}>
                        <span className="planner-chip">{minutesToTime(entry.start)}–{minutesToTime(entry.end)}</span>
                        <span>{entry.title}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(plan.staleEntries || []).length > 0 && (
                <section className="card planner-panel">
                  <h2 className="card-title">حصص قديمة ما ولّاتش صالحة</h2>
                  <ul className="planner-list">
                    {plan.staleEntries.map((entry) => (
                      <li key={entry.id || `${entry.title}-${entry.start}`}>
                        <span className="planner-chip">{minutesToTime(entry.start)}–{minutesToTime(entry.end)}</span>
                        <span>{entry.title}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="planner-hint">استعمل «إعادة الجدولة» باش تشوف التغييرات و تأكّدها.</p>
                </section>
              )}

              {(plan.overdue || []).length > 0 && (
                <section className="card planner-panel">
                  <h2 className="card-title">مهام متأخرة</h2>
                  <ul className="planner-list">
                    {plan.overdue.map((task) => (
                      <li key={task.id || task.taskId}>
                        <span className="planner-chip is-danger">{task.due || 'بلا تاريخ'}</span>
                        <span>{task.title || task.taskTitle}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {((plan.unscheduled || []).length > 0 || removed.length > 0) && (
                <section className="card planner-panel">
                  <h2 className="card-title">مهام غير مجدولة اليوم</h2>
                  <ul className="planner-list">
                    {(plan.unscheduled || []).map((item) => (
                      <li key={item.taskId || item.id}>
                        <span className="planner-chip is-warning">
                          {UNSCHEDULED_REASONS[item.reason] || 'بلا وقت'}
                        </span>
                        <span>{item.title}</span>
                      </li>
                    ))}
                    {removed.map((item, index) => (
                      <li key={`removed-${item.taskId}`}>
                        <span className="planner-chip">حيّدتها من البرنامج</span>
                        <span>{item.title}</span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => restoreRemoved(index)}>
                          رجّعها
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(plan.breaks || []).length > 0 && (
                <section className="card planner-panel">
                  <h2 className="card-title">الراحات المقترحة</h2>
                  <ul className="planner-list">
                    {plan.breaks.map((item, index) => (
                      <li key={`break-${index}`}>
                        <span className="planner-chip is-success">
                          {minutesToTime(item.start ?? item.time)}–{minutesToTime(item.end ?? item.endTime)}
                        </span>
                        <span>راحة</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>
        </>
      )}

      {confirming && (
        <Modal
          title={confirming.mode === 'reschedule' ? 'تأكيد إعادة الجدولة' : 'تأكيد تطبيق البرنامج'}
          subtitle="باش نكتبو الحصص في الأجندة كمواعيد برنامج — المواعيد العادية ما نمسّوهاش."
          onClose={() => (busy ? null : setConfirming(null))}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)} disabled={busy}>
                رجّع
              </button>
              <button type="button" className="btn btn-primary" onClick={confirmAndApply} disabled={busy}>
                {busy ? 'جاري التطبيق…' : 'أكّد و طبّق'}
              </button>
            </>
          }
        >
          {confirming.entries.length === 0 ? (
            <p className="planner-empty">ما فماش حصص باش تتسجّل.</p>
          ) : (
            <ul className="planner-confirm-list">
              {confirming.entries.map((item, index) => (
                <li key={`${item.taskId}-${index}`}>
                  <span className="planner-chip">
                    {item.start}–{endTimeOf(item) || item.start}
                  </span>
                  <span>{item.title}</span>
                </li>
              ))}
            </ul>
          )}
          {confirming.removeEventIds.length > 0 && (
            <p className="planner-hint">و باش تتحيّد {confirming.removeEventIds.length} حصة قديمة من البرنامج المسجّل.</p>
          )}
        </Modal>
      )}
    </div>
  )
}
