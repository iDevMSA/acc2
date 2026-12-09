// منطق العضوية والاشتراك والعدادات وسجل التعديلات — بلا Firebase مباشرة حتى يُختبر بقاعدة في الذاكرة.
// index.ts يربطه بـ firebase-admin ودوال Cloud Functions.
import { AREAS, areaOfWrite, isTeamRole, operatesRegister, Perms, ROLES, sanitizePerms, sanitizeTradeSide, TeamRole, TradeSide } from './shared/team';

export interface Db {
  get(path: string): Promise<any>;
  /** كتابة متعددة المسارات دفعة واحدة (null = حذف) */
  update(updates: Record<string, unknown>): Promise<void>;
  /** مفتاح جديد مرتب زمنياً مثل push() */
  newKey(path: string): string;
  /** زيادة أو إنقاص عدّاد بأمان مع الكتابات المتزامنة */
  add(path: string, delta: number): Promise<void>;
}

export interface AuthAdmin {
  createUser(u: { email: string; password: string; displayName: string }): Promise<string>;
  deleteUser(uid: string): Promise<void>;
  setDisabled(uid: string, disabled: boolean): Promise<void>;
  revokeTokens(uid: string): Promise<void>;
  setClaims(uid: string, claims: Record<string, unknown> | null): Promise<void>;
}

/** خطأ يُعرض للمستخدم كما هو (index.ts يحوّله إلى HttpsError) */
export class UserError extends Error {
  constructor(
    public code: 'invalid-argument' | 'permission-denied' | 'not-found' | 'already-exists' | 'failed-precondition',
    message: string,
  ) {
    super(message);
  }
}

export const ADMIN_UID = 'yDNRRh5Ua5TcgPZMA8WJHhHbR3g1';
export const FREE_MAX_ACCOUNTS = 15;
export const FREE_MAX_OPERATIONS = 100;
/** "للأبد" بالمللي ثانية: اشتراك مدى الحياة أو مدفوع بلا تاريخ انتهاء */
export const FOREVER = 9e15;

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const optStr = (v: unknown) => str(v) || null;

/* ───────────────────────── العضوية ───────────────────────── */

export interface MemberInput {
  name?: unknown;
  email?: unknown;
  password?: unknown;
  phone?: unknown;
  role?: unknown;
  perms?: unknown;
  branchId?: unknown;
  cashRegisterId?: unknown;
  tradeSide?: unknown;
  manageTeam?: unknown;
  active?: unknown;
}

export interface Membership {
  ownerUid: string;
  role: TeamRole;
  perms: Perms;
  name: string;
  email: string;
  phone: string | null;
  branchId: string | null;
  cashRegisterId: string | null;
  /** فواتير البيع فقط أو الشراء فقط (القواعد تفرضها). null = الاثنتان */
  tradeSide: TradeSide | null;
  /** مفوَّض بإدارة الفريق نيابة عن المالك، ضمن حدود صلاحياته وفرعه */
  manageTeam?: boolean;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  removedAt?: string | null;
  v: number;
}

/** المتصل يجب أن يكون مالك منشأة: ليس عضواً نشطاً عند أحد. لا أحد يدير فريقاً غير فريقه */
export const assertOwner = async (db: Db, callerUid: string) => {
  const m = await db.get(`memberships/${callerUid}`);
  if (m && m.active === true) throw new UserError('permission-denied', 'إدارة الفريق للمالك وحده');
  const legacy = await db.get(`employeeOwnerMap/${callerUid}`);
  if (typeof legacy === 'string' && legacy !== callerUid && (await db.get(`sales/${legacy}/employees/${callerUid}`)))
    throw new UserError('permission-denied', 'إدارة الفريق للمالك وحده');
};

const ownerActor = { name: 'المالك', role: 'owner' as string };

/** من يدير فريق المنشأة: المالك، أو عضو نشط فوّضه المالك (manageTeam) */
export const teamManager = async (db: Db, callerUid: string) => {
  const m = (await db.get(`memberships/${callerUid}`)) as Membership | null;
  if (m && m.active === true && !m.removedAt) {
    if (m.manageTeam !== true) throw new UserError('permission-denied', 'إدارة الفريق للمالك أو من فوّضه');
    return { ownerUid: m.ownerUid, delegate: m, actor: { name: m.name || 'عضو', role: m.role as string } };
  }
  await assertOwner(db, callerUid);
  return { ownerUid: callerUid, delegate: null as Membership | null, actor: ownerActor };
};

