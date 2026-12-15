import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  sampleEvents,
  sampleFiles,
  sampleFolders,
  sampleTasks,
} from '../data/sampleData.js'
import { sortByDateAndTime, todayISO } from '../utils/date.js'

const AppDataContext = createContext(null)
const TASKS_KEY = 'nayro:tasks:v1'
const EVENTS_KEY = 'nayro:events:v1'

function readTasks() {
  if (typeof window === 'undefined') return sampleTasks
  try {
    const raw = window.localStorage.getItem(TASKS_KEY)
    if (!raw) return sampleTasks
    const parsed = JSON.parse(raw)
    // An empty array is a real state (the user deleted every task) — only a
    // missing or unreadable store falls back to the sample tasks.
    return Array.isArray(parsed) ? parsed : sampleTasks
  } catch {
    return sampleTasks
  }
}

function persistTasks(tasks) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(TASKS_KEY, JSON.stringify(tasks))
  } catch {
    /* storage is optional — the app still works without it */
  }
}

function readEvents() {
  if (typeof window === 'undefined') return sampleEvents
  try {
    const raw = window.localStorage.getItem(EVENTS_KEY)
    if (!raw) return sampleEvents
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : sampleEvents
  } catch {
    return sampleEvents
  }
}

function persistEvents(events) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(EVENTS_KEY, JSON.stringify(events))
  } catch {
    /* storage is optional — the calendar still works without it */
  }
}

