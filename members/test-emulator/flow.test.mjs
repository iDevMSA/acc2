// اختبار المسار الكامل على المحاكي (Auth + Database + Functions):
//   cd members && npm run build && npm run test:emulator
// طلبات حقيقية بحسابات حقيقية على المحاكي: المالك يضيف كاشيراً، الكاشير يبيع، المالك يحذفه فيفقد الوصول فوراً.
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { connectDatabaseEmulator, get, getDatabase, ref, set, update, query, orderByChild, equalTo, push } from 'firebase/database';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { writeFileSync } from 'fs';

const PROJECT = 'demo-acc';
const cfg = { apiKey: 'demo', projectId: PROJECT, databaseURL: `http://127.0.0.1:9000?ns=${PROJECT}` };
let n = 0;
const client = () => {
  const app = initializeApp(cfg, `c${++n}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = getDatabase(app);
  connectDatabaseEmulator(db, '127.0.0.1', 9000);
  const fn = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(fn, '127.0.0.1', 5001);
  return { auth, db, call: (name, data) => httpsCallable(fn, name)(data).then((r) => r.data) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    await sleep(300);
  }
  throw new Error('انتهت المهلة');
};

const results = [];
const t = async (name, fn) => {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name} — ${e?.message || e}`);
  }
};
const fails = async (p) => {
  try {
    await p;
  } catch {
    return;
  }
  throw new Error('نجح الطلب وكان يجب أن يُرفض');
};

// المالك ينشئ منشأته
const owner = client();
const O = (await createUserWithEmailAndPassword(owner.auth, 'owner@test.com', 'secret1')).user.uid;
await set(ref(owner.db, `users/${O}`), { uid: O, companyInfo: { name: 'هايبر' }, subscription: { plan: 'free', lifetimeGranted: false } });
await update(ref(owner.db, `sales/${O}`), {
  ownerProfile: { name: 'المالك', role: 'owner', uid: O },
  'branches/b1': { name: 'الفرع' },
  'cashRegisters/R1': { name: 'صندوق 1', branchId: 'b1', sessionOpen: true },
  'products/p1': { name: 'رز', price: 5, quantity: 10 },
});

let C;
await t('المالك يضيف كاشيراً عبر الدالة', async () => {
  ({ uid: C } = await owner.call('membersCreate', { name: 'سارة', email: 'cashier@test.com', password: 'secret2', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' }));
  const m = (await get(ref(owner.db, `memberships/${C}`))).val();
  if (m?.ownerUid !== O || m.role !== 'cashier' || m.active !== true) throw new Error(JSON.stringify(m));
});

const cashier = client();
await t('الكاشير يدخل ويبيع على صندوقه', async () => {
  await signInWithEmailAndPassword(cashier.auth, 'cashier@test.com', 'secret2');
  await get(ref(cashier.db, `sales/${O}/products`));
  await set(ref(cashier.db, `sales/${O}/invoices/i1`), { number: '1', createdByUid: C, cashRegisterId: 'R1', ownerUid: O, amountPaid: 5, createdByName: 'المالك' });
});

await t('سجل التعديلات من الخادم ينسب الفاتورة للكاشير لا للاسم الذي أرسله', async () => {
  const e = await waitFor(async () => {
    const v = (await get(query(ref(owner.db, `audit/${O}`), orderByChild('at')))).val() || {};
    return Object.values(v).find((x) => x.changes?.[0]?.path === 'sales/invoices/i1');
  }).catch(async (e) => {
    throw new Error(`${e.message}: ${JSON.stringify(Object.values((await get(ref(owner.db, `audit/${O}`))).val() || {}).filter((x) => String(x.changes?.[0]?.path).startsWith('sales/inv')))}`);
  });
  if (e.uid !== C || e.role !== 'cashier' || e.name !== 'سارة') throw new Error(JSON.stringify(e));
});

await t('الكاشير لا يضيف أعضاء', () => fails(cashier.call('membersCreate', { name: 'x', email: 'x@test.com', password: 'secret3', role: 'accountant' })));
await t('الكاشير لا يرفع دوره عبر الدالة', () => fails(cashier.call('membersUpdate', { uid: C, role: 'financialManager' })));

const stranger = client();
await createUserWithEmailAndPassword(stranger.auth, 'stranger@test.com', 'secret4');
await t('مالك آخر لا يحذف كاشير O ولا يعدّله', async () => {
  await fails(stranger.call('membersRemove', { uid: C }));
  await fails(stranger.call('membersUpdate', { uid: C, role: 'viewer' }));
});

await t('الاشتراك: تعديل الأدمن يحدّث billing من الخادم', async () => {
  const admin = client();
  // حساب الأدمن على المحاكي له نفس المعرّف الثابت في القواعد
  const res = await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: 'yDNRRh5Ua5TcgPZMA8WJHhHbR3g1', email: 'admin@test.com', password: 'secret9', returnSecureToken: true }),
  });
  if (!res.ok) throw new Error(await res.text());
  await signInWithEmailAndPassword(admin.auth, 'admin@test.com', 'secret9');
  await set(ref(admin.db, `users/${O}/webSubscription`), { plan: 'yearly', expiresAt: '2099-01-01T00:00:00.000Z', lifetimeGranted: false, kind: 'web' });
  await waitFor(async () => (await get(ref(owner.db, `billing/${O}`))).val()?.paidUntil > Date.now());
});