const RANK: Record<string, number> = { none: 0, sell: 0.5, view: 1, edit: 2 };

/**
 * المفوَّض لا يمنح أكثر مما يملك: كل قسم بمستوى لا يزيد على مستواه، وفي فرعه إن كان مقيّداً بفرع،
 * وبجهة تجارته إن كانت محددة، ولا يدير مفوَّضاً آخر ولا يمنح التفويض.
 */
export const assertWithin = (
  d: Membership | null,
  t: { role: TeamRole; perms: Perms; branchId: string | null; tradeSide: TradeSide | null; manageTeam?: boolean },
  msg = 'لا يمكنك منح صلاحيات أكبر من صلاحياتك',
) => {
  if (!d) return;
  if (t.manageTeam) throw new UserError('permission-denied', msg === 'لا يمكنك منح صلاحيات أكبر من صلاحياتك' ? 'تفويض إدارة الفريق يمنحه المالك وحده' : msg);
  for (const a of AREAS) if ((RANK[t.perms[a.id]] || 0) > (RANK[d.perms?.[a.id]] || 0)) throw new UserError('permission-denied', msg);
  if (d.branchId && t.branchId !== d.branchId) throw new UserError('permission-denied', msg === 'لا يمكنك منح صلاحيات أكبر من صلاحياتك' ? 'أنت مفوَّض لفرعك فقط' : msg);
  if (d.tradeSide && t.perms.trade !== 'none' && t.tradeSide !== d.tradeSide) throw new UserError('permission-denied', msg);
};

const needsBranch = (role: TeamRole) => role === 'branchManager' || role === 'cashier';

const validateScope = async (db: Db, ownerUid: string, role: TeamRole, branchId: string | null, cashRegisterId: string | null) => {
  if (needsBranch(role) && !branchId) throw new UserError('invalid-argument', 'اختر الفرع');
  if (role === 'cashier' && !cashRegisterId) throw new UserError('invalid-argument', 'اختر صندوق الكاشير');
  if (branchId && !(await db.get(`sales/${ownerUid}/branches/${branchId}`))) throw new UserError('not-found', 'الفرع غير موجود');
  if (cashRegisterId) {
    const reg = await db.get(`sales/${ownerUid}/cashRegisters/${cashRegisterId}`);
    if (!reg) throw new UserError('not-found', 'الصندوق غير موجود');
    if (branchId && reg.branchId && reg.branchId !== branchId) throw new UserError('invalid-argument', 'الصندوق ليس في هذا الفرع');
  }
};

/** سجل الموظف كما يقرؤه تطبيق الهاتف (لأدوار نقطة البيع فقط) */
export const posEmployee = (uid: string, m: Membership) =>
  operatesRegister(m.role, m.perms) && m.active
    ? {
        uid,
        name: m.name,
        email: m.email,
        role: m.role === 'branchManager' ? 'manager' : 'cashier',
        branchId: m.branchId,
        cashRegisterId: m.role === 'cashier' ? m.cashRegisterId : null,
        ownerUid: m.ownerUid,
        phone: m.phone,
      }
    : null;

/** كل ما يُكتب لعضو: العضوية، ومرآة الهاتف (لأدوار نقطة البيع)، وسجل الموظف */
const memberWrites = (uid: string, m: Membership) => {
  const pos = posEmployee(uid, m);
  return {
    [`memberships/${uid}`]: m,
    [`employeeOwnerMap/${uid}`]: pos ? m.ownerUid : null,
    [`sales/${m.ownerUid}/employees/${uid}`]: pos,
  };
};

export const auditEntry = (
  db: Db,
  ownerUid: string,
  e: { uid: string; name: string; role: string; area: string; action: string; changes?: { path: string; before?: string | null; after?: string | null }[] },
  now: number,
) => ({
  [`audit/${ownerUid}/${db.newKey(`audit/${ownerUid}`)}`]: { ...e, changes: e.changes || [], at: now, source: 'server' },
});


