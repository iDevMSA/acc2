// نقطة البيع من الخادم — المرحلة 2 من خطة أمن منصتي.
//
// الكاشير لا يكتب الفاتورة ولا المخزون ولا مجاميع الجلسة. يكتب "طلب بيع" في sales/{owner}/posQueue/{id}
// (يعمل بدون اتصال ويُرسل عند عودة الشبكة)، والخادم:
//   - يأخذ هوية البائع من رمز الدخول لا من الطلب
//   - يسعّر من المنتجات (سعر الفرع) لا من المتصفح، ويقيّد الخصم بحد المالك أو بموافقة مدير
//   - يرقّم الفاتورة وينقص المخزون ويضيف إلى مجاميع الجلسة ويحفظ التكلفة في عقدة لا يقرؤها الكاشير
// والإغلاق والمرتجع والموافقة دوال يستدعيها المتصفح، والترحيل إلى القيود تلقائي عند الإغلاق.
import { Db, UserError } from './core';
import { cartTotals, makeInvoiceNumber, PosInvoiceItem } from './shared/pos';
import { Level, Perms, ROLES, TeamRole } from './shared/team';

/** قيمة تُضاف إلى الرقم الحالي في كتابة واحدة (ServerValue.increment في index.ts) */
export interface PosDb extends Db {
  inc(delta: number): unknown;
  /** معاملة ذرّية على عقدة: fn تعيد القيمة الجديدة أو undefined للتراجع */
  transaction<T>(path: string, fn: (cur: T | null) => T | undefined): Promise<{ committed: boolean; value: T | null }>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/** حد الخصم الافتراضي للكاشير إن لم يحدده المالك (نسبة من إجمالي الفاتورة) */
export const DEFAULT_MAX_DISCOUNT_PCT = 10;
export const MAX_ITEMS = 300;

/* ───────── من المنفّذ؟ ───────── */

export interface PosActor {
  uid: string;
  kind: 'owner' | 'member' | 'legacy';
  /** مستوى نقطة البيع: owner = edit */
  pos: Level;
  name: string;
  /** مدير الفرع وكاشيره: فرعه فقط */
  branchId: string | null;
  /** الكاشير: صندوقه فقط */
  cashRegisterId: string | null;
}

/** من يعمل في نقطة بيع المالك: المالك، أو عضو نشط، أو موظف قديم من الهاتف (ربط + سجل موظف) */
export const posActor = async (db: Db, ownerUid: string, uid: string): Promise<PosActor> => {
  if (!isId(ownerUid)) throw new UserError('invalid-argument', 'المنشأة غير محددة');
  if (uid === ownerUid) return { uid, kind: 'owner', pos: 'edit', name: 'المالك', branchId: null, cashRegisterId: null };
  const m = await db.get(`memberships/${uid}`);
  if (m) {
    if (m.ownerUid !== ownerUid || m.active !== true || m.removedAt) throw new UserError('permission-denied', 'لست عضواً نشطاً في هذه المنشأة');
    const perms = (m.perms || {}) as Perms;
    const pos = (perms.pos || 'none') as Level;
    if (pos === 'none') throw new UserError('permission-denied', 'ليست لديك صلاحية نقطة البيع');
    return { uid, kind: 'member', pos, name: str(m.name) || 'عضو', branchId: m.branchId || null, cashRegisterId: m.cashRegisterId || null };
  }
  const map = await db.get(`employeeOwnerMap/${uid}`);
  const emp = map === ownerUid ? await db.get(`sales/${ownerUid}/employees/${uid}`) : null;
  if (!emp || emp.active === false) throw new UserError('permission-denied', 'لست موظفاً في هذه المنشأة');
  // موظف الهاتف القديم: المدير يدير فرعه، والكاشير يبيع فقط
  const manager = emp.role === 'manager';
  return {
    uid,
    kind: 'legacy',
    pos: manager ? 'edit' : 'sell',
    name: str(emp.name) || 'موظف',
    branchId: emp.branchId || null,
    cashRegisterId: manager ? null : emp.cashRegisterId || null,
  };
};

const inBranch = (a: PosActor, branchId: string | null | undefined) => !a.branchId || a.branchId === branchId;
const inRegister = (a: PosActor, registerId: string) => !a.cashRegisterId || a.cashRegisterId === registerId;
/** يدير نقطة البيع (المالك، مدير الفرع في فرعه، أو من منحه المالك تعديل نقطة البيع) */
const manages = (a: PosActor, branchId: string | null | undefined) => a.pos === 'edit' && inBranch(a, branchId);

/* ───────── البيع ───────── */

export interface SaleRequest {
  sessionId?: unknown;
  registerId?: unknown;
  items?: unknown;
  discount?: unknown;
  method?: unknown;
  paid?: unknown;
  customerName?: unknown;
  customerPhone?: unknown;
  bankName?: unknown;
  approvalId?: unknown;
  clientAt?: unknown;
  clientTotal?: unknown;
}

const priceOf = (p: any, branchId: string) => {
  const bp = p?.branchPrices && typeof p.branchPrices === 'object' ? p.branchPrices[branchId] : undefined;
  return num(bp !== undefined && bp !== null ? bp : p?.sellPrice);
};

/** تكلفة الصنف: من itemCosts (لا يقرؤها الكاشير) وإلا من المنتج (بيانات الهاتف القديمة) */
const costOf = (costs: any, p: any) => num(costs?.cost ?? p?.costPrice);

/**
 * يعالج طلب بيع واحداً من الطابور. idempotent: يُعلَّم الطلب "processing" بمعاملة فلا يُعالج مرتين.
 * authUid من رمز دخول من كتب الطلب (context.auth) — لا يُقبل createdByUid من المتصفح.
 */
export const processSale = async (db: PosDb, ownerUid: string, queueId: string, authUid: string | null | undefined, req: SaleRequest, now = Date.now()) => {
  const qPath = `sales/${ownerUid}/posQueue/${queueId}`;
  const claim = await db.transaction<string>(`${qPath}/status`, (cur) => (cur ? undefined : 'processing'));
  if (!claim.committed) return { skipped: true as const };
  const reject = async (error: string) => {
    await db.update({ [`${qPath}/status`]: 'rejected', [`${qPath}/error`]: error, [`${qPath}/doneAt`]: now });
    return { rejected: error };
  };
  try {
    if (!authUid) return await reject('طلب بلا هوية');
    const actor = await posActor(db, ownerUid, authUid);

    const sessionId = isId(req.sessionId) ? req.sessionId : '';
    const registerId = isId(req.registerId) ? req.registerId : '';
    const reg = registerId ? await db.get(`sales/${ownerUid}/cashRegisters/${registerId}`) : null;
    if (!reg) return await reject('الصندوق غير موجود');
    if (!inRegister(actor, registerId) || !inBranch(actor, reg.branchId)) return await reject('هذا الصندوق ليس صندوقك');
    let session = sessionId ? await db.get(`sales/${ownerUid}/posSessions/${sessionId}`) : null;
    if (!session || session.registerId !== registerId) return await reject('الجلسة غير موجودة');
    if (session.cashierUid !== authUid && !manages(actor, reg.branchId)) return await reject('هذه ليست جلستك');
    // بيع وصل بعد إغلاق جلسته (كان بدون اتصال): يُضاف إلى جلسة الصندوق المفتوحة الآن إن وجدت، وإلا يُعلَّم للمراجعة
    let targetSession = sessionId;
    let late = false;
    if (session.closedAt) {
      late = true;
      const open = await db.get(`sales/${ownerUid}/registerOpenSession/${registerId}`);
      if (isId(open) && open !== sessionId) {
        const s2 = await db.get(`sales/${ownerUid}/posSessions/${open}`);
        if (s2 && !s2.closedAt) {
          targetSession = open;
          session = s2;
        }
      }
    }

    // البنود: الكمية من الطلب، والسعر والضريبة والاسم من المنتج
    const raw = Array.isArray(req.items) ? req.items : [];
    if (!raw.length) return await reject('السلة فارغة');
    if (raw.length > MAX_ITEMS) return await reject('بنود كثيرة جداً');
    const byProduct = new Map<string, number>();
    for (const it of raw) {
      const pid = (it as any)?.productId;
      const q = num((it as any)?.quantity);
      if (!isId(pid) || !(q > 0) || q > 1e6) return await reject('بند غير صالح');
      byProduct.set(pid, r6((byProduct.get(pid) || 0) + q));
    }
    const items: PosInvoiceItem[] = [];
    const costItems: Record<string, { qty: number; cost: number }> = {};
    let costTotal = 0;
    for (const [pid, q] of byProduct) {
      const p = await db.get(`sales/${ownerUid}/products/${pid}`);
      if (!p) return await reject('منتج غير موجود في السلة');
      const c = costOf(await db.get(`sales/${ownerUid}/itemCosts/${pid}`), p);
      items.push({ productId: pid, productName: str(p.name, 120), quantity: q, unitPrice: priceOf(p, reg.branchId), vatRate: num(p.vatRate), barcode: p.barcode || null });
      costItems[pid] = { qty: q, cost: c };
      costTotal += q * c;
    }

    // الخصم: حد المالك للكاشير، أو موافقة مدير، والمدير والمالك بلا حد
    const gross = cartTotals(items, 0).total;
    const wanted = Math.min(Math.max(num(req.discount), 0), gross);
    const settings = (await db.get(`sales/${ownerUid}/posSettings`)) || {};
    const pct = settings.maxDiscountPct === undefined || settings.maxDiscountPct === null ? DEFAULT_MAX_DISCOUNT_PCT : num(settings.maxDiscountPct);
    let allowed = wanted;
    let approvalUsed: string | null = null;
    const flags: Record<string, unknown> = {};
    if (actor.pos !== 'edit' && wanted > r2((gross * pct) / 100) + 1e-9) {
      const aid = isId(req.approvalId) ? req.approvalId : '';
      const ap = aid ? await db.get(`sales/${ownerUid}/approvals/${aid}`) : null;
      if (ap && ap.type === 'discount' && ap.status === 'approved' && ap.requestedBy === authUid && !ap.usedBy && num(ap.amount) + 1e-9 >= wanted) {
        approvalUsed = aid;
      } else {
        // البيع تم فعلاً (ربما بدون اتصال): نسجّل الخصم المسموح فقط، فيظهر الفرق عجزاً على الكاشير عند الإغلاق
        allowed = r2((gross * pct) / 100);
        flags.discountOverLimit = r2(wanted - allowed);
      }
    }
    const t = cartTotals(items, allowed);
    const method = req.method === 'card' || req.method === 'transfer' ? req.method : 'cash';
    const paid = method === 'cash' ? num(req.paid) : t.rounded;
    if (method === 'cash' && paid + 1e-9 < t.rounded) flags.underpaid = r2(t.rounded - paid);
    const clientTotal = num(req.clientTotal);
    if (req.clientTotal !== undefined && Math.abs(clientTotal - t.rounded) > 0.009) flags.clientTotal = clientTotal;
    if (late) flags.lateForSession = sessionId;

    // الرقم التسلسلي بمعاملة: لا رقمان متشابهان حتى مع صناديق كثيرة
    const seq = await db.transaction<number>(`sales/${ownerUid}/invoiceSequence`, (cur) => num(cur) + 1);
    const number = makeInvoiceNumber(num(seq.value), registerId, reg.branchId || '', new Date(now));
    const clientAt = typeof req.clientAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(req.clientAt) ? req.clientAt.slice(0, 30) : new Date(now).toISOString();

    const S = `sales/${ownerUid}/posSessions/${targetSession}/${late && targetSession === sessionId ? 'late' : 'running'}`;
    const u: Record<string, unknown> = {
      // نفس Invoice.toJson في الهاتف + حقول الخادم
      [`sales/${ownerUid}/invoices/${queueId}`]: {
        number,
        cashRegisterId: registerId,
        branchId: reg.branchId || '',
        ownerUid,
        createdByUid: authUid,
        items,
        paymentMethod: method,
        status: 'closed',
        amountPaid: paid,
        discount: allowed,
        customerPhone: str(req.customerPhone, 30) || null,
        customerName: str(req.customerName, 80) || null,
        bankName: str(req.bankName, 80) || null,
        transferAccountName: null,
        createdAt: clientAt,
        createdByName: actor.name,
        sessionId: targetSession,
        source: 'server',
        processedAt: now,
        ...(Object.keys(flags).length ? { flags } : {}),
      },
      [`sales/${ownerUid}/posCosts/${queueId}`]: { items: costItems, total: r2(costTotal), sessionId: targetSession },
      [`${S}/count`]: db.inc(1),
      [`${S}/${method}`]: db.inc(t.rounded),
      [`${S}/total`]: db.inc(t.rounded),
      [`${S}/vat`]: db.inc(r2(t.vat)),
      [`${S}/discount`]: db.inc(allowed),
      // التكلفة في عقدة لا يقرؤها الكاشير (الجلسة يقرؤها صاحبها)
      [`sales/${ownerUid}/posSessionCosts/${targetSession}/cost`]: db.inc(r2(costTotal)),
      [`${qPath}/status`]: 'done',
      [`${qPath}/invoiceId`]: queueId,
      [`${qPath}/number`]: number,
      [`${qPath}/total`]: t.rounded,
      [`${qPath}/doneAt`]: now,
    };
    if (Object.keys(flags).length) u[`${qPath}/flags`] = flags;
    for (const [pid, q] of byProduct) u[`sales/${ownerUid}/products/${pid}/quantity`] = db.inc(-q);
    if (approvalUsed) {
      u[`sales/${ownerUid}/approvals/${approvalUsed}/usedBy`] = queueId;
      u[`sales/${ownerUid}/approvals/${approvalUsed}/usedAt`] = now;
    }
    await db.update(u);
    return { invoiceId: queueId, number, total: t.rounded, flags };
  } catch (e: any) {
    if (e instanceof UserError) return reject(e.message);
    // خطأ عابر: نعيد الطلب لينتظر إعادة المحاولة بدل أن يضيع البيع
    await db.update({ [`${qPath}/status`]: null }).catch(() => undefined);
    throw e;
  }
};

/* ───────── فتح الجلسة وإغلاقها ───────── */

/** يحفظ الجلسة المفتوحة لكل صندوق (يحتاجها البيع المتأخر). يُستدعى من مشغّل إنشاء الجلسة */
export const onSessionOpened = async (db: PosDb, ownerUid: string, sessionId: string, s: any) => {
  if (!s || s.closedAt || !isId(s.registerId)) return;
  await db.update({ [`sales/${ownerUid}/registerOpenSession/${s.registerId}`]: sessionId });
};

export interface CloseInput {
  ownerUid?: unknown;
  sessionId?: unknown;
  countedCash?: unknown;
  note?: unknown;
  /** عدّ الدرج بالفئات: { "100": 3, "0.5": 4 } — إن أُرسل فالمعدود = مجموعه */
  cashCount?: unknown;
}

/** يتحقق من عدّ الفئات ويعيده مع مجموعه، أو null إن لم يُرسل */
export const parseCashCount = (v: unknown): { count: Record<string, number>; total: number } | null => {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new UserError('invalid-argument', 'عدّ الفئات غير صالح');
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > 30) throw new UserError('invalid-argument', 'فئات أكثر من اللازم');
  const count: Record<string, number> = {};
  let total = 0;
  for (const [k, c] of entries) {
    const face = Number(k);
    const n = Number(c);
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(k) || !(face > 0) || !Number.isInteger(n) || n < 0 || n > 1e6)
      throw new UserError('invalid-argument', 'عدّ الفئات غير صالح');
    if (!n) continue;
    // مفاتيح RTDB لا تقبل النقطة
    count[k.replace('.', '_')] = n;
    total += face * n;
  }
  return { count, total: r2(total) };
};