await t('عدادات الخطة المجانية يحدّثها الخادم', async () => {
  await set(ref(owner.db, `users/${O}/accounts/c1`), { name: 'زبون', category: 'other' });
  await set(ref(owner.db, `users/${O}/accounts/a1`), { name: 'صندوق', category: 'asset' });
  await waitFor(async () => (await get(ref(owner.db, `usage/${O}/accounts`))).val() === 1);
});

await t('المالك يحذف الكاشير: يفقد الوصول فوراً ولا يستطيع الدخول ثانية', async () => {
  await owner.call('membersRemove', { uid: C });
  await fails(get(ref(cashier.db, `sales/${O}/products`))).catch((e) => { throw new Error('قراءة: ' + e.message); });
  await fails(set(ref(cashier.db, `sales/${O}/invoices/i2`), { createdByUid: C, cashRegisterId: 'R1', ownerUid: O })).catch((e) => { throw new Error('بيع: ' + e.message); });
  await signOut(cashier.auth);
  await fails(signInWithEmailAndPassword(cashier.auth, 'cashier@test.com', 'secret2')).catch((e) => { throw new Error('دخول: ' + e.message); });
});

await t('المالك يضيف أمين مستودع: لا يقرأ الحسابات', async () => {
  const { uid } = await owner.call('membersCreate', { name: 'علي', email: 'store@test.com', password: 'secret5', role: 'storekeeper' });
  const s = client();
  await signInWithEmailAndPassword(s.auth, 'store@test.com', 'secret5');
  await fails(get(ref(s.db, `users/${O}/accounts`))).catch((e) => { throw new Error('حسابات: ' + e.message); });
  await fails(get(ref(s.db, `sales/${O}`))).catch((e) => { throw new Error('مبيعات: ' + e.message); });
  await get(ref(s.db, `users/${O}/erp/settings`));
  if (!uid) throw new Error('no uid');
});

