# العضوية والصلاحيات (Cloud Functions — codebase `members`)

المرحلة 1 من خطة أمن منصتي. كل ما يحدد "من يستطيع ماذا" يكتبه الخادم، والقواعد تقرؤه مباشرة.

| الدالة | النوع | ما تفعله |
|---|---|---|
| `membersCreate` | callable (المالك) | ينشئ حساب الدخول، `memberships/{uid}`، مرآة الهاتف `employeeOwnerMap` وسجل `sales/{owner}/employees` لأدوار نقطة البيع، Custom Claims `{o, r}`، وقيداً في السجل |
| `membersUpdate` | callable (المالك) | الدور والصلاحيات والفرع والصندوق والإيقاف. الإيقاف يلغي الجلسات ويعطّل الدخول |
| `membersRemove` | callable (المالك) | العضوية غير نشطة، حذف الربط والسجل، إلغاء الجلسات، تعطيل الدخول. يعمل أيضاً على كاشير قديم أنشأه الهاتف |
| `billingMobile`, `billingWeb` | مشغّل | عند أي تغيير في `subscription` أو `webSubscription` يحدّث `billing/{uid}.paidUntil` الذي تقرؤه القواعد |
| `usageAccounts`, `usageOperations` | مشغّل | عدادات `usage/{uid}` لحدود الخطة المجانية |
| `auditUsers`, `auditErp`, `auditSales` | مشغّل | سجل التعديلات `audit/{owner}`: المنفّذ من رمز الدخول الذي حمله الطلب (`context.auth`)، لا من بيانات المتصفح |

| `posQueueSale` | مشغّل | المرحلة 2: طلب بيع من الصندوق ← فاتورة بأسعار القاعدة، رقم تسلسلي، مخزون، تكلفة، مجاميع الجلسة |
| `posQueuePendingCount`, `posSessionOpened` | مشغّل | عدّاد الطلبات المعلّقة لكل جلسة، والجلسة المفتوحة لكل صندوق |
| `posClose` | callable | إغلاق الجلسة: المتوقع والعجز من الخادم، ثم ترحيل القيد تلقائياً (مع تكلفة البضاعة وفروقات الصندوق) |
| `posPost` | callable | ترحيل يدوي إن تعذّر التلقائي |
| `posReturn` | callable | مرتجع من فاتورة (الكاشير بموافقة مدير) |
| `posDecide` | callable | المالك أو مدير الفرع يوافق أو يرفض طلب خصم أو مرتجع |

مشغّلات قاعدة البيانات من الجيل الأول لأنها وحدها تحمل هوية الكاتب.

`src/shared/team.ts` و`src/shared/pos.ts` نسختان حرفيتان من `web_sales/web/src/lib/` (الأدوار والأقسام، وحساب السلة ورقم الفاتورة). بعد تعديل نسخة الويب: `npm run sync`. اختبار يتأكد أن النسخ متطابقة. تفاصيل المرحلة 2: `firebase/SECURITY-PHASE2.md`.

## الاختبارات

```bash
npm install
npm test                 # منطق العضوية والاشتراك والعدادات والسجل (قاعدة في الذاكرة)
npm run test:emulator    # المسار الكامل: Auth + Database + Functions على المحاكي
```

خلف بروكسي HTTP قد يلزم إلغاء `HTTPS_PROXY` لتشغيل المحاكي. آخر نتيجة: `test-emulator/results.txt`.

## الترحيل وفحص الاستغلال (يدوياً من جهاز المالك)

يحتاجان مفتاح حساب خدمة لمشروع alaraby-4ccdd:

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/path/service-account.json
npm run scan > scan.json          # قراءة فقط: آثار استغلال S1–S4 في البيانات
npm run migrate                   # تجربة: يطبع ما سيكتبه دون كتابة
npm run migrate -- --apply        # إضافي فقط: memberships من موظفي نقطة البيع، billing، usage، نسخ التكلفة إلى itemCosts
```

## النشر

راجع `firebase/SECURITY-PHASE1.md` للترتيب الكامل. الدوال تحتاج خطة Blaze:

```bash
firebase deploy --only functions:members --project alaraby-4ccdd
```