/** المتوقع في الدرج = الافتتاحي + النقد المبيع − النقد المسترد. الفرق = المعدود − المتوقع (موجب زيادة، سالب عجز) */
export const expectedCash = (s: any) => r2(num(s?.openingCash) + num(s?.running?.cash) - num(s?.running?.refundCash));

export const closeSession = async (db: PosDb, callerUid: string, input: CloseInput, now = Date.now()) => {
  const ownerUid = str(input.ownerUid, 64);
  const actor = await posActor(db, ownerUid, callerUid);
  const sessionId = isId(input.sessionId) ? input.sessionId : '';
  const P = `sales/${ownerUid}/posSessions/${sessionId}`;
  const s = sessionId ? await db.get(P) : null;
  if (!s) throw new UserError('not-found', 'الجلسة غير موجودة');
  const reg = (await db.get(`sales/${ownerUid}/cashRegisters/${s.registerId}`)) || {};
  if (s.cashierUid !== callerUid && !manages(actor, reg.branchId)) throw new UserError('permission-denied', 'لا يغلق الجلسة إلا صاحبها أو مدير الفرع');
  const cc = parseCashCount(input.cashCount);
  const counted = cc ? cc.total : num(input.countedCash);
  if (!(counted >= 0) || counted > 1e10) throw new UserError('invalid-argument', 'أدخل النقدية المعدودة');
  // لا إغلاق وفي الطابور بيع لم يُعالج بعد لهذه الجلسة
  const pending = await db.get(`sales/${ownerUid}/posQueuePending/${sessionId}`);
  if (num(pending) > 0) throw new UserError('failed-precondition', `بانتظار معالجة ${num(pending)} عملية بيع — حاول بعد لحظات`);
  const closed = await db.transaction<number>(`${P}/closedAtMs`, (cur) => (cur ? undefined : now));
  if (!closed.committed) throw new UserError('failed-precondition', 'الجلسة مغلقة بالفعل');

  const fresh = (await db.get(P)) || s;
  const r = fresh.running || {};
  const expected = expectedCash(fresh);
  const overShort = r2(counted - expected);
  const totals = {
    count: num(r.count),
    cash: num(r.cash),
    card: num(r.card),
    transfer: num(r.transfer),
    total: num(r.total),
    vat: r2(num(r.vat)),
    discount: r2(num(r.discount)),
    refundCount: num(r.refundCount),
    refundCash: r2(num(r.refundCash)),
    refundNonCash: r2(num(r.refundNonCash)),
    expectedCash: expected,
    overShort,
  };
  const iso = new Date(now).toISOString();
  const u: Record<string, unknown> = {
    [`${P}/closedAt`]: iso,
    [`${P}/countedCash`]: counted,
    [`${P}/note`]: str(input.note, 300),
    [`${P}/cashCount`]: cc ? cc.count : null,
    [`${P}/totals`]: totals,
    [`${P}/closedByUid`]: callerUid,
    [`sales/${ownerUid}/cashRegisters/${s.registerId}/sessionOpen`]: false,
  };
  const open = await db.get(`sales/${ownerUid}/registerOpenSession/${s.registerId}`);
  if (open === sessionId) u[`sales/${ownerUid}/registerOpenSession/${s.registerId}`] = null;
  await db.update(u);

  // الترحيل التلقائي: إن تعذّر (عملة مختلفة، فترة مقفلة، حد الخطة المجانية) يبقى زر "ترحيل" للمالك مع السبب
  let posting: { ok: boolean; error?: string } = { ok: true };
  try {
    await postSession(db, ownerUid, sessionId, now);
  } catch (e: any) {
    posting = { ok: false, error: e instanceof UserError ? e.message : 'تعذّر الترحيل' };
    await db.update({ [`${P}/postError`]: posting.error });
    if (!(e instanceof UserError)) throw e;
  }
  return { totals, posting };
};

