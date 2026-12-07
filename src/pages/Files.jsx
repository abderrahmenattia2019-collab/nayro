import { useMemo, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { useAppData } from '../state/AppDataContext.jsx'
import { relativeDay } from '../utils/date.js'
import { fileTypeIcon, fileTypeLabel, formatFileSize } from '../utils/format.js'
import './Files.css'

const TYPE_FILTERS = [
  { id: 'all', label: 'الكل' },
  { id: 'pdf', label: 'PDF' },
  { id: 'doc', label: 'Word' },
  { id: 'sheet', label: 'Excel' },
  { id: 'image', label: 'صور' },
  { id: 'archive', label: 'ZIP' },
]

const STORAGE_LIMIT = 15 * 1024 * 1024 * 1024

export default function Files() {
  const { files, folders, notify } = useAppData()
  const [folderId, setFolderId] = useState('all')
  const [type, setType] = useState('all')
  const [query, setQuery] = useState('')

  const folderById = useMemo(
    () => Object.fromEntries(folders.map((folder) => [folder.id, folder])),
    [folders],
  )

  const totalSize = useMemo(() => files.reduce((sum, file) => sum + (file.size || 0), 0), [files])
  const usedPct = Math.min(100, Math.round((totalSize / STORAGE_LIMIT) * 100))

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    return files
      .filter((file) => folderId === 'all' || file.folderId === folderId)
      .filter((file) => type === 'all' || file.type === type)
      .filter((file) => !term || file.name.toLowerCase().includes(term))
      .sort((a, b) => (a.updated < b.updated ? 1 : -1))
  }, [files, folderId, type, query])

  const countIn = (id) => files.filter((file) => file.folderId === id).length

  return (
    <div className="files-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">
            <Icon name="folder" size={15} />
            {files.length} ملف في {folders.length} مجلد
          </p>
          <h1>الملفات</h1>
          <p className="subtitle">نظّم وثائقك، صورك و فواتيرك في مجلدات واضحة و لقى أي حاجة بسرعة.</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => notify('رفع الملفات باش يجي في التحديث الجاي 💡')}
          >
            <Icon name="plus" size={16} />
            مجلد جديد
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => notify('رفع الملفات باش يجي في التحديث الجاي 💡')}
          >
            <Icon name="download" size={16} />
            ارفع ملف
          </button>
        </div>
      </header>

      <section className="card storage-card">
        <div className="storage-head">
          <div>
            <p className="card-title">
              <Icon name="layers" size={17} />
              المساحة المستعملة
            </p>
            <p className="muted small">
              {formatFileSize(totalSize)} من {formatFileSize(STORAGE_LIMIT)} · {usedPct}%
            </p>
          </div>
          <span className="badge badge-success">نسخة تجريبية</span>
        </div>
        <div className="storage-bar" role="presentation">
          <span style={{ width: `${Math.max(usedPct, 2)}%` }} />
        </div>
      </section>

      <section className="folders-block" aria-label="المجلدات">
        <div className="block-head">
          <h2 className="block-title">المجلدات</h2>
          <span className="muted small">اضغط على مجلد باش تفلتر الملفات</span>
        </div>
        <div className="folder-grid">
          <button
            type="button"
            className={`folder-card ${folderId === 'all' ? 'is-active' : ''}`}
            onClick={() => setFolderId('all')}
            aria-pressed={folderId === 'all'}
          >
            <span className="folder-icon" style={{ '--folder-color': '#a78bfa' }}>
              <Icon name="grid" size={19} />
            </span>
            <span className="folder-body">
              <span className="folder-name">كل الملفات</span>
              <span className="folder-count">{files.length} ملف</span>
            </span>
          </button>

          {folders.map((folder) => (
            <button
              type="button"
              key={folder.id}
              className={`folder-card ${folderId === folder.id ? 'is-active' : ''}`}
              onClick={() => setFolderId(folder.id)}
              aria-pressed={folderId === folder.id}
            >
              <span className="folder-icon" style={{ '--folder-color': folder.color }}>
                <Icon name={folder.icon} size={19} />
              </span>
              <span className="folder-body">
                <span className="folder-name">{folder.name}</span>
                <span className="folder-count">{countIn(folder.id)} ملفات</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="card files-card">
        <div className="files-toolbar">
          <div className="files-toolbar-top">
            <h2 className="card-title">
              <Icon name="file" size={17} />
              {folderId === 'all' ? 'كل الملفات' : folderById[folderId]?.name || 'الملفات'}
            </h2>
            <div className="search">
              <Icon name="search" size={16} />
              <input
                type="search"
                placeholder="لوّج على ملف..."
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="لوّج على ملف"
              />
            </div>
          </div>
          <div className="filter-row">
            {TYPE_FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`chip ${type === item.id ? 'is-active' : ''}`}
                onClick={() => setType(item.id)}
                aria-pressed={type === item.id}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {visible.length ? (
          <ul className="file-list">
            {visible.map((file) => (
              <li key={file.id} className="file-row">
                <span className={`file-icon file-icon-${file.type}`}>
                  <Icon name={fileTypeIcon(file.type)} size={18} />
                </span>
                <div className="file-body">
                  <span className="file-name">{file.name}</span>
                  <span className="file-meta">
                    {folderById[file.folderId]?.name || 'بدون مجلد'} · {fileTypeLabel(file.type)} ·{' '}
                    {formatFileSize(file.size)}
                  </span>
                </div>
                <span className="file-updated">{relativeDay(file.updated)}</span>
                <div className="file-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => notify(`"${file.name}" باش يتحمّل في النسخة الجاية 📥`)}
                    aria-label={`حمّل ${file.name}`}
                  >
                    <Icon name="download" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => notify(`مشاركة "${file.name}" باش تجي في النسخة الجاية 🔗`)}
                    aria-label={`شارك ${file.name}`}
                  >
                    <Icon name="share" size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-state">
            <span className="empty-emoji">📂</span>
            <strong>ما فماش ملفات هنا</strong>
            <p>بدّل المجلد ولا نوع الملف، ولا لوّج باسم آخر.</p>
          </div>
        )}
      </section>
    </div>
  )
}
