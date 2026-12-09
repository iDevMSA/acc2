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
    O: {
      companyInfo: { name: 'هايبر' },
      accounts: { a1: { name: 'صندوق', category: 'asset' }, c1: { name: 'زبون', category: 'other' } },
      operations: { op1: { amount: 10 } },
      subscription: { plan: 'free', lifetimeGranted: false },
      assistant: { chats: { x: { q: 'سري' } } },
      erp: { items: { it1: { name: 'رز', cost: 3 } }, invoices: { inv1: { total: 5 }, pur1: { kind: 'purchase', total: 50 }, sal1: { kind: 'sale', total: 20 } }, quotes: { qp: { side: 'purchase' } }, settings: { currency: 'SAR' }, insights: { profit: 99 }, vouchers: { v1: { amount: 1 } } },
    },
    P: { companyInfo: { name: 'مدفوع' }, accounts: {}, subscription: { plan: 'monthly', expiresAt: '2027-01-01T00:00:00.000', lifetimeGranted: false, kind: 'mobile' } },
    B: { companyInfo: { name: 'منشأة أخرى' }, accounts: { b1: { name: 'سري' } }, clientOps: { acc1: { o1: { amount: 5 } } } },
    VICTIM: { companyInfo: { name: 'ضحية' } },
  },
  clientAccountMap: { CLIENT: { ownerUid: 'B', accountId: 'acc1' } },
  employeeOwnerMap: { C1: 'O', C2: 'O', MGR: 'O', OFF: 'O', REMOVED: 'O', CM: 'O', BM: 'O' },
  sales: {
    O: {
      ownerProfile: { name: 'المالك', role: 'owner', uid: 'O' },
      employees: {
        C1: { uid: 'C1', name: 'كاشير 1', role: 'cashier', cashRegisterId: 'R1', ownerUid: 'O' },
        C2: { uid: 'C2', name: 'كاشير 2', role: 'cashier', cashRegisterId: 'R2', ownerUid: 'O' },
        MGR: { uid: 'MGR', name: 'مدير', role: 'manager', ownerUid: 'O' },
        OFF: { uid: 'OFF', name: 'موقوف', role: 'cashier', active: false, ownerUid: 'O' },
        CM: { uid: 'CM', name: 'كاشير بعضوية', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1', ownerUid: 'O' },
        BM: { uid: 'BM', name: 'مدير الفرع 1', role: 'manager', branchId: 'b1', ownerUid: 'O' },
      },
      warehouses: { w1: { name: 'مخزن 1', branchId: 'b1' }, w2: { name: 'مخزن 2', branchId: 'b2' } },
      itemCosts: { p3: { cost: 4 }, p4: { cost: 6 } },
      posCosts: { i1: { total: 30 } },
      posSessionCosts: { s1: { cost: 20 } },
      branches: { b1: { name: 'الفرع' }, b2: { name: 'الفرع 2' } },
      settings: { currency: 'SAR' },
      products: {
        p1: { name: 'رز', price: 5, costPrice: 3, quantity: 10 },
        p3: { name: 'زيت', warehouseId: 'w1', sellPrice: 9, quantity: 5 },
        p4: { name: 'شاي', warehouseId: 'w2', sellPrice: 7, quantity: 5 },
      },
      cashRegisters: { R1: { name: 'صندوق 1', sessionOpen: true }, R2: { name: 'صندوق 2', sessionOpen: true }, R3: { name: 'صندوق الفرع 2', branchId: 'b2' } },
      invoiceSequence: 5,
      invoices: {
        i1: { number: '1', createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O', amountPaid: 50, status: 'closed' },
        i2: { number: '2', createdByUid: 'C2', cashRegisterId: 'R2', ownerUid: 'O', amountPaid: 70, status: 'closed' },
        i3: { number: '3', createdByUid: 'C9', cashRegisterId: 'R3', branchId: 'b2', ownerUid: 'O', amountPaid: 9, status: 'closed' },
        i4: { number: '4', createdByUid: 'CM', cashRegisterId: 'R1', branchId: 'b1', ownerUid: 'O', amountPaid: 9, status: 'closed' },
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
  // المرحلة 1: عضويات يكتبها الخادم
  memberships: Object.fromEntries(
    Object.entries({
      FM: ['financialManager', true],
      ACC: ['accountant', true],
      STORE: ['storekeeper', true],
      AUD: ['viewer', true],
      OFFM: ['accountant', false],
      BACC: ['accountant', true, 'B'],
      CM: ['cashier', true, 'O', { branchId: 'b1', cashRegisterId: 'R1' }],
      BM: ['branchManager', true, 'O', { branchId: 'b1' }],
      SACC: ['salesAccountant', true, 'O', { tradeSide: 'sale' }],
      PACC: ['purchasesAccountant', true, 'O', { tradeSide: 'purchase' }],
      DEL: ['accountant', true, 'O', { manageTeam: true }],
      DELB: ['accountant', true, 'B', { manageTeam: true }],
      DELOFF: ['accountant', false, 'O', { manageTeam: true }],
    }).map(([uid, [role, active, owner, extra]]) => [uid, { ownerUid: owner || 'O', role, active, perms: PERMS[role], name: uid, ...(extra || {}) }]),
  ),
  billing: { P: { paidUntil: 9e15 }, O: { paidUntil: 1000 } },
  usage: { O: { accounts: 15, operations: 100 }, P: { accounts: 400, operations: 9000 } },
  audit: { O: { e1: { uid: 'O', at: 1, action: 'x', area: 'accounts', source: 'server' } } },
});

// نفس قوالب الأدوار في web_sales/web/src/lib/team.ts
const L = (o) => ({ accounts: 'none', cash: 'none', trade: 'none', stock: 'none', pos: 'none', reports: 'none', taxes: 'none', payroll: 'none', budget: 'none', settings: 'none', audit: 'none', ...o });
const PERMS = {
  financialManager: L({ accounts: 'edit', cash: 'edit', trade: 'edit', stock: 'edit', pos: 'view', reports: 'view', taxes: 'edit', payroll: 'edit', budget: 'edit', settings: 'view', audit: 'view' }),
  accountant: L({ accounts: 'edit', cash: 'edit', trade: 'edit', stock: 'view', pos: 'view', reports: 'view', taxes: 'edit', payroll: 'edit', budget: 'edit', audit: 'view' }),
  storekeeper: L({ stock: 'edit' }),
  cashier: L({ pos: 'sell' }),
  branchManager: L({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'edit', pos: 'edit', reports: 'view' }),
  salesAccountant: L({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'view', pos: 'view', reports: 'view' }),
  purchasesAccountant: L({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'view', reports: 'view', budget: 'edit' }),
  viewer: L({ accounts: 'view', cash: 'view', trade: 'view', stock: 'view', pos: 'view', reports: 'view', taxes: 'view', payroll: 'view', budget: 'view', settings: 'view', audit: 'view' }),
};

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

// ═════════════ المرحلة 1: العضوية من الخادم ═════════════
section('م1. العضوية لا يكتبها إلا الخادم');
await t('محاسب يرفع دوره في سجل العضوية', () => no(set(ref(db('ACC'), 'memberships/ACC/role'), 'financialManager')));
await t('محاسب يمنح نفسه صلاحية الإعدادات', () => no(set(ref(db('ACC'), 'memberships/ACC/perms/settings'), 'edit')));
await t('غريب ينشئ لنفسه عضوية في منشأة O', () => no(set(ref(db('X'), 'memberships/X'), { ownerUid: 'O', role: 'accountant', active: true, perms: PERMS.accountant })));
await t('المالك نفسه لا يكتب العضوية مباشرة (عبر الدالة فقط)', () => no(set(ref(db('O'), 'memberships/NEW'), { ownerUid: 'O', role: 'viewer', active: true })));
await t('العضو يقرأ عضويته فقط', async () => {
  await ok(get(ref(db('ACC'), 'memberships/ACC')));
  await no(get(ref(db('ACC'), 'memberships/STORE')));
});
await t('المالك يقرأ أعضاءه باستعلام، ولا يقرأ أعضاء غيره', async () => {
  await ok(byField(db('O'), 'memberships', 'ownerUid', 'O'));
  await no(byField(db('O'), 'memberships', 'ownerUid', 'B'));
  await no(get(ref(db('O'), 'memberships')));
  await no(get(ref(db('O'), 'memberships/BACC')));
});

section('م1. عزل المنشآت للأعضاء');
await t('محاسب O لا يقرأ حسابات B', () => no(get(ref(db('ACC'), 'users/B/accounts'))));
await t('محاسب B لا يقرأ حسابات O', () => no(get(ref(db('BACC'), 'users/O/accounts'))));
await t('محاسب B لا يكتب قيداً في O', () => no(set(ref(db('BACC'), 'users/O/operations/z'), { amount: 1 })));

section('م1. أمين المستودع لا يرى التكاليف والأرباح');
await t('لا يقرأ الحسابات', () => no(get(ref(db('STORE'), 'users/O/accounts'))));
await t('لا يقرأ القيود', () => no(get(ref(db('STORE'), 'users/O/operations'))));
await t('لا يقرأ تحليلات الأرباح', () => no(get(ref(db('STORE'), 'users/O/erp/insights'))));
await t('لا يقرأ الفواتير والسندات', async () => {
  await no(get(ref(db('STORE'), 'users/O/erp/invoices')));
  await no(get(ref(db('STORE'), 'users/O/erp/vouchers')));
});
await t('لا يقرأ نقطة البيع (الأسعار والمبيعات)', () => no(get(ref(db('STORE'), 'sales/O'))));
await t('لا يقرأ سجل التعديلات', () => no(get(ref(db('STORE'), 'audit/O'))));
await t('يعمل في المخزون: يقرأ الأصناف ويسجّل حركة', async () => {
  await ok(get(ref(db('STORE'), 'users/O/erp/items')));
  await ok(set(ref(db('STORE'), 'users/O/erp/stockMoves/m1'), { item: 'it1', qty: 5 }));
  await ok(get(ref(db('STORE'), 'users/O/erp/settings')));
});

section('م1. كل دور حسب صلاحياته');
await t('المحاسب يقرأ ويكتب الدفتر', async () => {
  await env.withSecurityRulesDisabled((c) => set(ref(c.database(), 'usage/O/operations'), 10));
  await ok(get(ref(db('ACC'), 'users/O/accounts')));
  await ok(get(ref(db('ACC'), 'users/O/operations')));
  await ok(set(ref(db('ACC'), 'users/O/operations/op2'), { amount: 5, accountId: 'a1' }));
  await ok(set(ref(db('ACC'), 'users/O/erp/vouchers/v2'), { amount: 5 }));
});
await t('المحاسب يرى نقطة البيع ولا يعدّل أسعارها', async () => {
  await ok(get(ref(db('ACC'), 'sales/O/invoices')));
  await no(set(ref(db('ACC'), 'sales/O/products/p1/price'), 1));
});
await t('المحاسب لا يعدّل الإعدادات ولا معلومات الشركة', async () => {
  await no(set(ref(db('ACC'), 'users/O/companyInfo/name'), 'x'));
  await no(set(ref(db('ACC'), 'users/O/erp/settings/currency'), 'USD'));
});
await t('لا أحد من الأعضاء يقرأ محادثات المساعد أو شجرة المالك كاملة', async () => {
  await no(get(ref(db('FM'), 'users/O/assistant')));
  await no(get(ref(db('FM'), 'users/O')));
});
await t('المدير المالي يكتب السندات والمخزون ولا يغيّر الاشتراك', async () => {
  await ok(set(ref(db('FM'), 'users/O/erp/vouchers/v3'), { amount: 9 }));
  await ok(set(ref(db('FM'), 'users/O/erp/items/it2'), { name: 'سكر' }));
  await no(set(ref(db('FM'), 'users/O/subscription/plan'), 'lifetime'));
  await ok(get(ref(db('FM'), 'users/O/subscription')));
});
await t('المدقق يقرأ كل شيء ولا يكتب شيئاً', async () => {
  for (const p of ['users/O/accounts', 'users/O/operations', 'users/O/erp/invoices', 'sales/O', 'audit/O']) await ok(get(ref(db('AUD'), p)));
  await no(set(ref(db('AUD'), 'users/O/operations/z'), { amount: 1 }));
  await no(set(ref(db('AUD'), 'users/O/erp/vouchers/z'), { amount: 1 }));
  await no(set(ref(db('AUD'), 'sales/O/products/p1/price'), 1));
});
await t('العضو الموقوف لا يقرأ شيئاً', async () => {
  await no(get(ref(db('OFFM'), 'users/O/accounts')));
  await no(get(ref(db('OFFM'), 'sales/O')));
});
await t('سحب العضوية يسحب الوصول فوراً', async () => {
  await ok(get(ref(db('ACC'), 'users/O/accounts')));
  await env.withSecurityRulesDisabled((c) => set(ref(c.database(), 'memberships/ACC/active'), false));
  await no(get(ref(db('ACC'), 'users/O/accounts')));
});

section('م1. سجل التعديلات والاشتراك والعدادات للخادم فقط');
await t('لا أحد يكتب في سجل التعديلات (ولا المالك)', async () => {
  await no(set(push(ref(db('O'), 'audit/O')), { uid: 'O', at: 1, action: 'x', area: 'x' }));
  await no(set(push(ref(db('ACC'), 'audit/O')), { uid: 'ACC', at: 1, action: 'x', area: 'x' }));
  await no(remove(ref(db('O'), 'audit/O/e1')));
});
await t('المالك والمحاسب يقرآن السجل', async () => {
  await ok(get(ref(db('O'), 'audit/O')));
  await ok(get(ref(db('ACC'), 'audit/O')));
});
await t('المستخدم لا يكتب billing ولا usage', async () => {
  await no(set(ref(db('O'), 'billing/O/paidUntil'), 9e15));
  await no(set(ref(db('O'), 'usage/O/accounts'), 0));
  await ok(get(ref(db('O'), 'billing/O')));
});
await t('سجل لوحة الإدارة: الأدمن يضيف، وغيره لا', async () => {
  await ok(set(push(ref(db(ADMIN), 'adminLogs')), { action: 'subscription_updated', at: 1 }));
  await no(set(push(ref(db('O'), 'adminLogs')), { action: 'x' }));
  await no(get(ref(db('O'), 'adminLogs')));
});

section('8. تجاوز حدود الخطة المجانية (العدّ من الخادم)');
await t('مجاني وصل 15 زبوناً: لا يضيف زبوناً بطلب مباشر', () => no(set(ref(db('O'), 'users/O/accounts/c99'), { name: 'زبون 16', category: 'other' })));
await t('ولا عبر عضو في فريقه', () => no(set(ref(db('FM'), 'users/O/accounts/c99'), { name: 'زبون 16', category: 'other' })));
await t('ولا بتمويه الزبون كحساب أصول بنوع client', () => no(set(ref(db('O'), 'users/O/accounts/c98'), { name: 'زبون', category: 'asset', entityType: 'client' })));
await t('مجاني وصل 100 قيد: لا يضيف قيداً', () => no(set(ref(db('O'), 'users/O/operations/op99'), { amount: 1 })));
await t('ولا يضيفه داخل كتابة users/O كاملة', () =>
  no(update(ref(db('O'), 'users/O'), { 'operations/op98': { amount: 1 }, 'companyInfo/name': 'x' })));
await t('يبقى قادراً على تعديل الموجود وإضافة حسابات دليل الحسابات', async () => {
  await ok(set(ref(db('O'), 'users/O/accounts/c1/name'), 'زبون معدّل'));
  await ok(set(ref(db('O'), 'users/O/operations/op1/amount'), 11));
  await ok(set(ref(db('O'), 'users/O/accounts/ast9'), { name: 'بنك', category: 'asset' }));
  await ok(remove(ref(db('O'), 'users/O/operations/op1')));
});
await t('مستخدم جديد بلا billing ولا usage يضيف أول زبون وقيد', async () => {
  await ok(set(ref(db('NEWO'), 'users/NEWO/accounts/c1'), { name: 'زبون', category: 'other' }));
  await ok(set(ref(db('NEWO'), 'users/NEWO/operations/o1'), { amount: 1 }));
});
await t('المشترك المدفوع بلا حد', async () => {
  await ok(set(ref(db('P'), 'users/P/accounts/c1'), { name: 'زبون', category: 'other' }));
  await ok(set(ref(db('P'), 'users/P/operations/o1'), { amount: 1 }));
});
await t('اشتراك منتهٍ (paidUntil في الماضي) يعود للحد', () => no(set(ref(db('O'), 'users/O/accounts/c97'), { name: 'زبون', category: 'other' })));

// ───────────── العمل اليومي يجب أن يستمر ─────────────
section('العمل اليومي المسموح');
await t('المالك يقرأ ويكتب منشأته', async () => {
  await ok(get(ref(db('O'), 'users/O')));
  await ok(get(ref(db('O'), 'sales/O')));
  await ok(set(ref(db('O'), 'users/O/accounts/a2'), { name: 'بنك', category: 'asset' }));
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
    'posSessions/s9': { cashierUid: 'C1', registerId: 'R1', openedAt: '2026-12-09T09:00', openingCash: 200 },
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

// ───────────── المرحلة 2: الكاشير "بيع"، نطاق الفرع، جهة التجارة، البيع من الخادم ─────────────
section('م2. الكاشير بعضوية (بيع) لا يدير ولا يقرأ كل نقطة البيع');
await t('الكاشير بعضوية لا يقرأ sales/O كاملة ولا فواتير غيره', async () => {
  await no(get(ref(db('CM'), 'sales/O')));
  await no(get(ref(db('CM'), 'sales/O/invoices/i1')));
  await ok(byField(db('CM'), 'sales/O/invoices', 'createdByUid', 'CM'));
});
await t('الكاشير بعضوية لا يغيّر سعر منتج ولا ينشئ فرعاً أو صندوقاً', async () => {
  await no(set(ref(db('CM'), 'sales/O/products/p3/sellPrice'), 0.1));
  await no(set(ref(db('CM'), 'sales/O/branches/bx'), { name: 'x' }));
  await no(set(ref(db('CM'), 'sales/O/cashRegisters/RX'), { name: 'x', branchId: 'b1' }));
});
await t('الكاشير لا يقرأ التكلفة', async () => {
  await no(get(ref(db('CM'), 'sales/O/itemCosts')));
  await no(get(ref(db('CM'), 'sales/O/itemCosts/p3')));
  await no(get(ref(db('C1'), 'sales/O/posCosts/i1')));
  await no(get(ref(db('C1'), 'sales/O/posSessionCosts/s1')));
  await no(get(ref(db('CM'), 'sales/O/posSessionCosts')));
  await no(set(ref(db('C1'), 'sales/O/posSessionCosts/s1/cost'), 0));
  await ok(get(ref(db('O'), 'sales/O/posSessionCosts')));
  await no(get(ref(db('MGR'), 'sales/O/posSessionCosts')));
  await no(get(ref(db('BM'), 'sales/O/posSessionCosts')));
});

section('م2. مدير الفرع: فرعه فقط');
await t('مدير الفرع يعدّل منتجاً وصندوقاً في فرعه ويقرأ تكلفته', async () => {
  await ok(set(ref(db('BM'), 'sales/O/products/p3/sellPrice'), 10));
  await ok(set(ref(db('BM'), 'sales/O/cashRegisters/RB'), { name: 'جديد', branchId: 'b1' }));
  await ok(set(ref(db('BM'), 'sales/O/itemCosts/p3'), { cost: 5 }));
  await ok(get(ref(db('BM'), 'sales/O/itemCosts/p3')));
});
await t('مدير الفرع لا يلمس الفرع الآخر', async () => {
  await no(set(ref(db('BM'), 'sales/O/products/p4/sellPrice'), 1));
  await no(set(ref(db('BM'), 'sales/O/products/p3/warehouseId'), 'w2'));
  await no(set(ref(db('BM'), 'sales/O/cashRegisters/R3/name'), 'x'));
  await no(set(ref(db('BM'), 'sales/O/cashRegisters/RB2'), { name: 'x', branchId: 'b2' }));
  await no(set(ref(db('BM'), 'sales/O/branches/b2/name'), 'x'));
  await no(set(ref(db('BM'), 'sales/O/branches/b9'), { name: 'جديد' }));
  await no(set(ref(db('BM'), 'sales/O/itemCosts/p4'), { cost: 1 }));
  await no(get(ref(db('BM'), 'sales/O/itemCosts/p4')));
});
await t('مدير الفرع يقرأ فواتير فرعه فقط ولا يقرأ الشجرة كاملة', async () => {
  await no(get(ref(db('BM'), 'sales/O')));
  await ok(byField(db('BM'), 'sales/O/invoices', 'branchId', 'b1'));
  await no(byField(db('BM'), 'sales/O/invoices', 'branchId', 'b2'));
  await no(get(ref(db('BM'), 'sales/O/invoices/i3')));
  await ok(get(ref(db('BM'), 'sales/O/invoices/i4')));
});
await t('المحاسب (بلا فرع) ما زال يقرأ نقطة البيع كاملة', () => ok(get(ref(db('ACC'), 'sales/O'))));

section('م2. محاسب المبيعات لا يكتب فواتير شراء والعكس');
await t('محاسب المبيعات يكتب فاتورة بيع ولا يكتب أو يعدّل فاتورة شراء', async () => {
  await ok(set(ref(db('SACC'), 'users/O/erp/invoices/n1'), { kind: 'sale', total: 1 }));
  await no(set(ref(db('SACC'), 'users/O/erp/invoices/n2'), { kind: 'purchase', total: 1 }));
  await no(set(ref(db('SACC'), 'users/O/erp/invoices/pur1/total'), 1));
  await no(remove(ref(db('SACC'), 'users/O/erp/invoices/pur1')));
  await no(set(ref(db('SACC'), 'users/O/erp/invoices/sal1/kind'), 'purchase'));
  await no(set(ref(db('SACC'), 'users/O/erp/quotes/qp/side'), 'sale'));
});
await t('محاسب المشتريات يكتب فاتورة شراء ولا يكتب فاتورة بيع', async () => {
  await ok(set(ref(db('PACC'), 'users/O/erp/invoices/n3'), { kind: 'purchase', total: 1 }));
  await no(set(ref(db('PACC'), 'users/O/erp/invoices/sal1/total'), 1));
});
await t('المحاسب العام يكتب الاثنتين', async () => {
  await ok(set(ref(db('ACC'), 'users/O/erp/invoices/pur1/total'), 2));
  await ok(set(ref(db('ACC'), 'users/O/erp/invoices/sal1/total'), 2));
});

section('م2. البيع من الخادم فقط');
const serverOnly = () => env.withSecurityRulesDisabled((c) => set(ref(c.database(), 'sales/O/posSettings/serverOnly'), true));
await t('الكاشير يضيف طلب بيع باسمه فقط ولا يكتب نتيجته', async () => {
  await serverOnly();
  const item = { sessionId: 's1', registerId: 'R1', items: [{ productId: 'p1', quantity: 1 }], createdByUid: 'C1' };
  await ok(set(ref(db('C1'), 'sales/O/posQueue/q1'), item));
  await no(set(ref(db('C1'), 'sales/O/posQueue/q1/items/0/quantity'), 99));
  await no(set(ref(db('C1'), 'sales/O/posQueue/q2'), { ...item, createdByUid: 'C2' }));
  await no(set(ref(db('C1'), 'sales/O/posQueue/q3'), { ...item, status: 'done' }));
  await no(set(ref(db('X'), 'sales/O/posQueue/q4'), { ...item, createdByUid: 'X' }));
  await no(get(ref(db('C1'), 'sales/O/posQueue')));
  await ok(byField(db('C1'), 'sales/O/posQueue', 'createdByUid', 'C1'));
});
await t('مع "الخادم فقط": لا فاتورة ولا كمية ولا تسلسل ولا مجاميع جلسة من الكاشير', async () => {
  await serverOnly();
  const d = db('C1');
  await no(set(ref(d, 'sales/O/invoices/n'), { number: '9', createdByUid: 'C1', cashRegisterId: 'R1', ownerUid: 'O' }));
  await no(set(ref(d, 'sales/O/products/p1/quantity'), 0));
  await no(set(ref(d, 'sales/O/invoiceSequence'), 6));
  await no(set(ref(d, 'sales/O/posSessions/s1/running/cash'), 0));
  await no(set(ref(d, 'sales/O/posSessions/s1/closedAt'), '2026-12-09T22:00'));
  await no(set(ref(d, 'sales/O/cashRegisters/R1/sessionOpen'), false));
  await no(set(ref(d, 'sales/O/posSettings/serverOnly'), false));
  // فتح جلسة جديدة ما زال من المتصفح، بلا مجاميع
  await ok(set(ref(d, 'sales/O/posSessions/s8'), { cashierUid: 'C1', registerId: 'R1', openedAt: '2026-12-09T09:00', openingCash: 50 }));
});
await t('لا تُفتح جلسة بمجاميع أو إغلاق مزوّر', async () => {
  const d = db('C1');
  await no(set(ref(d, 'sales/O/posSessions/s7'), { cashierUid: 'C1', registerId: 'R1', openedAt: 'x', openingCash: 50, running: { cash: -500 } }));
  await no(set(ref(d, 'sales/O/posSessions/s7'), { cashierUid: 'C1', registerId: 'R1', openedAt: 'x', openingCash: -5 }));
  await no(set(ref(d, 'sales/O/posSessions/s7'), { cashierUid: 'C1', registerId: 'R1', openedAt: 'x', openingCash: 5, totals: { cash: 0 } }));
});
await t('طلب موافقة: الكاشير يطلب باسمه معلّقاً ولا يوافق لنفسه', async () => {
  const d = db('C1');
  await ok(set(ref(d, 'sales/O/approvals/a1'), { type: 'discount', amount: 20, requestedBy: 'C1', status: 'pending' }));
  await no(set(ref(d, 'sales/O/approvals/a1/status'), 'approved'));
  await no(set(ref(d, 'sales/O/approvals/a2'), { type: 'discount', amount: 20, requestedBy: 'C1', status: 'approved' }));
  await no(set(ref(d, 'sales/O/approvals/a3'), { type: 'discount', amount: 20, requestedBy: 'C2', status: 'pending' }));
  await no(set(ref(db('CM'), 'sales/O/approvals/a4'), { type: 'return', requestedBy: 'CM', status: 'pending', branchId: 'b2' }));
  await no(set(ref(d, 'sales/O/returnedQty/i1/p1'), 0));
  await no(set(ref(d, 'sales/O/returns/r1'), { amount: 5, byUid: 'C1' }));
});

section('م3. تفويض إدارة الفريق');
await t('المفوَّض يقرأ أعضاء منشأته ولا يكتب العضوية', async () => {
  await ok(byField(db('DEL'), 'memberships', 'ownerUid', 'O'));
  await ok(get(ref(db('DEL'), 'memberships/ACC')));
  await no(set(ref(db('DEL'), 'memberships/ACC/perms/settings'), 'edit'));
  await no(set(ref(db('DEL'), 'memberships/DEL/manageTeam'), true));
});
await t('غير المفوَّض والموقوف ومفوَّض منشأة أخرى لا يقرؤون أعضاء O', async () => {
  await no(byField(db('ACC'), 'memberships', 'ownerUid', 'O'));
  await no(byField(db('DELOFF'), 'memberships', 'ownerUid', 'O'));
  await no(byField(db('DELB'), 'memberships', 'ownerUid', 'O'));
  await no(get(ref(db('DELB'), 'memberships/ACC')));
});

const report = results.join('\n');
console.log(report);
writeFileSync(new URL(process.env.RULES_FILE ? './last-run-custom.txt' : './results-current-rules.txt', import.meta.url), report + '\n');
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const passed = results.filter((r) => r.startsWith('ok')).length;
console.log(`\n${passed} passed, ${failed} failed`);
await env.cleanup();
process.exit(failed ? 1 : 0);