// ───────── المرحلة 2: البيع والإغلاق والمرتجع من الخادم ─────────
await update(ref(owner.db), {
  [`sales/${O}/warehouses/w1`]: { name: 'مخزن 1', branchId: 'b1' },
  [`sales/${O}/products/p2`]: { name: 'زيت', sellPrice: 20, vatRate: 15, quantity: 30, warehouseId: 'w1', costPrice: 0 },
  [`sales/${O}/itemCosts/p2`]: { cost: 12 },
  [`sales/${O}/settings/currency`]: 'SAR',
  [`users/${O}/erp/settings/mainCurrency`]: 'SAR',
  [`sales/${O}/posSettings`]: { maxDiscountPct: 5, serverOnly: true },
});
const { uid: C2 } = await owner.call('membersCreate', { name: 'منى', email: 'cashier2@test.com', password: 'secret6', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' });
await owner.call('membersCreate', { name: 'المدير', email: 'mgr@test.com', password: 'secret7', role: 'branchManager', branchId: 'b1' });
const c2 = client();
await signInWithEmailAndPassword(c2.auth, 'cashier2@test.com', 'secret6');
const mgr = client();
await signInWithEmailAndPassword(mgr.auth, 'mgr@test.com', 'secret7');
const SID = 'sess1';
const sell = async (id, extra = {}) => {
  await set(ref(c2.db, `sales/${O}/posQueue/${id}`), {
    sessionId: SID, registerId: 'R1', createdByUid: C2, method: 'cash', paid: 100,
    items: [{ productId: 'p2', quantity: 2, unitPrice: 0.01 }], clientTotal: 0.02, ...extra,
  });
  return waitFor(async () => {
    const v = (await get(ref(c2.db, `sales/${O}/posQueue/${id}`))).val();
    return v?.status === 'done' || v?.status === 'rejected' ? v : null;
  });
};
const myInvoice = async (id) => (await get(query(ref(c2.db, `sales/${O}/invoices`), orderByChild('createdByUid'), equalTo(C2)))).val()?.[id];

await t('م2: الكاشير يفتح جلسته بلا مجاميع', async () => {
  await update(ref(c2.db, `sales/${O}`), {
    [`posSessions/${SID}`]: { registerId: 'R1', branchId: 'b1', cashierUid: C2, cashierName: 'منى', openedAt: '2026-12-09T08:00:00.000', openingCash: 100 },
    'cashRegisters/R1/sessionOpen': true,
  });
});

await t('م2: البيع عبر الطابور بسعر القاعدة لا سعر المتصفح، والمخزون ينقص', async () => {
  const r = await sell('q1');
  if (r.status !== 'done' || r.total !== 46) throw new Error(JSON.stringify(r));
  const inv = await myInvoice('q1');
  if (inv?.items?.[0]?.unitPrice !== 20 || inv.createdByUid !== C2) throw new Error(JSON.stringify(inv));
  const q = (await get(ref(c2.db, `sales/${O}/products/p2/quantity`))).val();
  if (q !== 28) throw new Error(`الكمية ${q}`);
});

await t('م2: الكاشير لا يقرأ التكلفة ولا يكتب فاتورة أو كمية مباشرة', async () => {
  await fails(get(ref(c2.db, `sales/${O}/itemCosts/p2`)));
  await fails(get(ref(c2.db, `sales/${O}/posCosts/q1`)));
  await fails(set(ref(c2.db, `sales/${O}/invoices/x1`), { number: '1', createdByUid: C2, cashRegisterId: 'R1', ownerUid: O }));
  await fails(set(ref(c2.db, `sales/${O}/products/p2/quantity`), 0));
  await fails(set(ref(c2.db, `sales/${O}/posSessions/${SID}/running/cash`), 0));
});

await t('م2: غريب لا يضع طلب بيع في منشأة غيره', () =>
  fails(set(ref(stranger.db, `sales/${O}/posQueue/z1`), { sessionId: SID, registerId: 'R1', createdByUid: stranger.auth.currentUser.uid, items: [{ productId: 'p2', quantity: 1 }] })));

await t('م2: خصم فوق الحد بلا موافقة يُسجَّل بالحد فقط', async () => {
  const r = await sell('q2', { discount: 20 });
  if (r.total !== 44 || !(r.flags?.discountOverLimit > 0)) throw new Error(JSON.stringify(r));
});

await t('م2: خصم بموافقة المدير (لا يوافق الكاشير لنفسه)', async () => {
  await set(ref(c2.db, `sales/${O}/approvals/a1`), { type: 'discount', amount: 20, requestedBy: C2, status: 'pending', branchId: 'b1', registerId: 'R1' });
  await fails(c2.call('posDecide', { ownerUid: O, approvalId: 'a1', approve: true }));
  await mgr.call('posDecide', { ownerUid: O, approvalId: 'a1', approve: true });
  const r = await sell('q3', { discount: 20, approvalId: 'a1' });
  if (r.total !== 26) throw new Error(JSON.stringify(r));
});

await t('م2: المرتجع بموافقة، ولا يتجاوز المباع', async () => {
  await fails(c2.call('posReturn', { ownerUid: O, invoiceId: 'q1', sessionId: SID, items: [{ productId: 'p2', quantity: 1 }] }));
  await set(ref(c2.db, `sales/${O}/approvals/a2`), { type: 'return', amount: 23, invoiceId: 'q1', requestedBy: C2, status: 'pending', branchId: 'b1', registerId: 'R1' });
  await mgr.call('posDecide', { ownerUid: O, approvalId: 'a2', approve: true });
  const r = await c2.call('posReturn', { ownerUid: O, invoiceId: 'q1', sessionId: SID, items: [{ productId: 'p2', quantity: 1 }], method: 'cash', approvalId: 'a2' });
  if (r.amount !== 23) throw new Error(JSON.stringify(r));
  await fails(mgr.call('posReturn', { ownerUid: O, invoiceId: 'q1', sessionId: SID, items: [{ productId: 'p2', quantity: 2 }] }));
});

await t('م2: الإغلاق من الخادم يحسب العجز ويرحّل قيداً متوازناً فيه تكلفة البضاعة', async () => {
  const r = await c2.call('posClose', { ownerUid: O, sessionId: SID, countedCash: 190 });
  // المتوقع 100 + 46 + 44 + 26 − 23 = 193
  if (r.totals.expectedCash !== 193 || r.totals.overShort !== -3 || !r.posting.ok) throw new Error(JSON.stringify(r));
  const posting = (await get(ref(owner.db, `users/${O}/erp/posPostings/${SID}`))).val();
  const ops = await Promise.all(posting.opIds.map(async (id) => (await get(ref(owner.db, `users/${O}/operations/${id}`))).val()));
  const sum = ops.reduce((a, o) => a + o.amount, 0);
  const cogs = ops.find((o) => o.statement.startsWith('تكلفة'))?.amount;
  if (Math.abs(sum) > 0.001 || cogs !== 60) throw new Error(JSON.stringify({ sum, cogs, ops }));
  await fails(c2.call('posClose', { ownerUid: O, sessionId: SID, countedCash: 193 }));
});

// ───────── المرحلة 3: تفويض إدارة الفريق ─────────
await t('م3: مدير الفرع المفوَّض يضيف كاشيراً لفرعه ويقرأ الفريق، ولا يتجاوز حدوده', async () => {
  const mgrUid = mgr.auth.currentUser.uid;
  await fails(mgr.call('membersCreate', { name: 'ك', email: 'c3@test.com', password: 'secret8', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' }));
  await owner.call('membersUpdate', { uid: mgrUid, manageTeam: true });
  const { uid } = await mgr.call('membersCreate', { name: 'ك', email: 'c3@test.com', password: 'secret8', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' });
  const team = (await get(query(ref(mgr.db, 'memberships'), orderByChild('ownerUid'), equalTo(O)))).val() || {};
  if (!team[uid] || team[uid].ownerUid !== O) throw new Error(JSON.stringify(Object.keys(team)));
  await fails(mgr.call('membersCreate', { name: 'م', email: 'acc3@test.com', password: 'secret8', role: 'accountant' }));
  await fails(mgr.call('membersUpdate', { uid, manageTeam: true }));
  await fails(mgr.call('membersUpdate', { uid: mgrUid, role: 'financialManager' }));
  await owner.call('membersUpdate', { uid: mgrUid, manageTeam: false });
  await fails(mgr.call('membersRemove', { uid }));
});

const report = results.join('\n');
console.log(report);
writeFileSync(new URL('./results.txt', import.meta.url), report + '\n');
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
