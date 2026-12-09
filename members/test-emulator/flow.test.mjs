// اختبار المسار الكامل على المحاكي (Auth + Database + Functions):
//   cd members && npm run build && npm run test:emulator
// طلبات حقيقية بحسابات حقيقية على المحاكي: المالك يضيف كاشيراً، الكاشير يبيع، المالك يحذفه فيفقد الوصول فوراً.
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { connectDatabaseEmulator, get, getDatabase, ref, set, update, query, orderByChild, equalTo } from 'firebase/database';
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

const report = results.join('\n');
console.log(report);
writeFileSync(new URL('./results.txt', import.meta.url), report + '\n');
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
