// اختبارات أمان قواعد منصتي على محاكي Realtime Database:
//   npm install && npm test
// كل اختبار سلبي يرسل طلباً مباشراً بالـ SDK (بلا واجهة) ويجب أن يُرفض.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync, writeFileSync } from 'fs';
import { ref, get, set, update, remove, push, increment, query, orderByChild, equalTo } from 'firebase/database';

const ADMIN = 'yDNRRh5Ua5TcgPZMA8WJHhHbR3g1';
const env = await initializeTestEnvironment({
  projectId: 'demo-acc',
  database: { rules: readFileSync(process.env.RULES_FILE || new URL('../database.rules.json', import.meta.url), 'utf8'), host: '127.0.0.1', port: 9000 },
});

const seed = () => ({
  users: {
    O: { companyInfo: { name: 'هايبر' }, accounts: { a1: { name: 'صندوق' } }, operations: { op1: { amount: 10 } }, subscription: { plan: 'free', lifetimeGranted: false } },
    P: { companyInfo: { name: 'مدفوع' }, subscription: { plan: 'monthly', expiresAt: '2027-01-01T00:00:00.000', lifetimeGranted: false, kind: 'mobile' } },
    B: { companyInfo: { name: 'منشأة أخرى' }, accounts: { b1: { name: 'سري' } }, clientOps: { acc1: { o1: { amount: 5 } } } },
    VICTIM: { companyInfo: { name: 'ضحية' } },
  },
  clientAccountMap: { CLIENT: { ownerUid: 'B', accountId: 'acc1' } },
  employeeOwnerMap: { C1: 'O', C2: 'O', MGR: 'O', OFF: 'O', REMOVED: 'O' },
  sales: {
    O: {
      ownerProfile: { name: 'المالك', role: 'owner', uid: 'O' },
      employees: {
        C1: { uid: 'C1', name: 'كاشير 1', role: 'cashier', cashRegisterId: 'R1', ownerUid: 'O' },
        C2: { uid: 'C2', name: 'كاشير 2', role: 'cashier', cashRegisterId: 'R2', ownerUid: 'O' },
        MGR: { uid: 'MGR', name: 'مدير', role: 'manager', ownerUid: 'O' },
        OFF: { uid: 'OFF', name: 'موقوف', role: 'cashier', active: false, ownerUid: 'O' },
      },
      branches: { b1: { name: 'الفرع' } },
      settings: { currency: 'SAR' },
      products: { p1: { name: 'رز', price: 5, costPrice: 3, quantity: 10 } },
      cashRegisters: { R1: { name: 'صندوق 1', sessionOpen: true }, R2: { name: 'صندوق 2', sessionOpen: true } },
      invoiceSequence: 5,
      invoices: {
        i1: { number: '1', createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O', amountPaid: 50, status: 'closed' },
        i2: { number: '2', createdByUid: 'C2', cashRegisterId: 'R2', ownerUid: 'O', amountPaid: 70, status: 'closed' },
      },
      posSessions: {
        s1: { cashierUid: 'C1', registerId: 'R1', openedAt: '2026-12-09T08:00', openingCash: 100, running: { count: 1, cash: 50, total: 50 } },
        s2: { cashierUid: 'C2', registerId: 'R2', openedAt: '2026-12-09T08:00', openingCash: 100 },
        s3: { cashierUid: 'C1', registerId: 'R1', openedAt: '2026-12-08T08:00', openingCash: 100, closedAt: '2026-12-08T20:00', countedCash: 400 },
      },
    },
    B: { ownerProfile: { name: 'B', role: 'owner', uid: 'B' }, products: { q: { name: 'x', costPrice: 1 } } },
    A: { ownerProfile: { name: 'المهاجم', role: 'owner', uid: 'A' } },
  },
  appUpdate: { minVersion: '1.0.0' },
});

const db = (uid) => (uid ? env.authenticatedContext(uid).database() : env.unauthenticatedContext().database());
const results = [];
let group = '';
const section = (name) => { group = name; results.push(`\n## ${name}`); };
const t = async (name, fn) => {
  await env.withSecurityRulesDisabled((c) => set(ref(c.database()), seed()));
  try { await fn(); results.push(`ok   ${name}`); } catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
};
const ok = (p) => assertSucceeds(p);
const no = (p) => assertFails(p);
const byField = (d, path, field, val) => get(query(ref(d, path), orderByChild(field), equalTo(val)));

// ───────────── 1. عزل المنشآت ─────────────
section('1. قراءة بيانات منشأة أخرى');
await t('مالك O لا يقرأ users/B', () => no(get(ref(db('O'), 'users/B'))));
await t('مالك O لا يقرأ sales/B', () => no(get(ref(db('O'), 'sales/B'))));
await t('مالك O لا يكتب في users/B', () => no(set(ref(db('O'), 'users/B/accounts/x'), { name: 'z' })));
await t('كاشير O لا يقرأ منتجات B', () => no(get(ref(db('C1'), 'sales/B/products'))));
await t('مستخدم غير مسجّل لا يقرأ شيئاً', () => no(get(ref(db(null), 'sales/O/products'))));

// ───────────── 2. الانضمام والترقية الذاتية ─────────────
section('2. موظف يرفع دوره أو ينضم لمنشأة بنفسه');
await t('غريب يربط نفسه بمنشأة O (ثغرة S1)', () => no(set(ref(db('X'), 'employeeOwnerMap/X'), 'O')));
await t('غريب يربط نفسه ويكتب سجل موظف في نفس الطلب', () =>
  no(update(ref(db('X')), { 'employeeOwnerMap/X': 'O', 'sales/O/employees/X': { role: 'cashier' } })));
await t('مهاجم يربط حساب ضحية بمنشأته (ثغرة S2)', () =>
  no(update(ref(db('A')), { 'sales/A/employees/VICTIM': { role: 'cashier' }, 'employeeOwnerMap/VICTIM': 'A' })));
await t('مهاجم يربط حساباً بلا سجل موظف عنده', () => no(set(ref(db('A'), 'employeeOwnerMap/NEWU'), 'A')));
await t('مهاجم يسرق ربط موظف منشأة أخرى', () =>
  no(update(ref(db('A')), { 'sales/A/employees/C1': { role: 'cashier' }, 'employeeOwnerMap/C1': 'A' })));
await t('كاشير يغيّر دوره إلى owner', () => no(set(ref(db('C1'), 'sales/O/employees/C1/role'), 'owner')));
await t('كاشير يلغي تخصيص صندوقه', () => no(set(ref(db('C1'), 'sales/O/employees/C1/cashRegisterId'), null)));
await t('كاشير يضيف موظفاً جديداً', () => no(set(ref(db('C1'), 'sales/O/employees/Z'), { role: 'manager' })));
await t('كاشير يحذف ربطه أو يعيد توجيهه', () => no(set(ref(db('C1'), 'employeeOwnerMap/C1'), 'C1')));
await t('كاشير لا يقرأ قائمة الموظفين', () => no(get(ref(db('C1'), 'sales/O/employees'))));
await t('كاشير لا يكتب ownerProfile', () => no(set(ref(db('C1'), 'sales/O/ownerProfile/role'), 'cashier')));

// ───────────── 3. صندوق كاشير آخر ─────────────
section('3. كاشير يقرأ أو يكتب على صندوق آخر');
await t('C1 لا يقرأ فاتورة C2', () => no(get(ref(db('C1'), 'sales/O/invoices/i2'))));
await t('C1 لا يقرأ كل الفواتير', () => no(get(ref(db('C1'), 'sales/O/invoices'))));
await t('C1 لا يستعلم عن فواتير C2', () => no(byField(db('C1'), 'sales/O/invoices', 'createdByUid', 'C2')));
await t('C1 لا يقرأ جلسة C2 (المبلغ المعدود)', () => no(get(ref(db('C1'), 'sales/O/posSessions/s2'))));
await t('C1 لا يقرأ كل الجلسات', () => no(get(ref(db('C1'), 'sales/O/posSessions'))));
await t('C1 لا يفتح جلسة على صندوق R2', () =>
  no(set(ref(db('C1'), 'sales/O/posSessions/new'), { cashierUid: 'C1', registerId: 'R2', openedAt: 'x', openingCash: 0 })));
await t('C1 لا يبيع على صندوق R2', () =>
  no(set(ref(db('C1'), 'sales/O/invoices/new'), { createdByUid: 'C1', cashRegisterId: 'R2', ownerUid: 'O' })));
await t('C1 لا يغلق صندوق R2', () => no(set(ref(db('C1'), 'sales/O/cashRegisters/R2/sessionOpen'), false)));
await t('C1 لا يعدّل جلسة C2 المفتوحة', () => no(set(ref(db('C1'), 'sales/O/posSessions/s2/running/total'), 0)));

// ───────────── 4. تعديل فاتورة أو جلسة مغلقة ─────────────
section('4. كاشير يعدّل فاتورة أو جلسة مغلقة');
await t('C1 لا يعدّل مبلغ فاتورته', () => no(set(ref(db('C1'), 'sales/O/invoices/i1/amountPaid'), 1)));
await t('C1 لا يحذف فاتورته', () => no(remove(ref(db('C1'), 'sales/O/invoices/i1'))));
await t('C1 لا يستبدل فاتورته', () =>
  no(set(ref(db('C1'), 'sales/O/invoices/i1'), { createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O', amountPaid: 1 })));
await t('C1 لا يعدّل المبلغ المعدود لجلسة مغلقة', () => no(set(ref(db('C1'), 'sales/O/posSessions/s3/countedCash'), 999)));
await t('C1 لا يعيد فتح جلسة مغلقة', () => no(set(ref(db('C1'), 'sales/O/posSessions/s3/closedAt'), null)));
await t('C1 لا يغيّر رصيد افتتاح جلسته المفتوحة', () => no(set(ref(db('C1'), 'sales/O/posSessions/s1/openingCash'), 0)));
await t('C1 لا يحذف جلسته', () => no(remove(ref(db('C1'), 'sales/O/posSessions/s1'))));
await t('C1 لا يزيد كمية منتج (إخفاء سرقة)', () => no(set(ref(db('C1'), 'sales/O/products/p1/quantity'), 50)));
await t('C1 لا يعدّل سعر منتج', () => no(set(ref(db('C1'), 'sales/O/products/p1/price'), 1)));
await t('C1 لا يقفز بتسلسل الفواتير', () => no(set(ref(db('C1'), 'sales/O/invoiceSequence'), 99)));

// ───────────── 5. التكاليف والأرباح ─────────────
section('5. الموظف يرى الحسابات والأرباح');
await t('كاشير لا يقرأ شجرة المحاسبة users/O', () => no(get(ref(db('C1'), 'users/O'))));
await t('كاشير لا يقرأ الحسابات', () => no(get(ref(db('C1'), 'users/O/accounts'))));
await t('كاشير لا يقرأ القيود (الأرباح)', () => no(get(ref(db('C1'), 'users/O/operations'))));
await t('كاشير لا يقرأ الاشتراك', () => no(get(ref(db('C1'), 'users/O/subscription'))));

// ───────────── 6. موظف محذوف ─────────────
section('6. موظف محذوف أو موقوف يستعمل وصوله القديم');
await t('موظف حُذف سجله (بقي ربطه) لا يقرأ المنتجات', () => no(get(ref(db('REMOVED'), 'sales/O/products'))));
await t('موظف حُذف سجله لا يبيع', () =>
  no(set(ref(db('REMOVED'), 'sales/O/invoices/n'), { createdByUid: 'REMOVED', cashRegisterId: 'R1', ownerUid: 'O' })));
await t('موظف موقوف (active=false) لا يقرأ', () => no(get(ref(db('OFF'), 'sales/O/products'))));
await t('حذف سجل الموظف يسحب الوصول فوراً', async () => {
  await ok(get(ref(db('C2'), 'sales/O/products')));
  await ok(remove(ref(db('O'), 'sales/O/employees/C2')));
  await no(get(ref(db('C2'), 'sales/O/products')));
});

// ───────────── 7. الاشتراك ─────────────
section('7. مستخدم يغيّر اشتراكه');
await t('ترقية subscription إلى lifetime', () => no(set(ref(db('O'), 'users/O/subscription'), { plan: 'lifetime', lifetimeGranted: true })));
await t('ترقية خطة الحقل وحده', () => no(set(ref(db('O'), 'users/O/subscription/plan'), 'monthly')));
await t('منح webSubscription شهري (ثغرة S3)', () =>
  no(set(ref(db('O'), 'users/O/webSubscription'), { plan: 'monthly', expiresAt: '2030-01-01', lifetimeGranted: false, kind: 'web' })));
await t('خطة مجانية مع lifetimeGranted', () => no(set(ref(db('O'), 'users/O/subscription'), { plan: 'free', lifetimeGranted: true })));
await t('إطالة تاريخ انتهاء اشتراك مدفوع', () => no(set(ref(db('P'), 'users/P/subscription/expiresAt'), '2099-01-01T00:00:00.000')));
await t('تحويل اشتراك موبايل إلى bundle', () => no(set(ref(db('P'), 'users/P/subscription/kind'), 'bundle')));
await t('كتابة users/O كاملة باشتراك مدفوع', () =>
  no(set(ref(db('O'), 'users/O'), { companyInfo: { name: 'x' }, subscription: { plan: 'yearly', lifetimeGranted: false } })));
await t('حقل إضافي في الاشتراك (unlimited)', () => no(set(ref(db('O'), 'users/O/subscription/unlimited'), true)));

// ───────────── 8. حدود الخطة المجانية ─────────────
section('8. تجاوز حدود الخطة المجانية');
await t('لا يمكن رفع الخطة لتجاوز الحد (الحد نفسه في المرحلة 1)', () =>
  no(update(ref(db('O'), 'users/O'), { 'subscription/plan': 'lifetime', 'accounts/a99': { name: 'حساب 16' } })));

// ───────────── 9. تزوير المنفّذ ─────────────
section('9. تزوير اسم المنفّذ');
await t('C1 ينشئ فاتورة باسم C2', () =>
  no(set(ref(db('C1'), 'sales/O/invoices/f'), { createdByUid: 'C2', cashRegisterId: 'R1', ownerUid: 'O' })));
await t('C1 ينشئ فاتورة بلا createdByUid', () => no(set(ref(db('C1'), 'sales/O/invoices/f'), { cashRegisterId: 'R1', ownerUid: 'O' })));
await t('C1 يفتح جلسة باسم C2', () =>
  no(set(ref(db('C1'), 'sales/O/posSessions/f'), { cashierUid: 'C2', registerId: 'R1', openedAt: 'x', openingCash: 0 })));
await t('C1 ينقل جلسته لاسم C2', () => no(set(ref(db('C1'), 'sales/O/posSessions/s1/cashierUid'), 'C2')));
await t('C1 يكتب سجل نشاط باسم C2', () => no(set(push(ref(db('C1'), 'sales/O/activityLog')), { byUid: 'C2', action: 'x' })));
await t('C1 يعدّل سجل نشاط موجود', async () => {
  const k = push(ref(db('C1'), 'sales/O/activityLog'));
  await ok(set(k, { byUid: 'C1', action: 'x' }));
  await no(set(ref(db('C1'), `sales/O/activityLog/${k.key}/action`), 'y'));
});
await t('C1 يمرر مسحاً باسم غيره', () => no(set(ref(db('C1'), 'sales/O/scanRelay/R1/z'), { code: '1', byUid: 'C2' })));

// ───────────── العمل اليومي يجب أن يستمر ─────────────
section('العمل اليومي المسموح');
await t('المالك يقرأ ويكتب منشأته', async () => {
  await ok(get(ref(db('O'), 'users/O')));
  await ok(get(ref(db('O'), 'sales/O')));
  await ok(set(ref(db('O'), 'users/O/accounts/a2'), { name: 'بنك' }));
  await ok(set(ref(db('O'), 'sales/O/products/p1/price'), 6));
  await ok(set(ref(db('O'), 'sales/O/invoices/i2/amountPaid'), 71));
});
await t('المالك ينشئ موظفاً (السجل والربط في طلب واحد — الويب)', () =>
  ok(update(ref(db('O')), { 'sales/O/employees/NEW': { uid: 'NEW', role: 'cashier', ownerUid: 'O' }, 'employeeOwnerMap/NEW': 'O' })));
await t('المالك ينشئ موظفاً (السجل ثم الربط — الهاتف)', async () => {
  await ok(set(ref(db('O'), 'sales/O/employees/NEW2'), { uid: 'NEW2', role: 'cashier', ownerUid: 'O' }));
  await ok(set(ref(db('O'), 'employeeOwnerMap/NEW2'), 'O'));
});
await t('المالك يحذف موظفاً وربطه معاً', () => ok(update(ref(db('O')), { 'sales/O/employees/C1': null, 'employeeOwnerMap/C1': null })));
await t('مالك آخر لا يحذف ربط موظف O', () => no(remove(ref(db('A'), 'employeeOwnerMap/C1'))));
await t('الموظف يقرأ ربطه وسجله', async () => {
  await ok(get(ref(db('C1'), 'employeeOwnerMap/C1')));
  await ok(get(ref(db('C1'), 'sales/O/employees/C1')));
});
await t('الموظف يقرأ ما تحتاجه شاشة البيع', async () => {
  for (const p of ['products', 'branches', 'cashRegisters', 'settings', 'invoiceSequence', 'ownerProfile']) await ok(get(ref(db('C1'), `sales/O/${p}`)));
  await ok(get(ref(db('C1'), 'users/O/companyInfo')));
});
await t('الكاشير يقرأ فواتيره وجلساته (استعلام)', async () => {
  await ok(byField(db('C1'), 'sales/O/invoices', 'createdByUid', 'C1'));
  await ok(byField(db('C1'), 'sales/O/posSessions', 'cashierUid', 'C1'));
  await ok(get(ref(db('C1'), 'sales/O/invoices/i1')));
});
await t('الكاشير يفتح جلسة ويبيع ويغلقها (مسار الويب)', async () => {
  const d = db('C1');
  await ok(update(ref(d, 'sales/O'), {
    'posSessions/s9': { cashierUid: 'C1', registerId: 'R1', openedAt: '2026-12-09T09:00', openingCash: 200, running: { count: 0, total: 0 } },
    'cashRegisters/R1/sessionOpen': true,
  }));
  await ok(update(ref(d, 'sales/O'), {
    'invoices/n1': { number: '6', createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O', amountPaid: 10, status: 'closed' },
    invoiceSequence: increment(1),
    'posSessions/s9/running/count': increment(1),
    'posSessions/s9/running/total': increment(10),
    'products/p1/quantity': increment(-2),
  }));
  await ok(update(ref(d, 'sales/O'), {
    'posSessions/s9/closedAt': '2026-12-09T21:00',
    'posSessions/s9/countedCash': 210,
    'posSessions/s9/totals': { count: 1, total: 10 },
    'cashRegisters/R1/sessionOpen': false,
  }));
  await no(set(ref(d, 'sales/O/posSessions/s9/countedCash'), 300));
});
await t('الكاشير يبيع (مسار الهاتف: تسلسل ثم فاتورة ثم كمية)', async () => {
  const d = db('C1');
  await ok(set(ref(d, 'sales/O/invoiceSequence'), 6));
  await ok(set(push(ref(d, 'sales/O/invoices')), { number: '6', createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O' }));
  await ok(set(ref(d, 'sales/O/products/p1/quantity'), 9));
  await ok(set(push(ref(d, 'sales/O/activityLog')), { byUid: 'C1', action: 'أنشأ فاتورة' }));
  await ok(set(ref(d, 'sales/O/cashRegisters/R1/sessionOpen'), false));
});
await t('مدير بلا صندوق مخصص يبيع على أي صندوق', () =>
  ok(set(ref(db('MGR'), 'sales/O/invoices/m1'), { createdByUid: 'MGR', cashRegisterId: 'R2', ownerUid: 'O' })));
await t('الكاشير يضيف باركوداً جديداً للدليل ولا يعدّل الموجود', async () => {
  await ok(set(ref(db('C1'), 'sales/O/barcodeCatalog/628'), { name: 'ماء' }));
  await no(set(ref(db('C1'), 'sales/O/barcodeCatalog/628'), { name: 'تغيير' }));
});
await t('تسجيل مستخدم جديد باشتراك مجاني (الويب والهاتف)', async () => {
  await ok(set(ref(db('NEWO'), 'users/NEWO'), { uid: 'NEWO', companyInfo: { name: 'جديد' }, subscription: { plan: 'free', lifetimeGranted: false } }));
  await ok(set(ref(db('NEWO'), 'sales/NEWO/ownerProfile'), { name: 'n', role: 'owner', uid: 'NEWO' }));
});
await t('مشترك مدفوع يعيد كتابة نفس اشتراكه (استعادة نسخة)', () =>
  ok(set(ref(db('P'), 'users/P'), { companyInfo: { name: 'مدفوع' }, subscription: { plan: 'monthly', expiresAt: '2027-01-01T00:00:00.000', lifetimeGranted: false, kind: 'mobile' } })));
await t('مشترك يعود للمجانية', () => ok(set(ref(db('P'), 'users/P/subscription'), { plan: 'free', lifetimeGranted: false })));
await t('الأدمن يفعّل اشتراكاً', async () => {
  await ok(set(ref(db(ADMIN), 'users/O/subscription'), { plan: 'yearly', expiresAt: '2027-12-09T00:00:00.000', lifetimeGranted: false, kind: 'bundle' }));
  await ok(set(ref(db(ADMIN), 'users/O/webSubscription'), { plan: 'monthly', expiresAt: '2027-01-09T00:00:00.000', lifetimeGranted: false, kind: 'web' }));
});
await t('عميل بوابة العملاء يقرأ حركات حسابه فقط', async () => {
  await ok(get(ref(db('CLIENT'), 'users/B/clientOps/acc1')));
  await no(get(ref(db('CLIENT'), 'users/B/accounts')));
});
await t('أي أحد يقرأ appUpdate ولا يكتبه إلا الأدمن', async () => {
  await ok(get(ref(db(null), 'appUpdate')));
  await no(set(ref(db('O'), 'appUpdate/minVersion'), '0'));
  await ok(set(ref(db(ADMIN), 'appUpdate/minVersion'), '2.0.0'));
});

const report = results.join('\n');
console.log(report);
writeFileSync(new URL(process.env.RULES_FILE ? './last-run-custom.txt' : './results-phase0-rules.txt', import.meta.url), report + '\n');
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const passed = results.filter((r) => r.startsWith('ok')).length;
console.log(`\n${passed} passed, ${failed} failed`);
await env.cleanup();
process.exit(failed ? 1 : 0);
