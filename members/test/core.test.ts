import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  accountCounts,
  AuthAdmin,
  createMember,
  Db,
  FOREVER,
  paidUntilOf,
  recordAudit,
  recountUsage,
  removeMember,
  syncBilling,
  updateMember,
  UserError,
} from '../src/core';
import { ROLES } from '../src/shared/team';

const memDb = (data: Record<string, any>): Db & { data: Record<string, any> } => {
  const at = (path: string) => path.split('/').reduce((o, k) => (o == null ? undefined : o[k]), data as any);
  let n = 0;
  const put = (path: string, v: unknown) => {
    const keys = path.split('/');
    let o = data;
    keys.slice(0, -1).forEach((k) => (o = o[k] ??= {}));
    if (v === null) delete o[keys.at(-1)!];
    else o[keys.at(-1)!] = JSON.parse(JSON.stringify(v));
  };
  return {
    data,
    get: async (path) => at(path) ?? null,
    update: async (updates) => Object.entries(updates).forEach(([p, v]) => put(p, v)),
    newKey: () => `k${String(++n).padStart(4, '0')}`,
    add: async (path, d) => put(path, (at(path) || 0) + d),
  };
};

const fakeAuth = () => {
  const log = { created: [] as string[], deleted: [] as string[], disabled: {} as Record<string, boolean>, revoked: [] as string[], claims: {} as Record<string, any> };
  let n = 0;
  const a: AuthAdmin = {
    createUser: async (u) => {
      if (u.email === 'taken@x.com') throw new UserError('already-exists', 'الإيميل مستخدم مسبقاً بحساب آخر');
      const uid = `U${++n}`;
      log.created.push(uid);
      return uid;
    },
    deleteUser: async (uid) => void log.deleted.push(uid),
    setDisabled: async (uid, d) => void (log.disabled[uid] = d),
    revokeTokens: async (uid) => void log.revoked.push(uid),
    setClaims: async (uid, c) => void (log.claims[uid] = c),
  };
  return { a, log };
};

const seed = () => ({
  sales: {
    O: {
      branches: { b1: { name: 'الفرع' } },
      cashRegisters: { R1: { name: 'صندوق', branchId: 'b1' } },
      employees: { OLD: { uid: 'OLD', name: 'كاشير قديم', role: 'cashier', cashRegisterId: 'R1', branchId: 'b1', ownerUid: 'O' } },
    },
  },
  employeeOwnerMap: { OLD: 'O' },
});

