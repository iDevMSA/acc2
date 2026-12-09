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

مشغّلات قاعدة البيانات من الجيل الأول لأنها وحدها تحمل هوية الكاتب.

`src/shared/team.ts` نسخة حرفية من `web_sales/web/src/lib/team.ts` (الأدوار والأقسام). بعد تعديل نسخة الويب: `npm run sync`. اختبار يتأكد أن النسختين متطابقتان.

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
npm run migrate -- --apply        # إضافي فقط: memberships من موظفي نقطة البيع، billing، usage
```

## النشر

راجع `firebase/SECURITY-PHASE1.md` للترتيب الكامل. الدوال تحتاج خطة Blaze:

```bash
firebase deploy --only functions:members --project alaraby-4ccdd
```