/* ───────── الترحيل إلى القيود ───────── */

const CHART = new Set(['asset', 'liability', 'equity', 'revenue', 'expense']);

/** معرّف الحساب كالتطبيق: 0001، 0002 ... */
const nextAccountId = (ids: string[]) => String(ids.reduce((m, id) => Math.max(m, parseInt(id, 10) || 0), 0) + 1).padStart(4, '0');

/** تاريخ ISO محلي بلا منطقة (كما يكتبه الهاتف) — بتوقيت المنشأة التقريبي: UTC+3 افتراضاً */
const localIso = (ms: number, offsetMin = 180) => new Date(ms + offsetMin * 60000).toISOString().replace('Z', '');

export const postSession = async (db: PosDb, ownerUid: string, sessionId: string, now = Date.now()) => {
  const U = `users/${ownerUid}`;
  if (await db.get(`${U}/erp/posPostings/${sessionId}`)) throw new UserError('already-exists', 'هذه الجلسة مرحّلة بالفعل');
  const s = await db.get(`sales/${ownerUid}/posSessions/${sessionId}`);
  if (!s?.closedAt || !s.totals) throw new UserError('failed-precondition', 'أغلق الجلسة أولاً');
  const t = s.totals;
  const settings = (await db.get(`${U}/erp/settings`)) || {};
  const salesCurrency = await db.get(`sales/${ownerUid}/settings/currency`);
  const main = settings.mainCurrency || salesCurrency || 'USD';
  if (salesCurrency && salesCurrency !== main)
    throw new UserError('failed-precondition', `عملة نقطة البيع (${salesCurrency}) تختلف عن العملة الرئيسية (${main}) — وحّدهما من الإعدادات ثم رحّل`);

  // المبالغ (موجب = مدين)
  const refunds = r2(num(t.refundCash) + num(t.refundNonCash));
  const cashIn = r2(num(t.cash) - num(t.refundCash) + num(t.overShort));
  const bankIn = r2(num(t.card) + num(t.transfer) - num(t.refundNonCash));
  const vatNet = r2(num(t.vat) - num(s.running?.refundVat));
  const salesNet = r2(num(t.total) - num(t.vat)); // المبيعات بلا ضريبة وبعد الخصم
  const returnsNet = r2(refunds - num(s.running?.refundVat));
  const sc = (await db.get(`sales/${ownerUid}/posSessionCosts/${sessionId}`)) || {};
  const cost = r2(num(sc.cost) - num(sc.refundCost));
  const overShort = r2(num(t.overShort));
  if (!(num(t.total) > 0) && !refunds && !overShort) {
    await db.update({ [`${U}/erp/posPostings/${sessionId}`]: { opIds: [], total: 0, postedAt: localIso(now), by: 'server', empty: true } });
    return { opIds: [] as string[] };
  }

  const closed = settings.closedUntil;
  const date = localIso(Date.parse(s.closedAt) || now);
  if (closed && date.slice(0, 10) <= closed) throw new UserError('failed-precondition', `الفترة مُقفلة حتى ${closed} — رحّل يدوياً بتاريخ لاحق`);

  // الحسابات: من الإعدادات، أو بالاسم، أو تُنشأ (حسابات نظام لا تُحسب في الحد المجاني)
  const accounts = ((await db.get(`${U}/accounts`)) || {}) as Record<string, any>;
  const meta = ((await db.get(`${U}/erp/accountMeta`)) || {}) as Record<string, any>;
  const ids = Object.keys(accounts);
  const u: Record<string, unknown> = {};
  const account = (key: string, name: string, category: string) => {
    const cur = settings[key];
    if (cur && accounts[cur]) return cur as string;
    const found = Object.entries(accounts).find(([, a]) => String(a?.name || '').trim() === name);
    const id = found ? found[0] : nextAccountId(ids);
    if (!found) {
      ids.push(id);
      accounts[id] = { name };
      u[`${U}/accounts/${id}`] = {
        id,
        name,
        phone: '',
        address: '',
        type: 'other',
        createdAt: date,
        code: '',
        category: CHART.has(category) ? category : 'other',
        allowClientLogin: false,
        clientPhone: '',
        clientEmail: '',
        clientUid: '',
        groupId: '',
        entityType: '',
      };
      u[`${U}/erp/accountMeta/${id}/system`] = true;
      u[`${U}/erp/accountMeta/${id}/role`] = 'general';
    }
    u[`${U}/erp/settings/${key}`] = id;
    return id;
  };
  const label = `جلسة ${s.cashierName || ''} ${String(s.closedAt).slice(0, 10)}`.trim();
  const lines: Array<[string, number, string]> = [];
  if (cashIn) lines.push([account('posCashAccountId', 'صندوق نقطة البيع', 'asset'), cashIn, `مقبوضات نقطة البيع نقداً — ${label}`]);
  if (bankIn) lines.push([account('posBankAccountId', 'البنك — مقبوضات الشبكة والتحويل', 'asset'), bankIn, `مقبوضات الشبكة والتحويل — ${label}`]);
  if (salesNet) lines.push([account('salesAccountId', 'المبيعات', 'revenue'), -salesNet, `مبيعات نقطة البيع — ${label}`]);
  if (returnsNet) lines.push([account('salesReturnsAccountId', 'مردودات المبيعات', 'revenue'), returnsNet, `مرتجعات نقطة البيع — ${label}`]);
  if (vatNet) lines.push([account('vatAccountId', 'ضريبة القيمة المضافة', 'liability'), -vatNet, `ضريبة مبيعات نقطة البيع — ${label}`]);
  if (overShort) lines.push([account('posOverShortAccountId', 'فروقات الصندوق (عجز وزيادة)', 'expense'), -overShort, `${overShort < 0 ? 'عجز' : 'زيادة'} الصندوق — ${label}`]);
  if (cost) {
    lines.push([account('cogsAccountId', 'تكلفة البضاعة المباعة', 'expense'), cost, `تكلفة مبيعات نقطة البيع — ${label}`]);
    lines.push([account('posInventoryAccountId', 'مخزون نقطة البيع', 'asset'), -cost, `صرف مخزون نقطة البيع — ${label}`]);
  }
  const sum = r2(lines.reduce((a, [, v]) => a + v, 0));
  if (Math.abs(sum) > 0.01) throw new Error(`قيد غير متوازن ${sum}`);
  for (const [id] of lines) if (meta[id]?.frozen) throw new UserError('failed-precondition', `الحساب "${accounts[id]?.name || id}" مجمّد`);

  // حد الخطة المجانية (نفس قاعدة operations)
  const billing = await db.get(`billing/${ownerUid}`);
  const paid = num(billing?.paidUntil) > now;
  if (!paid) {
    const used = num(await db.get(`usage/${ownerUid}/operations`));
    if (used + lines.length > 100) throw new UserError('failed-precondition', 'وصلت حد القيود في الخطة المجانية — اشترك ثم رحّل');
  }

  let ms = now;
  const opIds: string[] = [];
  for (const [accountId, amount, statement] of lines) {
    const id = `${ms++}_${accountId}`;
    opIds.push(id);
    u[`${U}/operations/${id}`] = {
      id,
      accountId,
      amount: r6(amount),
      exchangeRate: 1,
      currency: main,
      amountUSD: r6(amount),
      statement,
      date,
      createdAt: new Date(now).toISOString(),
      createdByUid: 'server:pos',
      createdByName: 'نقطة البيع (ترحيل تلقائي)',
      // بُعد الفرع والصندوق لتقارير الفروع (حقول إضافية يتجاهلها تطبيق الهاتف)
      branchId: s.branchId || '',
      cashRegisterId: s.registerId || '',
      posSessionId: sessionId,
      updatedByName: '',
      updatedByUid: '',
    };
  }
  u[`${U}/erp/posPostings/${sessionId}`] = { opIds, total: num(t.total), vat: vatNet, cost, overShort, refunds, postedAt: localIso(now), by: 'server' };
  await db.update(u);
  return { opIds };
};