describe('createMember', () => {
  it('المالك يضيف كاشيراً: عضوية + مرآة الهاتف + سجل نقطة البيع + سجل التعديلات', async () => {
    const db = memDb(seed());
    const { a, log } = fakeAuth();
    const { uid } = await createMember(db, a, 'O', { name: 'سارة', email: 'S@x.com', password: '123456', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' }, 1000);
    expect(log.created).toEqual([uid]);
    expect(db.data.memberships[uid]).toMatchObject({ ownerUid: 'O', role: 'cashier', active: true, email: 's@x.com', cashRegisterId: 'R1' });
    expect(db.data.employeeOwnerMap[uid]).toBe('O');
    expect(db.data.sales.O.employees[uid]).toMatchObject({ role: 'cashier', cashRegisterId: 'R1', ownerUid: 'O' });
    expect(log.claims[uid]).toEqual({ o: 'O', r: 'cashier' });
    expect(Object.values(db.data.audit.O)[0]).toMatchObject({ uid: 'O', source: 'server', at: 1000 });
  });

  it('المحاسب لا يحتاج سجل نقطة بيع ولا مرآة الهاتف', async () => {
    const db = memDb(seed());
    const { uid } = await createMember(db, fakeAuth().a, 'O', { name: 'م', email: 'a@x.com', password: '123456', role: 'accountant' });
    expect(db.data.memberships[uid].role).toBe('accountant');
    expect(db.data.employeeOwnerMap[uid]).toBeUndefined();
    expect(db.data.sales.O.employees[uid]).toBeUndefined();
  });

  it('الصلاحيات تُنظَّف: مستوى غير معروف يُهمل، والأقسام "عرض فقط" لا تُعطى تعديلاً', async () => {
    const db = memDb(seed());
    const { uid } = await createMember(db, fakeAuth().a, 'O', {
      name: 'م', email: 'a@x.com', password: '123456', role: 'storekeeper', perms: { stock: 'edit', reports: 'edit', accounts: 'owner', team: 'edit' },
    });
    const p = db.data.memberships[uid].perms;
    expect(p.stock).toBe('edit');
    expect(p.reports).toBe('view');
    expect(p.accounts).toBe('none');
    expect(p.team).toBeUndefined();
  });

  it('العضو لا يضيف أعضاء (حتى المدير المالي)', async () => {
    const db = memDb({ ...seed(), memberships: { FM: { ownerUid: 'O', role: 'financialManager', active: true } } });
    await expect(createMember(db, fakeAuth().a, 'FM', { name: 'x', email: 'x@x.com', password: '123456', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' })).rejects.toThrow('للمالك أو من فوّضه');
  });

  it('كاشير قديم (ربط + سجل) لا يضيف أعضاء', async () => {
    const db = memDb(seed());
    await expect(createMember(db, fakeAuth().a, 'OLD', { name: 'x', email: 'x@x.com', password: '123456', role: 'accountant' })).rejects.toThrow('للمالك وحده');
  });

  it('يرفض دوراً غير معروف أو owner', async () => {
    const db = memDb(seed());
    await expect(createMember(db, fakeAuth().a, 'O', { name: 'x', email: 'x@x.com', password: '123456', role: 'owner' })).rejects.toThrow('دور غير معروف');
  });

  it('يرفض صندوقاً من منشأة أو فرع آخر', async () => {
    const db = memDb(seed());
    await expect(createMember(db, fakeAuth().a, 'O', { name: 'x', email: 'x@x.com', password: '123456', role: 'cashier', branchId: 'b1', cashRegisterId: 'NOPE' })).rejects.toThrow('الصندوق غير موجود');
  });

  it('إن فشلت الكتابة يُحذف حساب الدخول حتى لا يبقى حساب بلا عضوية', async () => {
    const db = memDb(seed());
    db.update = async () => {
      throw new Error('boom');
    };
    const { a, log } = fakeAuth();
    await expect(createMember(db, a, 'O', { name: 'x', email: 'x@x.com', password: '123456', role: 'accountant' })).rejects.toThrow('boom');
    expect(log.deleted).toEqual(log.created);
  });
});

describe('updateMember / removeMember', () => {
  const withMember = async () => {
    const db = memDb(seed());
    const auth = fakeAuth();
    const { uid } = await createMember(db, auth.a, 'O', { name: 'سارة', email: 's@x.com', password: '123456', role: 'cashier', branchId: 'b1', cashRegisterId: 'R1' });
    return { db, auth, uid };
  };

  it('ترقية الكاشير إلى محاسب تزيل سجل نقطة البيع والمرآة', async () => {
    const { db, uid } = await withMember();
    await updateMember(db, fakeAuth().a, 'O', { uid, role: 'accountant' });
    expect(db.data.memberships[uid]).toMatchObject({ role: 'accountant', branchId: null, cashRegisterId: null, v: 2 });
    expect(db.data.memberships[uid].perms).toEqual(ROLES.accountant.perms);
    expect(db.data.sales.O.employees[uid]).toBeUndefined();
    expect(db.data.employeeOwnerMap[uid]).toBeUndefined();
  });

  it('الإيقاف يسحب الوصول ويلغي الجلسات ويعطّل الدخول، والتفعيل يعيده', async () => {
    const { db, auth, uid } = await withMember();
    await updateMember(db, auth.a, 'O', { uid, active: false });
    expect(db.data.memberships[uid].active).toBe(false);
    expect(db.data.sales.O.employees[uid]).toBeUndefined();
    expect(auth.log.revoked).toContain(uid);
    expect(auth.log.disabled[uid]).toBe(true);
    await updateMember(db, auth.a, 'O', { uid, active: true });
    expect(db.data.sales.O.employees[uid]).toBeTruthy();
    expect(auth.log.disabled[uid]).toBe(false);
  });

  it('لا أحد يعدّل نفسه، ولا يعدّل عضواً في فريق غيره', async () => {
    const { db, uid } = await withMember();
    await expect(updateMember(db, fakeAuth().a, 'O', { uid: 'O', role: 'viewer' })).rejects.toThrow('لا يمكنك');
    await expect(updateMember(db, fakeAuth().a, 'B', { uid, role: 'viewer' })).rejects.toThrow('ليس في فريقك');
    await expect(removeMember(db, fakeAuth().a, 'B', { uid })).rejects.toThrow('ليس في فريقك');
  });

  it('الحذف: عضوية غير نشطة، حذف الربط والسجل، إلغاء الجلسات وتعطيل الدخول', async () => {
    const { db, auth, uid } = await withMember();
    await removeMember(db, auth.a, 'O', { uid });
    expect(db.data.memberships[uid]).toMatchObject({ active: false });
    expect(db.data.memberships[uid].removedAt).toBeTruthy();
    expect(db.data.employeeOwnerMap[uid]).toBeUndefined();
    expect(db.data.sales.O.employees[uid]).toBeUndefined();
    expect(auth.log.revoked).toContain(uid);
    expect(auth.log.disabled[uid]).toBe(true);
    expect(auth.log.claims[uid]).toBeNull();
    await expect(updateMember(db, auth.a, 'O', { uid, active: true })).rejects.toThrow('محذوف');
  });

  it('حذف كاشير قديم أنشأه الهاتف (بلا عضوية)', async () => {
    const db = memDb(seed());
    const auth = fakeAuth();
    await removeMember(db, auth.a, 'O', { uid: 'OLD' });
    expect(db.data.employeeOwnerMap.OLD).toBeUndefined();
    expect(db.data.sales.O.employees.OLD).toBeUndefined();
    expect(db.data.memberships.OLD).toMatchObject({ ownerUid: 'O', active: false });
    expect(auth.log.disabled.OLD).toBe(true);
  });
});

describe('billing', () => {
  it('paidUntilOf يطابق SubscriptionInfo.isActive', () => {
    expect(paidUntilOf({ plan: 'free' })).toBe(0);
    expect(paidUntilOf({ plan: 'lifetime' })).toBe(FOREVER);
    expect(paidUntilOf({ plan: 'free', lifetimeGranted: true })).toBe(0);
    expect(paidUntilOf({ plan: 'monthly', lifetimeGranted: true })).toBe(FOREVER);
    expect(paidUntilOf({ plan: 'monthly' })).toBe(FOREVER);
    expect(paidUntilOf({ plan: 'yearly', expiresAt: '2027-01-01T00:00:00.000Z' })).toBe(Date.parse('2027-01-01T00:00:00.000Z'));
    expect(paidUntilOf({ plan: 'gold' })).toBe(0);
  });

  it('syncBilling يأخذ الأبعد بين الهاتف والمتصفح', async () => {
    const db = memDb({ users: { O: { subscription: { plan: 'monthly', expiresAt: '2027-01-01T00:00:00.000Z' }, webSubscription: { plan: 'yearly', expiresAt: '2027-06-01T00:00:00.000Z' } } } });
    const b = await syncBilling(db, 'O', 5);
    expect(b).toMatchObject({ paidUntil: Date.parse('2027-06-01T00:00:00.000Z'), mobilePlan: 'monthly', webPlan: 'yearly' });
    expect(db.data.billing.O.paidUntil).toBe(b.paidUntil);
  });
});

describe('usage', () => {
  it('حسابات دليل الحسابات والنظامية لا تُحسب، والزبائن والعامة تُحسب', () => {
    expect(accountCounts({ category: 'asset' }, null)).toBe(false);
    expect(accountCounts({ category: 'asset' }, { role: 'customer' })).toBe(true);
    expect(accountCounts({ category: 'other' }, null)).toBe(true);
    expect(accountCounts({ category: 'other' }, { system: true })).toBe(false);
    expect(accountCounts({ category: 'liability', entityType: 'client' }, null)).toBe(true);
    expect(accountCounts({ category: 'other', deletedAt: 'x' }, null)).toBe(false);
  });

  it('recountUsage', async () => {
    const db = memDb({
      users: { O: { accounts: { a: { category: 'asset' }, b: { category: 'other' }, c: { category: 'other' } }, operations: { x: {}, y: { deletedAt: '1' }, z: {} }, erp: { accountMeta: { c: { system: true } } } } },
    });
    expect(await recountUsage(db, 'O', 1)).toEqual({ accounts: 1, operations: 2 });
    expect(db.data.usage.O).toEqual({ accounts: 1, operations: 2, countedAt: 1 });
  });
});

describe('audit', () => {
  it('المنفّذ من رمز الدخول لا من بيانات المتصفح', async () => {
    const db = memDb({ memberships: { C: { ownerUid: 'O', name: 'سارة', role: 'cashier' } } });
    const e: any = await recordAudit(db, 'O', 'sales/invoices/i1', null, { createdByUid: 'O', createdByName: 'المالك' }, 'user', 'C', 7);
    expect(e).toMatchObject({ uid: 'C', name: 'سارة', role: 'cashier', action: 'أضاف فاتورة نقطة بيع', area: 'pos', at: 7, source: 'server' });
  });

  it('كتابات الخادم ومحادثات المساعد والتغيير الفارغ لا تُسجَّل', async () => {
    const db = memDb({});
    expect(await recordAudit(db, 'O', 'accounts/a', null, { n: 1 }, 'admin', undefined)).toBeNull();
    expect(await recordAudit(db, 'O', 'assistant/chats', null, { n: 1 }, 'user', 'O')).toBeNull();
    expect(await recordAudit(db, 'O', 'accounts/a', { n: 1 }, { n: 1 }, 'user', 'O')).toBeNull();
    expect(db.data.audit).toBeUndefined();
  });

  it('حذف قيد يُسجَّل بقيمته قبل الحذف', async () => {
    const db = memDb({});
    const e: any = await recordAudit(db, 'O', 'operations/op1', { amount: 50 }, null, 'user', 'O');
    expect(e.action).toBe('حذف قيد');
    expect(e.changes[0]).toMatchObject({ before: '{"amount":50}', after: null });
  });
});

it('src/shared/team.ts نسخة مطابقة من الويب (npm run sync)', () => {
  const a = readFileSync(join(__dirname, '../src/shared/team.ts'), 'utf8');
  const b = readFileSync(join(__dirname, '../../web_sales/web/src/lib/team.ts'), 'utf8');
  expect(a).toBe(b);
});

describe('تفويض إدارة الفريق (المرحلة 3)', () => {
  const withDelegates = () => {
    const s: any = seed();
    s.sales.O.branches.b2 = { name: 'الفرع 2' };
    s.sales.O.cashRegisters.R2 = { name: 'صندوق 2', branchId: 'b2' };
    s.memberships = {
      BM: { ownerUid: 'O', role: 'branchManager', perms: ROLES.branchManager.perms, branchId: 'b1', active: true, manageTeam: true, name: 'مدير' },
      FM: { ownerUid: 'O', role: 'financialManager', perms: ROLES.financialManager.perms, active: true, manageTeam: true, name: 'مالي' },
      FM2: { ownerUid: 'O', role: 'financialManager', perms: ROLES.financialManager.perms, active: true, manageTeam: true, name: 'مالي 2' },
      C9: { ownerUid: 'O', role: 'cashier', perms: ROLES.cashier.perms, branchId: 'b2', cashRegisterId: 'R2', active: true, name: 'كاشير ف2' },
      ACC: { ownerUid: 'O', role: 'accountant', perms: ROLES.accountant.perms, active: true, name: 'محاسب' },
    };
    return s;
  };
  const cashierIn = (b: string, r: string) => ({ name: 'ك', email: `k${b}@x.com`, password: '123456', role: 'cashier', branchId: b, cashRegisterId: r });

  it('مدير الفرع المفوَّض يضيف كاشيراً في فرعه فقط، والسجل باسمه', async () => {
    const db = memDb(withDelegates());
    const { uid } = await createMember(db, fakeAuth().a, 'BM', cashierIn('b1', 'R1'));
    expect(db.data.memberships[uid].ownerUid).toBe('O');
    expect(Object.values(db.data.audit.O).at(-1)).toMatchObject({ uid: 'BM', name: 'مدير', role: 'branchManager' });
    await expect(createMember(db, fakeAuth().a, 'BM', cashierIn('b2', 'R2'))).rejects.toThrow('فرعك');
    await expect(createMember(db, fakeAuth().a, 'BM', { name: 'م', email: 'm@x.com', password: '123456', role: 'accountant' })).rejects.toThrow(UserError);
  });

  it('المفوَّض لا يمنح أكثر من صلاحياته ولا يمنح التفويض', async () => {
    const db = memDb(withDelegates());
    // المدير المالي: نقطة البيع "عرض" فقط، والإعدادات "عرض"
    await expect(createMember(db, fakeAuth().a, 'FM', { name: 'x', email: 'x@x.com', password: '123456', role: 'accountant', perms: { ...ROLES.accountant.perms, settings: 'edit' } })).rejects.toThrow('أكبر من صلاحياتك');
    await expect(createMember(db, fakeAuth().a, 'FM', { name: 'x', email: 'y@x.com', password: '123456', role: 'accountant', manageTeam: true })).rejects.toThrow('المالك وحده');
    await expect(updateMember(db, fakeAuth().a, 'FM', { uid: 'ACC', perms: { ...ROLES.accountant.perms, settings: 'edit' } })).rejects.toThrow('أكبر من صلاحياتك');
    await expect(updateMember(db, fakeAuth().a, 'FM', { uid: 'ACC', manageTeam: true })).rejects.toThrow('المالك وحده');
    await updateMember(db, fakeAuth().a, 'FM', { uid: 'ACC', perms: { ...ROLES.accountant.perms, payroll: 'none' } });
    expect(db.data.memberships.ACC.perms.payroll).toBe('none');
  });

  it('المفوَّض لا يعدّل ولا يحذف مفوَّضاً آخر ولا عضواً خارج فرعه', async () => {
    const db = memDb(withDelegates());
    await expect(removeMember(db, fakeAuth().a, 'FM', { uid: 'FM2' })).rejects.toThrow('خارج نطاق');
    await expect(removeMember(db, fakeAuth().a, 'BM', { uid: 'C9' })).rejects.toThrow('خارج نطاق');
    await expect(updateMember(db, fakeAuth().a, 'BM', { uid: 'C9', branchId: 'b1', cashRegisterId: 'R1' })).rejects.toThrow('خارج نطاق');
    await expect(updateMember(db, fakeAuth().a, 'FM', { uid: 'FM' })).rejects.toThrow('صلاحياتك');
  });

  it('المالك يمنح التفويض ويسحبه، والعضو بلا تفويض لا يدير', async () => {
    const db = memDb(withDelegates());
    await expect(createMember(db, fakeAuth().a, 'ACC', cashierIn('b1', 'R1'))).rejects.toThrow('من فوّضه');
    await updateMember(db, fakeAuth().a, 'O', { uid: 'ACC', manageTeam: true });
    expect(db.data.memberships.ACC.manageTeam).toBe(true);
    await updateMember(db, fakeAuth().a, 'O', { uid: 'ACC', manageTeam: false });
    expect(db.data.memberships.ACC.manageTeam).toBeUndefined();
  });
});

it('تعديل عضو حُفظ بلا حقول فارغة (قاعدة البيانات تحذف null) لا يكتب undefined', async () => {
  const db = memDb({ ...seed(), memberships: { A1: { ownerUid: 'O', role: 'accountant', perms: ROLES.accountant.perms, active: true, name: 'م', email: 'm@x.com' } } });
  const hasUndefined = (v: any): boolean => v === undefined || (!!v && typeof v === 'object' && Object.values(v).some(hasUndefined));
  const orig = db.update;
  db.update = async (u) => {
    // مثل firebase-admin: يرفض أي undefined
    if (hasUndefined(u)) throw new Error('undefined in update');
    return orig(u);
  };
  await updateMember(db, fakeAuth().a, 'O', { uid: 'A1', name: 'جديد' });
});