export const createMember = async (db: Db, auth: AuthAdmin, callerUid: string, input: MemberInput, now = Date.now()) => {
  const mgr = await teamManager(db, callerUid);
  const ownerUid = mgr.ownerUid;
  const role = input.role;
  if (!isTeamRole(role)) throw new UserError('invalid-argument', 'دور غير معروف');
  const name = str(input.name, 80);
  const email = str(input.email, 120).toLowerCase();
  const password = typeof input.password === 'string' ? input.password : '';
  if (!name) throw new UserError('invalid-argument', 'أدخل الاسم');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError('invalid-argument', 'أدخل إيميلاً صحيحاً');
  if (password.length < 6) throw new UserError('invalid-argument', 'كلمة المرور 6 أحرف على الأقل');
  const branchId = needsBranch(role) ? optStr(input.branchId) : null;
  const cashRegisterId = role === 'cashier' ? optStr(input.cashRegisterId) : null;
  await validateScope(db, ownerUid, role, branchId, cashRegisterId);
  const perms = sanitizePerms(role, input.perms);
  const tradeSide = sanitizeTradeSide(role, input.tradeSide);
  const manageTeam = input.manageTeam === true;
  assertWithin(mgr.delegate, { role, perms, branchId, tradeSide, manageTeam });

  const uid = await auth.createUser({ email, password, displayName: name });
  const iso = new Date(now).toISOString();
  const m: Membership = {
    ownerUid,
    role,
    perms,
    name,
    email,
    phone: optStr(input.phone),
    branchId,
    cashRegisterId,
    tradeSide,
    ...(manageTeam ? { manageTeam: true } : {}),
    active: true,
    createdAt: iso,
    updatedAt: iso,
    createdBy: callerUid,
    v: 1,
  };
  try {
    await db.update({
      ...memberWrites(uid, m),
      ...auditEntry(db, ownerUid, { uid: callerUid, ...mgr.actor, area: 'settings', action: `أضاف عضو الفريق ${name} (${ROLES[role].label})` }, now),
    });
    await auth.setClaims(uid, { o: ownerUid, r: role });
  } catch (e) {
    // لا نترك حساب دخول بلا عضوية
    await auth.deleteUser(uid).catch(() => undefined);
    throw e;
  }
  return { uid };
};

const loadOwned = async (db: Db, ownerUid: string, callerUid: string, uid: unknown) => {
  if (typeof uid !== 'string' || !uid) throw new UserError('invalid-argument', 'العضو غير محدد');
  if (uid === callerUid) throw new UserError('permission-denied', 'لا يمكنك تعديل صلاحياتك أو حذف نفسك');
  const m = (await db.get(`memberships/${uid}`)) as Membership | null;
  if (m) {
    if (m.ownerUid !== ownerUid) throw new UserError('permission-denied', 'هذا العضو ليس في فريقك');
    // قاعدة البيانات لا تحفظ null: نعيد الحقول الفارغة حتى لا تُكتب undefined في التحديث
    const norm: Membership = {
      ...m,
      phone: m.phone ?? null,
      branchId: m.branchId ?? null,
      cashRegisterId: m.cashRegisterId ?? null,
      tradeSide: m.tradeSide ?? null,
      perms: m.perms || ({} as Perms),
    };
    return { uid, m: norm };
  }
  // موظف نقطة بيع قديم أنشأه الهاتف أو الويب قبل العضوية
  const emp = await db.get(`sales/${ownerUid}/employees/${uid}`);
  if (!emp) throw new UserError('not-found', 'العضو غير موجود');
  const role: TeamRole = emp.role === 'manager' ? 'branchManager' : 'cashier';
  const legacy: Membership = {
    ownerUid,
    role,
    perms: ROLES[role].perms,
    name: str(emp.name, 80),
    email: str(emp.email, 120),
    phone: optStr(emp.phone),
    branchId: optStr(emp.branchId),
    cashRegisterId: optStr(emp.cashRegisterId),
    tradeSide: null,
    active: emp.active !== false,
    createdAt: '',
    updatedAt: '',
    createdBy: ownerUid,
    v: 0,
  };
  return { uid, m: legacy };
};