/** ترحيل يدوي (إعادة محاولة) للمالك أو من له تعديل نقطة البيع أو الحسابات */
export const postSessionCall = async (db: PosDb, callerUid: string, input: { ownerUid?: unknown; sessionId?: unknown }, now = Date.now()) => {
  const ownerUid = str(input.ownerUid, 64);
  if (callerUid !== ownerUid) {
    const m = await db.get(`memberships/${callerUid}`);
    const ok = m && m.ownerUid === ownerUid && m.active === true && (m.perms?.pos === 'edit' || m.perms?.accounts === 'edit');
    if (!ok) throw new UserError('permission-denied', 'الترحيل للمالك أو المحاسب أو مدير نقطة البيع');
  }
  const sessionId = isId(input.sessionId) ? input.sessionId : '';
  const r = await postSession(db, ownerUid, sessionId, now);
  await db.update({ [`sales/${ownerUid}/posSessions/${sessionId}/postError`]: null });
  return r;
};

/* ───────── الموافقات ───────── */

/** مراجعة المشرف لجلسة مغلقة: المالك أو مدير الفرع (وليس صاحب الجلسة) يعلّمها مراجَعة مع ملاحظة */
export const reviewSession = async (db: PosDb, callerUid: string, input: { ownerUid?: unknown; sessionId?: unknown; note?: unknown }, now = Date.now()) => {
  const ownerUid = str(input.ownerUid, 64);
  const actor = await posActor(db, ownerUid, callerUid);
  const sessionId = isId(input.sessionId) ? input.sessionId : '';
  const P = `sales/${ownerUid}/posSessions/${sessionId}`;
  const s = sessionId ? await db.get(P) : null;
  if (!s) throw new UserError('not-found', 'الجلسة غير موجودة');
  if (!s.closedAt) throw new UserError('failed-precondition', 'الجلسة لم تُغلق بعد');
  const reg = (await db.get(`sales/${ownerUid}/cashRegisters/${s.registerId}`)) || {};
  if (!manages(actor, reg.branchId || s.branchId)) throw new UserError('permission-denied', 'المراجعة للمالك أو مدير الفرع');
  if (s.cashierUid === callerUid && callerUid !== ownerUid) throw new UserError('permission-denied', 'لا يراجع أحد جلسته');
  const review = { byUid: callerUid, byName: actor.name, at: now, note: str(input.note, 300) };
  await db.update({ [`${P}/review`]: review });
  return review;
};