export function AppDataProvider({ children }) {
  const [tasks, setTasks] = useState(readTasks)
  const [events, setEvents] = useState(readEvents)
  const [files] = useState(sampleFiles)
  const [folders] = useState(sampleFolders)
  const [toast, setToast] = useState(null)
  const tasksRef = useRef(tasks)
  const eventsRef = useRef(events)
  const toastTimer = useRef(null)

  useEffect(() => {
    tasksRef.current = tasks
    persistTasks(tasks)
  }, [tasks])

  useEffect(() => {
    eventsRef.current = events
    persistEvents(events)
  }, [events])

  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const notify = useCallback((message, tone = 'default') => {
    clearTimeout(toastTimer.current)
    setToast({ id: Date.now(), message, tone })
    toastTimer.current = setTimeout(() => setToast(null), 2800)
  }, [])

  const addTask = useCallback(
    (payload) => {
      const task = {
        id: `t-${Date.now()}`,
        title: '',
        notes: '',
        priority: 'medium',
        due: todayISO(),
        time: '',
        category: 'العمل',
        done: false,
        ...payload,
      }
      setTasks((prev) => [task, ...prev])
      notify('تزادت المهمة الجديدة ✅', 'success')
      return task
    },
    [notify],
  )

  const updateTask = useCallback(
    (id, patch) => {
      setTasks((prev) => prev.map((task) => (task.id === id ? { ...task, ...patch } : task)))
      notify('تعدّلت المهمة ✏️')
    },
    [notify],
  )

  const toggleTask = useCallback(
    (id) => {
      const current = tasksRef.current.find((task) => task.id === id)
      setTasks((prev) => prev.map((task) => (task.id === id ? { ...task, done: !task.done } : task)))
      notify(current && !current.done ? 'برافو! المهمة تكمّلت 🎉' : 'رجّعناها للقائمة الباقية', 'success')
    },
    [notify],
  )

  const deleteTask = useCallback(
    (id) => {
      setTasks((prev) => prev.filter((task) => task.id !== id))
      notify('تحيّدت المهمة 🗑️', 'danger')
    },
    [notify],
  )

  /**
   * Live view of the committed store. The assistant verifies a write against
   * this before telling the user that it succeeded.
   */
  const getSnapshot = useCallback(
    () => ({ tasks: tasksRef.current, events: eventsRef.current }),
    [],
  )

  const addEvent = useCallback(
    (payload) => {
      const event = {
        id: `e-${Date.now()}`,
        title: '',
        date: todayISO(),
        time: '09:00',
        place: '',
        type: 'work',
        ...payload,
      }
      setEvents((prev) => [...prev, event].sort(sortByDateAndTime))
      notify('تزاد الموعد الجديد 📅', 'success')
      return event
    },
    [notify],
  )

  const updateEvent = useCallback(
    (id, patch) => {
      setEvents((prev) =>
        prev.map((event) => (event.id === id ? { ...event, ...patch } : event)).sort(sortByDateAndTime),
      )
      notify('تعدّل الموعد ✏️')
    },
    [notify],
  )

  const deleteEvent = useCallback(
    (id) => {
      setEvents((prev) => prev.filter((event) => event.id !== id))
      notify('تحيّد الموعد 🗑️', 'danger')
    },
    [notify],
  )

  /**
   * Persists an approved planner schedule into the calendar.
   *
   * Only events returned by the server-side validation (source:'planner')
   * are added, and only planner-owned ids are ever removed — a regular
   * calendar event can never be modified or deleted from here. Entries already
   * stored for the same task on the same date are replaced so re-applying a
   * plan never creates duplicates.
   */
  const applyPlannerSchedule = useCallback(
    ({ events: added = [], removeEventIds = [], date = '' } = {}) => {
      const removeIds = new Set(removeEventIds)
      const incoming = (Array.isArray(added) ? added : []).filter(
        (event) => event && event.id && event.source === 'planner' && event.taskId,
      )
      const incomingTaskIds = new Set(incoming.map((event) => event.taskId))
      const current = eventsRef.current

      const kept = current.filter((event) => {
        if (event.source !== 'planner') return true
        if (removeIds.has(event.id)) return false
        if (date && event.date === date && incomingTaskIds.has(event.taskId)) return false
        return true
      })
      const existingIds = new Set(kept.map((event) => event.id))
      const fresh = incoming.filter((event) => !existingIds.has(event.id))
      const next = [...kept, ...fresh].sort(sortByDateAndTime)

      eventsRef.current = next
      persistEvents(next)
      setEvents(next)
      if (fresh.length > 0 || kept.length !== current.length) {
        notify(`تسجّل البرنامج في الأجندة (${fresh.length} حصة) 📅`, 'success')
      }
      return { added: fresh, removed: current.length - kept.length }
    },
    [notify],
  )

  const resetSampleData = useCallback(() => {
    setTasks(sampleTasks)
    notify('رجّعنا المعطيات التجريبية 🔄')
  }, [notify])

  const stats = useMemo(() => {
    const today = todayISO()
    const todayTasks = tasks.filter((task) => task.due === today)
    const completed = tasks.filter((task) => task.done).length
    return {
      total: tasks.length,
      pending: tasks.length - completed,
      completed,
      todayTotal: todayTasks.length,
      todayDone: todayTasks.filter((task) => task.done).length,
      progress: tasks.length ? Math.round((completed / tasks.length) * 100) : 0,
    }
  }, [tasks])

  const todayEvents = useMemo(
    () => events.filter((event) => event.date === todayISO()).sort(sortByDateAndTime),
    [events],
  )

  const upcomingEvents = useMemo(
    () => events.filter((event) => event.date >= todayISO()).sort(sortByDateAndTime),
    [events],
  )

  const value = useMemo(
    () => ({
      tasks,
      events,
      files,
      folders,
      stats,
      todayEvents,
      upcomingEvents,
      toast,
      notify,
      addTask,
      updateTask,
      toggleTask,
      deleteTask,
      getSnapshot,
      addEvent,
      updateEvent,
      deleteEvent,
      applyPlannerSchedule,
      resetSampleData,
    }),
    [
      tasks,
      events,
      files,
      folders,
      stats,
      todayEvents,
      upcomingEvents,
      toast,
      notify,
      addTask,
      updateTask,
      toggleTask,
      deleteTask,
      getSnapshot,
      addEvent,
      updateEvent,
      deleteEvent,
      applyPlannerSchedule,
      resetSampleData,
    ],
  )

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>
}

export function useAppData() {
  const context = useContext(AppDataContext)
  if (!context) throw new Error('useAppData must be used inside <AppDataProvider>')
  return context
}
