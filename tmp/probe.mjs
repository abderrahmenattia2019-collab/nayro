import { answerQuestion } from '/workspace/nayro/server/ruleAssistant.js'

const data = {
  today: '2026-03-04',
  timezoneOffsetMinutes: 0,
  tasks: [
    { id: 't1', title: 'تقرير المشروع', due: '2026-03-04', priority: 'high', time: '09:00', done: false },
    { id: 't2', title: 'تصاور العرس', due: '2026-03-05', priority: 'medium', done: false },
    { id: 't3', title: 'خلاص الفاتورة', due: '2026-03-01', priority: 'high', done: false },
    { id: 't4', title: 'شرب الدوا', due: '2026-03-04', priority: 'low', done: true },
    { id: 't5', title: 'مكالمة الكليان', due: '2026-03-06', priority: 'high', done: false },
  ],
  events: [
    { id: 'e1', title: 'اجتماع الفريق', date: '2026-03-04', time: '09:00' },
    { id: 'e2', title: 'موعد الطبيب', date: '2026-03-05', time: '14:00' },
    { id: 'e3', title: 'ورشة التصميم', date: '2026-03-07', time: '10:00' },
    { id: 'e4', title: 'قهوة مع صاحبي', date: '2026-03-02', time: '11:00' },
  ],
  files: [
    { id: 'f1', name: 'تقرير_المشروع_2024.pdf', updated: '2026-03-03' },
    { id: 'f2', name: 'عرض_الكليان.pptx', updated: '2026-02-20' },
  ],
}

const corpus = [
  'شنوة عندي اليوم؟',
  'اعطيني résumé متاع نهاري',
  'قداش عندي مهمة ما كملتش؟',
  'شوفلي مهمة التقرير',
  'هل المهمة متاع التقرير كملت؟',
  'المهام العالية الأولوية',
  'شنوة المهام اللي فاتت آجالها؟',
  'وقتاش آخر أجل متاع التقرير؟',
  'شنوة عندي غدوة؟',
  'المهام متاع هذا الأسبوع',
  'شنوة عندي في التقويم اليوم؟',
  'الأحداث متاع غدوة',
  'الأحداث متاع هذا الأسبوع',
  'شنوة أقرب حدث؟',
  'عندي حدث في 2026-03-05؟',
  'وقتاش عندي وقت فارغ اليوم؟',
  'قداش عندي ملف؟',
  'أحدث الملفات',
  'شوفلي ملف فيه عرض',
  'نظملي نهاري',
  'زيد مهمة نتصور في الدار غدوة',
  'كمّل مهمة التقرير',
  'حيّد مهمة التقرير',
  'بدّل آخر أجل متاع التقرير لـ 2026-03-10',
  'شنوة الطقس اليوم؟',
  'مرحبا',
]

for (const message of corpus) {
  const out = answerQuestion({ message, data, dataPresent: true })
  console.log('─'.repeat(70))
  console.log('Q:', message)
  console.log('intent:', out.intent, '| handled:', out.handled, '| clarification:', out.clarification)
  console.log('action:', JSON.stringify(out.action))
  console.log('reply:', out.reply)
}
