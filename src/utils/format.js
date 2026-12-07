/** Small formatting helpers shared by several pages. */

export function formatFileSize(bytes) {
  if (!bytes) return '0 كع'
  const units = ['بايت', 'كع', 'مغ', 'غع']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** index
  return `${value.toFixed(index === 0 ? 0 : 1).replace('.', ',')} ${units[index]}`
}

export function fileTypeLabel(type) {
  const map = {
    pdf: 'PDF',
    doc: 'Word',
    sheet: 'Excel',
    image: 'صورة',
    archive: 'ZIP',
    slides: 'PowerPoint',
  }
  return map[type] || 'ملف'
}

export function fileTypeIcon(type) {
  const map = {
    pdf: 'file',
    doc: 'file',
    sheet: 'sheet',
    image: 'image',
    archive: 'archive',
    slides: 'file',
  }
  return map[type] || 'file'
}

export function initials(name = '') {
  return name.trim().slice(0, 1) || 'ن'
}

export function pluralTasks(count) {
  if (count === 0) return 'ما فماش مهام'
  if (count === 1) return 'مهمة واحدة'
  if (count === 2) return 'زوز مهام'
  if (count <= 10) return `${count} مهام`
  return `${count} مهمة`
}