export const updateMember = async (db: Db, auth: AuthAdmin, callerUid: string, input: MemberInput & { uid?: unknown }, now = Date.now()) => {
  const mgr = await teamManager(db, callerUid);
  const ownerUid = mgr.ownerUid;
  const { uid, m: prev } = await loadOwned(db, ownerUid, callerUid, input.uid);
  if (prev.removedAt) throw new UserError('failed-precondition', 'هذا العضو محذوف');
  const role = input.role === undefined ? prev.role : input.role;
  if (!isTeamRole(role)) throw new UserError('invalid-argument', 'دور غير معروف');
  const branchId = needsBranch(role) ? (input.branchId === undefined ? prev.branchId : optStr(input.branchId)) : null;
  const cashRegisterId = role === 'cashier' ? (input.cashRegisterId === undefined ? prev.cashRegisterId : optStr(input.cashRegisterId)) : null;
  await validateScope(db, ownerUid, role, branchId, cashRegisterId);
  const active = input.active === undefined ? prev.active : input.active === true;
  const m: Membership = {
    ...prev,
    role,
    perms: input.perms === undefined && role === prev.role ? sanitizePerms(role, prev.perms) : sanitizePerms(role, input.perms),
    name: input.name === undefined ? prev.name : str(input.name, 80) || prev.name,
    phone: input.phone === undefined ? prev.phone : optStr(input.phone),
    branchId,
    cashRegisterId,
    tradeSide:
      input.tradeSide !== undefined ? sanitizeTradeSide(role, input.tradeSide) : role === prev.role ? (prev.tradeSide ?? null) : sanitizeTradeSide(role, undefined),
    active,
    createdAt: prev.createdAt || new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    v: (prev.v || 0) + 1,
  };
  // تفويض الفريق: المالك وحده يمنحه أو يسحبه
  if (input.manageTeam !== undefined) {
    if (mgr.delegate) throw new UserError('permission-denied', 'تفويض إدارة الفريق يمنحه المالك وحده');
    if (input.manageTeam === true) m.manageTeam = true;
    else delete m.manageTeam;
  }
  // المفوَّض: العضو قبل التعديل وبعده ضمن حدوده
  if (mgr.delegate) {
    assertWithin(mgr.delegate, prev, 'هذا العضو خارج نطاق تفويضك');
    assertWithin(mgr.delegate, m);
  }
  const what = active !== prev.active ? (active ? 'أعاد تفعيل' : 'أوقف') : 'عدّل صلاحيات';
  await db.update({
    ...memberWrites(uid, m),
    ...auditEntry(db, ownerUid, { uid: callerUid, ...mgr.actor, area: 'settings', action: `${what} ${m.name} (${ROLES[role].label})` }, now),
  });
  if (!active) {
    await auth.revokeTokens(uid);
    await auth.setDisabled(uid, true);
    await auth.setClaims(uid, null);
  } else {
    if (!prev.active) await auth.setDisabled(uid, false);
    await auth.setClaims(uid, { o: ownerUid, r: role });
  }
  return { uid };
};

/** حذف العضو: يفقد الوصول فوراً (القواعد تقرأ العضوية)، وتُلغى جلساته، ويُعطَّل حساب دخوله */
export const removeMember = async (db: Db, auth: AuthAdmin, callerUid: string, input: { uid?: unknown }, now = Date.now()) => {
  const mgr = await teamManager(db, callerUid);
  const ownerUid = mgr.ownerUid;
  const { uid, m } = await loadOwned(db, ownerUid, callerUid, input.uid);
  if (mgr.delegate) assertWithin(mgr.delegate, m, 'هذا العضو خارج نطاق تفويضك');
  const iso = new Date(now).toISOString();
  const removed: Membership = { ...m, active: false, removedAt: iso, updatedAt: iso, v: (m.v || 0) + 1 };
  await db.update({
    [`memberships/${uid}`]: removed,
    [`employeeOwnerMap/${uid}`]: null,
    [`sales/${ownerUid}/employees/${uid}`]: null,
    ...auditEntry(db, ownerUid, { uid: callerUid, ...mgr.actor, area: 'settings', action: `حذف عضو الفريق ${m.name}` }, now),
  });
  await auth.revokeTokens(uid);
  await auth.setDisabled(uid, true);
  await auth.setClaims(uid, null);
  return { uid };
};

/* ───────────────────────── الاشتراك ───────────────────────── */

