import Icon from './Icon.jsx'
import { CURRENT_USER } from '../data/sampleData.js'
import { initials } from '../utils/format.js'

export default function MobileTopbar({ title, onMenu }) {
  return (
    <header className="mobile-topbar">
      <button type="button" className="icon-btn" onClick={onMenu} aria-label="افتح القائمة">
        <Icon name="menu" />
      </button>
      <div className="mobile-brand">
        <span className="brand-mark brand-mark-sm" aria-hidden="true">
          N
        </span>
        <span className="mobile-brand-text">
          <strong>نايرو</strong>
          <small>{title}</small>
        </span>
      </div>
      <div className="avatar avatar-sm" aria-label={CURRENT_USER.name}>
        {initials(CURRENT_USER.name)}
      </div>
    </header>
  )
}