export const decideApproval = async (db: PosDb, callerUid: string, input: { ownerUid?: unknown; approvalId?: unknown; approve?: unknown; note?: unknown }, now = Date.now()) => {
  const ownerUid = str(input.ownerUid, 64);
  const actor = await posActor(db, ownerUid, callerUid);
  const id = isId(input.approvalId) ? input.approvalId : '';
  const P = `sales/${ownerUid}/approvals/${id}`;
  const ap = id ? await db.get(P) : null;
  if (!ap) throw new UserError('not-found', 'الطلب غير موجود');
  if (ap.requestedBy === callerUid) throw new UserError('permission-denied', 'لا توافق على طلبك بنفسك');
  if (!manages(actor, ap.branchId)) throw new UserError('permission-denied', 'الموافقة للمالك أو مدير الفرع');
  const res = await db.transaction<string>(`${P}/status`, (cur) => (cur === 'pending' ? (input.approve === true ? 'approved' : 'rejected') : undefined));
  if (!res.committed) throw new UserError('failed-precondition', 'تم البت في هذا الطلب');
  await db.update({ [`${P}/decidedBy`]: callerUid, [`${P}/decidedName`]: actor.name, [`${P}/decidedAt`]: now, [`${P}/decisionNote`]: str(input.note, 200) });
  return { status: res.value };
};