/** حتى متى الحساب مدفوع (مللي ثانية)، من نفس منطق SubscriptionInfo.isActive في التطبيق */
export const paidUntilOf = (sub: any): number => {
  if (!sub || typeof sub !== 'object') return 0;
  const plan = sub.plan;
  if (plan !== 'monthly' && plan !== 'yearly' && plan !== 'lifetime') return 0;
  if (plan === 'lifetime' || sub.lifetimeGranted === true) return FOREVER;
  if (!sub.expiresAt) return FOREVER;
  const t = Date.parse(sub.expiresAt);
  return Number.isNaN(t) ? FOREVER : t;
};

/**
 * billing/{uid}: ملخص يقرؤه الخادم والقواعد (لا يكتبه المستخدم).
 * paidUntil = الأبعد بين اشتراك الهاتف والمتصفح: القواعد تفتح الحدود إن كان أيهما فعالاً،
 * والتطبيقان يطبّقان بعد ذلك تفصيل الهاتف/المتصفح كما كانا.
 */
export const syncBilling = async (db: Db, uid: string, now = Date.now()) => {
  const [mobile, web] = await Promise.all([db.get(`users/${uid}/subscription`), db.get(`users/${uid}/webSubscription`)]);
  const paidUntil = Math.max(paidUntilOf(mobile), paidUntilOf(web));
  const prev = await db.get(`billing/${uid}`);
  const next = { paidUntil, mobilePlan: mobile?.plan || 'free', webPlan: web?.plan || 'free', updatedAt: now };
  if (prev && prev.paidUntil === next.paidUntil && prev.mobilePlan === next.mobilePlan && prev.webPlan === next.webPlan) return prev;
  await db.update({ [`billing/${uid}`]: next });
  return next;
};

/* ───────────────────────── عدادات الخطة المجانية ───────────────────────── */

const CHART = new Set(['asset', 'liability', 'equity', 'revenue', 'expense']);
const PARTY = new Set(['customer', 'supplier', 'merchant', 'employee']);

/**
 * هل يُحسب الحساب ضمن حد الخطة المجانية؟ نفس countsTowardFreeLimit في الويب:
 * الزبائن والموردون والحسابات العامة بلا تصنيف؛ حسابات دليل الحسابات والحسابات النظامية لا تُحسب.
 */
export const accountCounts = (acc: any, meta: any): boolean => {
  if (!acc || typeof acc !== 'object' || acc.deletedAt) return false;
  if (meta?.system === true) return false;
  if (PARTY.has(meta?.role) || acc.entityType === 'client' || acc.entityType === 'merchant') return true;
  return !CHART.has(String(acc.category));
};

export const operationCounts = (op: any): boolean => !!op && typeof op === 'object' && !op.deletedAt;

export const usageDelta = (before: boolean, after: boolean) => (after ? 1 : 0) - (before ? 1 : 0);

/** إعادة العدّ الكاملة (للترحيل، أو عند الشك) */
export const recountUsage = async (db: Db, uid: string, now = Date.now()) => {
  const [accounts, ops, meta] = await Promise.all([db.get(`users/${uid}/accounts`), db.get(`users/${uid}/operations`), db.get(`users/${uid}/erp/accountMeta`)]);
  const a = Object.entries(accounts || {}).filter(([id, acc]) => accountCounts(acc, meta?.[id])).length;
  const o = Object.values(ops || {}).filter(operationCounts).length;
  await db.update({ [`usage/${uid}`]: { accounts: a, operations: o, countedAt: now } });
  return { accounts: a, operations: o };
};

/* ───────────────────────── سجل التعديلات من الخادم ───────────────────────── */

