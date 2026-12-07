/**
 * Sample data for the first version of NAYRO.
 * Dates are generated relative to today so the demo always looks alive.
 * Replace these exports with API calls later — the shape is what the UI expects.
 */
import { addDays, toISODate } from '../utils/date.js'

const day = (offset) => toISODate(addDays(new Date(), offset))

export const CURRENT_USER = {
  name: 'أمين',
  role: 'حساب تجريبي',
}

export const PRIORITIES = {
  high: { id: 'high', label: 'عالية', tone: 'danger' },
  medium: { id: 'medium', label: 'متوسطة', tone: 'warning' },
  low: { id: 'low', label: 'ضعيفة', tone: 'info' },
}

export const TASK_CATEGORIES = ['العمل', 'الدار', 'الدراسة', 'شخصي', 'الصحة']

export const sampleTasks = [
  {
    id: 't-1',
    title: 'خلّص تقرير المشروع الشهري',
    notes: 'لازم يتبعث قبل الخمسة تع الليل.',
    priority: 'high',
    due: day(0),
    time: '17:00',
    category: 'العمل',
    done: false,
  },
  {
    id: 't-2',
    title: 'اتصل بالبنك على موضوع القرض',
    notes: 'نسأل على الوثائق اللي لازمين.',
    priority: 'high',
    due: day(0),
    time: '11:30',
    category: 'شخصي',
    done: false,
  },
  {
    id: 't-3',
    title: 'شري لوازم الدار',
    notes: 'خبز، حليب، قهوة، فاكية.',
    priority: 'low',
    due: day(0),
    time: '19:00',
    category: 'الدار',
    done: true,
  },
  {
    id: 't-4',
    title: 'راجع دروس الأونلاين',
    notes: 'الشابيتر 3 و 4.',
    priority: 'medium',
    due: day(1),
    time: '20:00',
    category: 'الدراسة',
    done: false,
  },
  {
    id: 't-5',
    title: 'حجز موعد عند الطبيب',
    notes: '',
    priority: 'medium',
    due: day(2),
    time: '09:00',
    category: 'الصحة',
    done: false,
  },
  {
    id: 't-6',
    title: 'أرسل الفاتورة للكليان',
    notes: 'الفاتورة تع الشهر الفايت.',
    priority: 'high',
    due: day(-1),
    time: '10:00',
    category: 'العمل',
    done: true,
  },
  {
    id: 't-7',
    title: 'رتّب المكتب',
    notes: '',
    priority: 'low',
    due: day(3),
    time: '',
    category: 'الدار',
    done: false,
  },
]

export const EVENT_TYPES = {
  work: { label: 'عمل', tone: 'accent' },
  personal: { label: 'شخصي', tone: 'pink' },
  study: { label: 'دراسة', tone: 'info' },
  health: { label: 'صحة', tone: 'success' },
}

export const sampleEvents = [
  {
    id: 'e-1',
    title: 'اجتماع الفريق الأسبوعي',
    date: day(0),
    time: '09:30',
    place: 'ميتينغ أونلاين',
    type: 'work',
  },
  { id: 'e-2', title: 'غدا مع سامي', date: day(0), time: '13:00', place: 'مطعم البحيرة', type: 'personal' },
  { id: 'e-3', title: 'حصة رياضة', date: day(0), time: '18:30', place: 'الجيم', type: 'health' },
  { id: 'e-4', title: 'مراجعة المشروع مع المدير', date: day(1), time: '10:00', place: 'المكتب', type: 'work' },
  { id: 'e-5', title: 'درس أونلاين', date: day(2), time: '18:00', place: 'زووم', type: 'study' },
  { id: 'e-6', title: 'عيد ميلاد مريم', date: day(4), time: '20:00', place: 'الدار', type: 'personal' },
  { id: 'e-7', title: 'موعد الطبيب', date: day(6), time: '09:00', place: 'عيادة الحبيب', type: 'health' },
  { id: 'e-8', title: 'عرض تقديمي للكليان', date: day(8), time: '15:00', place: 'مقر الشركة', type: 'work' },
  { id: 'e-9', title: 'خرجة مع العايلة', date: day(11), time: '11:00', place: 'سيدي بوسعيد', type: 'personal' },
]

export const sampleFolders = [
  { id: 'f-work', name: 'العمل', color: '#8b5cf6', icon: 'briefcase' },
  { id: 'f-study', name: 'الدراسة', color: '#38bdf8', icon: 'book' },
  { id: 'f-photos', name: 'الصور', color: '#f472b6', icon: 'image' },
  { id: 'f-personal', name: 'وثائق شخصية', color: '#34d399', icon: 'shield' },
  { id: 'f-invoices', name: 'الفواتير', color: '#fbbf24', icon: 'receipt' },
]

export const sampleFiles = [
  {
    id: 'file-1',
    name: 'تقرير_المشروع_2024.pdf',
    folderId: 'f-work',
    type: 'pdf',
    size: 2400000,
    updated: day(0),
  },
  {
    id: 'file-2',
    name: 'عرض_الكليان.pptx',
    folderId: 'f-work',
    type: 'slides',
    size: 8400000,
    updated: day(-1),
  },
  {
    id: 'file-3',
    name: 'ميزانية_الثالثي.xlsx',
    folderId: 'f-work',
    type: 'sheet',
    size: 320000,
    updated: day(-3),
  },
  {
    id: 'file-4',
    name: 'ملخص_الدروس.docx',
    folderId: 'f-study',
    type: 'doc',
    size: 180000,
    updated: day(-2),
  },
  {
    id: 'file-5',
    name: 'بحوث_الويب.pdf',
    folderId: 'f-study',
    type: 'pdf',
    size: 4600000,
    updated: day(-6),
  },
  {
    id: 'file-6',
    name: 'خرجة_سيدي_بوسعيد.jpg',
    folderId: 'f-photos',
    type: 'image',
    size: 3100000,
    updated: day(-4),
  },
  {
    id: 'file-7',
    name: 'صورة_البطاقة.jpg',
    folderId: 'f-personal',
    type: 'image',
    size: 720000,
    updated: day(-9),
  },
  {
    id: 'file-8',
    name: 'عقد_الكراء.pdf',
    folderId: 'f-personal',
    type: 'pdf',
    size: 1250000,
    updated: day(-15),
  },
  {
    id: 'file-9',
    name: 'فاتورة_الضو.docx',
    folderId: 'f-invoices',
    type: 'doc',
    size: 96000,
    updated: day(-5),
  },
  {
    id: 'file-10',
    name: 'فاتورة_الأنترنت.pdf',
    folderId: 'f-invoices',
    type: 'pdf',
    size: 210000,
    updated: day(-7),
  },
  {
    id: 'file-11',
    name: 'أرشيف_2023.zip',
    folderId: 'f-work',
    type: 'archive',
    size: 15600000,
    updated: day(-20),
  },
  {
    id: 'file-12',
    name: 'جدول_التدريبات.xlsx',
    folderId: 'f-study',
    type: 'sheet',
    size: 145000,
    updated: day(-11),
  },
]
