import { useCallback, useState } from 'react'
import Sidebar from './components/Sidebar.jsx'
import MobileTopbar from './components/MobileTopbar.jsx'
import Toast from './components/Toast.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Tasks from './pages/Tasks.jsx'
import CalendarPage from './pages/Calendar.jsx'
import Files from './pages/Files.jsx'
import Assistant from './pages/Assistant.jsx'
import { NAV_ITEMS } from './data/nav.js'
import { AppDataProvider } from './state/AppDataContext.jsx'

const PAGES = {
  dashboard: Dashboard,
  tasks: Tasks,
  calendar: CalendarPage,
  files: Files,
  assistant: Assistant,
}

export default function App() {
  const [view, setView] = useState('dashboard')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const navigate = useCallback((id) => {
    setView(PAGES[id] ? id : 'dashboard')
    setDrawerOpen(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const Page = PAGES[view] || Dashboard
  const currentLabel = NAV_ITEMS.find((item) => item.id === view)?.label || 'الرئيسية'

  return (
    <AppDataProvider>
      <div className="app-shell">
        <Sidebar current={view} onNavigate={navigate} open={drawerOpen} onClose={closeDrawer} />
        <main className="main">
          <MobileTopbar title={currentLabel} onMenu={() => setDrawerOpen(true)} />
          <div className="page" key={view}>
            <Page onNavigate={navigate} />
          </div>
        </main>
        <Toast />
      </div>
    </AppDataProvider>
  )
}
