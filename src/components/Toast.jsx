import { useAppData } from '../state/AppDataContext.jsx'

export default function Toast() {
  const { toast } = useAppData()
  if (!toast) return null
  return (
    <div className={`toast toast-${toast.tone || 'default'}`} role="status" aria-live="polite" key={toast.id}>
      {toast.message}
    </div>
  )
}