const ENTITIES: [RegExp, string][] = [
  [/^operations\//, 'قيد'],
  [/^accounts\//, 'حساب'],
  [/^accountGroups\//, 'مجموعة حسابات'],
  [/^cashboxes\//, 'صندوق'],
  [/^companyInfo/, 'معلومات الشركة'],
  [/^invoices\//, 'فاتورة'],
  [/^einvoice\//, 'الفوترة الإلكترونية'],
  [/^erp\/invoices\//, 'فاتورة'],
  [/^erp\/quotes\//, 'عرض سعر / طلبية'],
  [/^erp\/notes\//, 'إشعار مدين/دائن'],
  [/^erp\/vouchers\//, 'سند'],
  [/^erp\/cheques\//, 'شيك'],
  [/^erp\/cashboxes\//, 'صندوق'],
  [/^erp\/stockMoves\//, 'حركة مخزون'],
  [/^erp\/items\//, 'صنف'],
  [/^erp\/warehouses\//, 'مخزن'],
  [/^erp\/payrolls\//, 'مسير رواتب'],
  [/^erp\/rates\//, 'سعر صرف'],
  [/^erp\/accountMeta\//, 'تصنيف حساب'],
  [/^erp\/settings/, 'الإعدادات'],
  [/^erp\/budgets/, 'الموازنة'],
  [/^erp\/budgetTransfers\//, 'مناقلة'],
  [/^erp\/commitments\//, 'طلب شراء / ارتباط'],
  [/^erp\/approvalLevels/, 'مستويات الاعتماد'],
  [/^erp\/profile/, 'إعداد المنشأة'],
  [/^erp\/posPostings\//, 'ترحيل جلسة'],
  [/^erp\/closings\//, 'إقفال فترة'],
  [/^sales\/invoices\//, 'فاتورة نقطة بيع'],
  [/^sales\/posSessions\//, 'جلسة صندوق'],
  [/^sales\/products\//, 'منتج'],
  [/^sales\/employees\//, 'موظف نقطة بيع'],
  [/^sales\/cashRegisters\//, 'صندوق نقطة بيع'],
  [/^sales\/branches\//, 'فرع'],
  [/^sales\/warehouses\//, 'مخزن نقطة بيع'],
  [/^sales\/(settings|taxSettings)/, 'إعدادات نقطة البيع'],
  [/^subscription/, 'اشتراك الهاتف'],
  [/^webSubscription/, 'اشتراك المتصفح'],
];

/** مسارات لا تُسجَّل: محادثات المساعد، حالة التنبيهات، تمرير المسح، ذاكرة الباركود، عدادات */
export const SKIP_AUDIT = /^(assistant|alerts|clientOps|sales\/(scanRelay|barcodeCatalog|activityLog|invoiceSequence))(\/|$)/;

const compact = (v: unknown, max = 1500): string | null => {
  if (v === null || v === undefined) return null;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** وصف التغيير لسجل التعديلات. rel: مسار نسبي من users/{owner}/ أو sales/{owner}/ ببادئة sales/ */
export const describeChange = (rel: string, before: unknown, after: unknown) => {
  const label = ENTITIES.find(([re]) => re.test(rel))?.[1] || rel.split('/')[0];
  const verb = before == null ? 'أضاف' : after == null ? 'حذف' : 'عدّل';
  const area = rel.startsWith('subscription') || rel.startsWith('webSubscription') ? 'settings' : areaOfWrite([rel]);
  return { area, action: `${verb} ${label}`, changes: [{ path: rel, before: compact(before), after: compact(after) }] };
};

/** من كتب: من رمز الدخول الذي حمله الطلب نفسه (لا من حقل يرسله المتصفح) */
export const actorOf = async (db: Db, ownerUid: string, authId: string | undefined) => {
  if (!authId) return { uid: 'unknown', name: 'غير معروف', role: 'unknown' };
  if (authId === ownerUid) return { uid: authId, ...ownerActor };
  if (authId === ADMIN_UID) return { uid: authId, name: 'إدارة المنصة', role: 'admin' };
  const m = await db.get(`memberships/${authId}`);
  if (m && m.ownerUid === ownerUid) return { uid: authId, name: m.name || '', role: m.role || 'member' };
  const emp = await db.get(`sales/${ownerUid}/employees/${authId}`);
  if (emp) return { uid: authId, name: emp.name || '', role: emp.role === 'manager' ? 'branchManager' : 'cashier' };
  return { uid: authId, name: '', role: 'unknown' };
};

export const recordAudit = async (
  db: Db,
  ownerUid: string,
  rel: string,
  before: unknown,
  after: unknown,
  authType: string | undefined,
  authId: string | undefined,
  now = Date.now(),
) => {
  if (SKIP_AUDIT.test(rel)) return null;
  // كتابات الخادم نفسه (الدوال والترحيل) تسجّل وصفها بنفسها
  if (authType === 'admin') return null;
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return null;
  const actor = await actorOf(db, ownerUid, authType === 'unauthenticated' ? undefined : authId);
  const d = describeChange(rel, before, after);
  const updates = auditEntry(db, ownerUid, { ...actor, ...d }, now);
  await db.update(updates);
  return Object.values(updates)[0];
};

export { AREAS };