/* ───────── المرتجع ───────── */

export interface ReturnInput {
  ownerUid?: unknown;
  invoiceId?: unknown;
  sessionId?: unknown;
  items?: unknown;
  method?: unknown;
  approvalId?: unknown;
  reason?: unknown;
}

export const processReturn = async (db: PosDb, callerUid: string, input: ReturnInput, now = Date.now()) => {
  const ownerUid = str(input.ownerUid, 64);
  const actor = await posActor(db, ownerUid, callerUid);
  const invoiceId = isId(input.invoiceId) ? input.invoiceId : '';
  const inv = invoiceId ? await db.get(`sales/${ownerUid}/invoices/${invoiceId}`) : null;
  if (!inv) throw new UserError('not-found', 'الفاتورة غير موجودة');
  if (inv.status === 'cancelled') throw new UserError('failed-precondition', 'الفاتورة ملغاة');
  if (!inBranch(actor, inv.branchId)) throw new UserError('permission-denied', 'الفاتورة من فرع آخر');

  // الكاشير يحتاج موافقة مدير على هذا المرتجع، والمدير والمالك لا
  let approvalId: string | null = null;
  if (actor.pos !== 'edit') {
    const aid = isId(input.approvalId) ? input.approvalId : '';
    const ap = aid ? await db.get(`sales/${ownerUid}/approvals/${aid}`) : null;
    if (!ap || ap.type !== 'return' || ap.status !== 'approved' || ap.requestedBy !== callerUid || ap.usedBy || ap.invoiceId !== invoiceId)
      throw new UserError('permission-denied', 'المرتجع يحتاج موافقة المدير');
    approvalId = aid;
  }

  // الجلسة التي يخرج منها المبلغ: جلسة المنفّذ المفتوحة
  const sessionId = isId(input.sessionId) ? input.sessionId : '';
  const S = `sales/${ownerUid}/posSessions/${sessionId}`;
  const session = sessionId ? await db.get(S) : null;
  if (!session || session.closedAt) throw new UserError('failed-precondition', 'افتح جلسة صندوق أولاً');
  if (session.cashierUid !== callerUid) throw new UserError('permission-denied', 'هذه ليست جلستك');

  // الكميات: لا تتجاوز المباع ناقص ما أُرجع من قبل (معاملة على سجل المرتجع للفاتورة)
  const sold = new Map<string, { q: number; price: number; vat: number; name: string }>();
  for (const it of (Array.isArray(inv.items) ? inv.items : Object.values(inv.items || {})) as any[]) {
    const prev = sold.get(it.productId);
    sold.set(it.productId, { q: (prev?.q || 0) + num(it.quantity), price: num(it.unitPrice), vat: num(it.vatRate), name: str(it.productName) });
  }
  const want = new Map<string, number>();
  for (const it of Array.isArray(input.items) ? input.items : []) {
    const pid = (it as any)?.productId;
    const q = num((it as any)?.quantity);
    if (!isId(pid) || !(q > 0) || !sold.has(pid)) throw new UserError('invalid-argument', 'بند مرتجع غير صالح');
    want.set(pid, r6((want.get(pid) || 0) + q));
  }
  if (!want.size) throw new UserError('invalid-argument', 'اختر بنود المرتجع');
  let over = '';
  const tx = await db.transaction<Record<string, number>>(`sales/${ownerUid}/returnedQty/${invoiceId}`, (cur) => {
    const next = { ...(cur || {}) };
    for (const [pid, q] of want) {
      if (num(next[pid]) + q > sold.get(pid)!.q + 1e-9) {
        over = sold.get(pid)!.name;
        return undefined;
      }
      next[pid] = r6(num(next[pid]) + q);
    }
    return next;
  });
  if (!tx.committed) throw new UserError('failed-precondition', `الكمية المرتجعة من "${over}" أكبر من المتبقي في الفاتورة`);

  // المبلغ بنفس أسعار الفاتورة وبنسبة خصمها
  const allItems = [...sold.entries()].map(([productId, v]) => ({ productId, productName: v.name, quantity: v.q, unitPrice: v.price, vatRate: v.vat }));
  const before = cartTotals(allItems, 0).total;
  const factor = before > 0 ? Math.max(0, (before - num(inv.discount)) / before) : 1;
  const costs = (await db.get(`sales/${ownerUid}/posCosts/${invoiceId}/items`)) || {};
  let amount = 0;
  let vat = 0;
  let cost = 0;
  const items: any[] = [];
  for (const [pid, q] of want) {
    const v = sold.get(pid)!;
    const line = q * v.price;
    amount += (line + (line * v.vat) / 100) * factor;
    vat += ((line * v.vat) / 100) * factor;
    const c = costs[pid] ? num(costs[pid].cost) : costOf(await db.get(`sales/${ownerUid}/itemCosts/${pid}`), await db.get(`sales/${ownerUid}/products/${pid}`));
    cost += q * c;
    items.push({ productId: pid, productName: v.name, quantity: q, unitPrice: v.price, vatRate: v.vat });
  }
  amount = r2(amount);
  vat = r2(vat);
  cost = r2(cost);
  const method = input.method === 'card' || input.method === 'transfer' ? input.method : 'cash';
  const id = db.newKey(`sales/${ownerUid}/returns`);
  const R = `${S}/running`;
  const u: Record<string, unknown> = {
    [`sales/${ownerUid}/returns/${id}`]: {
      invoiceId,
      invoiceNumber: inv.number || '',
      branchId: inv.branchId || '',
      cashRegisterId: session.registerId,
      sessionId,
      items,
      amount,
      vat,
      method,
      reason: str(input.reason, 200),
      byUid: callerUid,
      byName: actor.name,
      approvalId,
      createdAt: new Date(now).toISOString(),
    },
    [`sales/${ownerUid}/posCosts/returns_${id}`]: { total: -cost, sessionId },
    [`${R}/refundCount`]: db.inc(1),
    [`${R}/${method === 'cash' ? 'refundCash' : 'refundNonCash'}`]: db.inc(amount),
    [`${R}/refundVat`]: db.inc(vat),
    [`sales/${ownerUid}/posSessionCosts/${sessionId}/refundCost`]: db.inc(cost),
  };
  for (const [pid, q] of want) u[`sales/${ownerUid}/products/${pid}/quantity`] = db.inc(q);
  if (approvalId) {
    u[`sales/${ownerUid}/approvals/${approvalId}/usedBy`] = id;
    u[`sales/${ownerUid}/approvals/${approvalId}/usedAt`] = now;
  }
  await db.update(u);
  return { returnId: id, amount };
};

/* ───────── عدّاد الطلبات المعلّقة لكل جلسة ───────── */

/** يُستدعى عند إنشاء طلب في الطابور وعند انتهائه: الإغلاق يرفض ما دام لجلسته طلب معلّق */
export const pendingDelta = (before: any, after: any) => {
  const open = (v: any) => !!v && v.status !== 'done' && v.status !== 'rejected';
  return (open(after) ? 1 : 0) - (open(before) ? 1 : 0);
};

/** الأدوار التي تشغّل صندوقاً — للتقارير */
export const POS_ROLES = (Object.keys(ROLES) as TeamRole[]).filter((r) => ROLES[r].pos);
