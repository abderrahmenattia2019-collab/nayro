/** Tiny inline icon set (stroke based) so the app has no icon dependency. */
const PATHS = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </>
  ),
  tasks: (
    <>
      <path d="M9.5 11.5l2.5 2.5 4.5-5" />
      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="17" rx="3" />
      <path d="M8 3v4M16 3v4M3 11h18" />
    </>
  ),
  folder: <path d="M3 7.5A2 2 0 0 1 5 5.5h3.6l1.9 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  sparkles: (
    <>
      <path d="M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
      <path d="M18 15l.9 2.3 2.3.9-2.3.9L18 21.4l-.9-2.3-2.3-.9 2.3-.9z" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M20 6.5L9.2 17.3 4 12.1" />,
  trash: (
    <>
      <path d="M3.5 6.5h17" />
      <path d="M9 6.5V4.8A1.8 1.8 0 0 1 10.8 3h2.4A1.8 1.8 0 0 1 15 4.8v1.7" />
      <path d="M6.5 6.5l.9 12.2A2 2 0 0 0 9.4 20.6h5.2a2 2 0 0 0 2-1.9l.9-12.2" />
      <path d="M10.5 10.5v6M13.5 10.5v6" />
    </>
  ),
  edit: (
    <>
      <path d="M12.5 20.5H21" />
      <path d="M16.6 3.9a2.2 2.2 0 0 1 3.1 3.1L7.4 19.3l-4.1 1 1-4.1z" />
    </>
  ),
  close: <path d="M18 6L6 18M6 6l12 12" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20.5 20.5l-4-4" />
    </>
  ),
  chevronRight: <path d="M9.5 18l6-6-6-6" />,
  chevronLeft: <path d="M14.5 18l-6-6 6-6" />,
  chevronDown: <path d="M6 9.5l6 6 6-6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.2v5.1l3.2 2" />
    </>
  ),
  bell: (
    <>
      <path d="M18 8.8a6 6 0 1 0-12 0c0 6.4-2.6 8.2-2.6 8.2h17.2S18 15.2 18 8.8" />
      <path d="M13.7 20.8a2 2 0 0 1-3.4 0" />
    </>
  ),
  send: (
    <>
      <path d="M21 3L10.5 13.5" />
      <path d="M21 3l-6.6 18-3.9-8.1L2.4 9z" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.5v11" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4.5 20.5h15" />
    </>
  ),
  share: (
    <>
      <circle cx="18" cy="5.5" r="2.6" />
      <circle cx="6" cy="12" r="2.6" />
      <circle cx="18" cy="18.5" r="2.6" />
      <path d="M8.4 10.8l7.2-4M8.4 13.2l7.2 4" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z" />
      <path d="M14 3v5h5" />
    </>
  ),
  sheet: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
      <path d="M3.5 9.5h17M3.5 15h17M9.5 3.5v17M15 3.5v17" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="3" />
      <circle cx="8.8" cy="10" r="1.6" />
      <path d="M4 17.5l4.8-4.6 3.8 3.7 2.9-2.7 4.5 4.3" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4.5" rx="1.5" />
      <path d="M4.5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8.5" />
      <path d="M10 12h4" />
    </>
  ),
  briefcase: (
    <>
      <rect x="3" y="7.5" width="18" height="12.5" rx="2.5" />
      <path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3 13h18" />
    </>
  ),
  book: (
    <>
      <path d="M4 4.5A2 2 0 0 1 6 2.5h13v17.5H6a2 2 0 0 0-2 2z" />
      <path d="M8 7.5h7M8 11.5h7" />
    </>
  ),
  shield: <path d="M12 3l8 3v6c0 5-3.4 8.2-8 9-4.6-.8-8-4-8-9V6z" />,
  receipt: (
    <>
      <path d="M6 2.5h12v19l-3-2-3 2-3-2-3 2z" />
      <path d="M9.5 7.5h5M9.5 11.5h5" />
    </>
  ),
  circleCheck: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.4 12.4l2.6 2.5 4.6-5" />
    </>
  ),
  star: <path d="M12 3.5l2.7 5.5 6 .9-4.4 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6L3.3 9.9l6-.9z" />,
  filter: <path d="M3.5 5.5h17l-6.6 7.7v5.6l-3.8 2v-7.6z" />,
  message: <path d="M21 11.6a8.1 8.1 0 0 1-8.1 8.1H8.3L3 22.5l1.5-4.9A8.1 8.1 0 0 1 12.9 3.5h.2A8 8 0 0 1 21 11.6z" />,
  refresh: (
    <>
      <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
      <path d="M20.8 4.2v5.2h-5.2" />
    </>
  ),
  arrowLeft: (
    <>
      <path d="M19.5 12h-15" />
      <path d="M11 5.5L4.5 12 11 18.5" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3l8.5 4.6L12 12.2 3.5 7.6z" />
      <path d="M3.5 12.4L12 17l8.5-4.6M3.5 16.9L12 21.5l8.5-4.6" />
    </>
  ),
}

export default function Icon({ name, size = 20, className = '', filled = false }) {
  const content = PATHS[name]
  if (!content) return null
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {content}
    </svg>
  )
}
