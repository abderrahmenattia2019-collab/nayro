# NAYRO — نايرو

**Think Less. Organize More.** — مساعدك الشخصي الذكي: المهام، المواعيد و الملفات في بلاصة واحدة.

النسخة الأولى: واجهة ويب (responsive) بالعربي التونسي، بمعطيات تجريبية، بلا حساب، بلا قاعدة بيانات و بلا أي مفتاح API.
الموقع **ما زالش منشور** (ما تمّش أي deploy).

## التشغيل

```bash
npm install
npm run dev      # http://localhost:5173
```

بناء نسخة الإنتاج و تشغيلها:

```bash
npm run build
npm start        # سيرفر static على PORT (افتراضي 3000) يخدم مجلد dist
```

`npm run preview` موجود زادة لمعاينة البناء.

## الصفحات

| الصفحة | الملف | شنوة فيها |
| --- | --- | --- |
| الرئيسية | `src/pages/Dashboard.jsx` | تحية، تاريخ اليوم، ملخص المهام، مواعيد اليوم، تقدّم |
| المهام | `src/pages/Tasks.jsx` | زيد / عدّل / كمّل / حيّد + فلترة و لوّج |
| التقويم | `src/pages/Calendar.jsx` | تقويم شهري، أحداث تجريبية، تفاصيل النهار |
| الملفات | `src/pages/Files.jsx` | مجلدات، فلترة حسب النوع، لوّج على ملف |
| المساعد الذكي | `src/pages/Assistant.jsx` | شات مع تاريخ المحادثة و اقتراحات جاهزة |

## بنية الكود

```
src/
├── App.jsx                 # الهيكل + التصفح بين الصفحات
├── components/             # Sidebar, MobileTopbar, Modal, TaskForm, Toast, Icon
├── pages/                  # كل صفحة + ملف CSS متاعها
├── state/AppDataContext.jsx# المهام (CRUD + localStorage)، الأحداث، الملفات، toasts
├── data/                   # sampleData.js (المعطيات التجريبية)، nav.js
├── utils/                  # date.js، format.js، assistant.js
└── styles/global.css       # design tokens، الثيم الداكن، RTL
```

### وين نزيد حاجة جديدة

- **صفحة جديدة:** زيد عنصر في `src/data/nav.js`، اعمل ملف في `src/pages/`، و سجّلو في `PAGES` داخل `src/App.jsx`.
- **معطيات حقيقية:** بدّل `src/data/sampleData.js` بنداءات API — نفس شكل الكائنات اللي تستهلكها الواجهة.
- **مساعد ذكي حقيقي:** `src/utils/assistant.js` فيه `generateReply(input, context)`. بدّلو بنداء لمزوّد (مع مفتاح في متغير بيئة على السيرفر فقط) وقت ما تقرّر.
- **حفظ المهام:** `AppDataContext` يسجّل في `localStorage` تحت `nayro:tasks:v1`؛ «رجّع التجريبي» يرجع المعطيات الأصلية.

## ملاحظات

- التصميم داكن، RTL، و responsive: sidebar ثابتة على الديسكتوب و drawer على الموبايل.
- المساعد الحالي محلي 100%: يجاوب من المهام/المواعيد/الملفات الموجودة في التطبيق — بلا شبكة، بلا مفاتيح، بلا خدمات مدفوعة.
- لا يوجد authentication و لا database في هذي النسخة.
