import Icon from './Icon.jsx'
import { NAV_ITEMS } from '../data/nav.js'
import { CURRENT_USER } from '../data/sampleData.js'
import { useAppData } from '../state/AppDataContext.jsx'
import { initials } from '../utils/format.js'

export default function Sidebar({ current, onNavigate, open, onClose }) {
  const { stats } = useAppData()

  return (
    <>
      <div
        className={`sidebar-scrim ${open ? 'is-visible' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className={`sidebar ${open ? 'is-open' : ''}`} aria-label="التنقل الرئيسي">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            N
          </div>
          <div className="brand-text">
            <span className="brand-name">نايرو</span>
            <span className="brand-tag">Think Less. Organize More.</span>
          </div>
          <button className="icon-btn sidebar-close" type="button" onClick={onClose} aria-label="سدّ القائمة">
            <Icon name="close" size={18} />
          </button>
        </div>

        <nav className="nav">
          <p className="nav-label">القائمة</p>
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${current === item.id ? 'is-active' : ''}`}
              onClick={() => onNavigate(item.id)}
              aria-current={current === item.id ? 'page' : undefined}
            >
              <span className="nav-icon">
                <Icon name={item.icon} size={19} />
              </span>
              <span className="nav-text">{item.label}</span>
              {item.id === 'tasks' && stats.pending > 0 && (
                <span className="nav-badge">{stats.pending}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="promo-card">
            <span className="promo-emoji" aria-hidden="true">
              ✨
            </span>
            <p className="promo-title">النسخة الأولى</p>
            <p className="promo-text">كل شي يخدم بمعطيات تجريبية، بلا حساب و بلا سيرفر.</p>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => onNavigate('assistant')}>
              جرّب المساعد
            </button>
          </div>

          <div className="profile">
            <div className="avatar">{initials(CURRENT_USER.name)}</div>
            <div className="profile-text">
              <span>{CURRENT_USER.name}</span>
              <small>{CURRENT_USER.role}</small>
            </div>
            <span className="status-dot" title="متصل" aria-label="متصل" />
          </div>
        </div>
      </aside>
    </>
  )
}
