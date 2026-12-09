import { describe, expect, it } from 'vitest';
import { UserError } from '../src/core';
import { closeSession, decideApproval, expectedCash, pendingDelta, PosDb, postSession, parseCashCount, processReturn, processSale, reviewSession } from '../src/pos';

// قاعدة في الذاكرة تفهم الزيادة الذرّية والمعاملات
const INC = Symbol('inc');
const memDb = (data: Record<string, any>): PosDb & { data: Record<string, any> } => {
  const at = (path: string) => path.split('/').reduce((o, k) => (o == null ? undefined : o[k]), data as any);
  const put = (path: string, v: any) => {
    const keys = path.split('/');
    let o = data;
    keys.slice(0, -1).forEach((k) => (o = o[k] ??= {}));
    const last = keys.at(-1)!;
    if (v && typeof v === 'object' && INC in v) o[last] = Math.round(((Number(o[last]) || 0) + v[INC]) * 1e6) / 1e6;
    else if (v === null || v === undefined) delete o[last];
    else o[last] = JSON.parse(JSON.stringify(v));
  };
  let n = 0;
  return {
    data,
    get: async (p) => at(p) ?? null,
    update: async (u) => Object.entries(u).forEach(([p, v]) => put(p, v)),
    newKey: () => `k${String(++n).padStart(4, '0')}`,
    add: async (p, d) => put(p, { [INC]: d }),
    inc: (d) => ({ [INC]: d }),
    transaction: async (p, fn) => {
      const next = fn(at(p) ?? null);
      if (next === undefined) return { committed: false, value: at(p) ?? null };
      put(p, next);
      return { committed: true, value: next };
    },
  };
};

const O = 'OWNER';
const seed = () => ({
  memberships: {
    C1: { ownerUid: O, role: 'cashier', perms: { pos: 'sell' }, active: true, name: 'سارة', branchId: 'b1', cashRegisterId: 'R1' },
    C2: { ownerUid: O, role: 'cashier', perms: { pos: 'sell' }, active: true, name: 'علي', branchId: 'b1', cashRegisterId: 'R2' },
    M1: { ownerUid: O, role: 'branchManager', perms: { pos: 'edit' }, active: true, name: 'المدير', branchId: 'b1' },
    M2: { ownerUid: O, role: 'branchManager', perms: { pos: 'edit' }, active: true, name: 'مدير آخر', branchId: 'b2' },
    X: { ownerUid: 'OTHER', role: 'cashier', perms: { pos: 'sell' }, active: true, name: 'غريب', cashRegisterId: 'R1' },
  },
  sales: {
    [O]: {
      branches: { b1: { name: 'الرئيسي' }, b2: { name: 'الثاني' } },
      cashRegisters: { R1: { name: 'ص1', branchId: 'b1' }, R2: { name: 'ص2', branchId: 'b1' } },
      products: {
        p1: { name: 'رز', sellPrice: 10, costPrice: 99, vatRate: 15, quantity: 50, branchPrices: { b1: 20 } },
        p2: { name: 'سكر', sellPrice: 5, costPrice: 3, vatRate: 0, quantity: 10 },
      },
      itemCosts: { p1: { cost: 12 } },
      posSessions: { S1: { registerId: 'R1', branchId: 'b1', cashierUid: 'C1', openingCash: 100, openedAt: '2026-12-09T08:00:00' } },
    },
  },
  users: { [O]: { erp: { settings: { mainCurrency: 'SAR' } }, accounts: { '0001': { name: 'الصندوق' } } } },
});

const sale = (over: Record<string, unknown> = {}) => ({ sessionId: 'S1', registerId: 'R1', items: [{ productId: 'p1', quantity: 2, unitPrice: 0.01 }], method: 'cash', paid: 100, ...over });

describe('البيع من الطابور', () => {
  it('يسعّر من القاعدة (سعر الفرع) لا من المتصفح، وينقص المخزون ويحفظ التكلفة بعيداً عن الفاتورة', async () => {
    const db = memDb(seed());
    const r: any = await processSale(db, O, 'q1', 'C1', sale({ clientTotal: 0.02 }));
    expect(r.total).toBe(46); // 2 × 20 + 15% = 46
    const inv = db.data.sales[O].invoices.q1;
    expect(inv.items[0].unitPrice).toBe(20);
    expect(inv.createdByUid).toBe('C1');
    expect(inv.createdByName).toBe('سارة');
    expect(inv.flags.clientTotal).toBe(0.02);
    expect(JSON.stringify(inv)).not.toContain('cost');
    expect(db.data.sales[O].products.p1.quantity).toBe(48);
    expect(db.data.sales[O].posCosts.q1.total).toBe(24); // itemCosts يتقدّم على costPrice
    expect(db.data.sales[O].posSessions.S1.running).toEqual({ count: 1, cash: 46, total: 46, vat: 6, discount: 0 });
    // التكلفة خارج الجلسة التي يقرؤها الكاشير
    expect(db.data.sales[O].posSessionCosts.S1.cost).toBe(24);
    expect(db.data.sales[O].invoiceSequence).toBe(1);
    expect(db.data.sales[O].posQueue.q1).toMatchObject({ status: 'done', number: inv.number });
  });

  it('لا يعالج الطلب مرتين', async () => {
    const db = memDb(seed());
    await processSale(db, O, 'q1', 'C1', sale());
    const again: any = await processSale(db, O, 'q1', 'C1', sale());
    expect(again.skipped).toBe(true);
    expect(db.data.sales[O].products.p1.quantity).toBe(48);
  });

  it('يرفض كاشيراً على صندوق غيره، وعضواً من منشأة أخرى، وطلباً بلا هوية', async () => {
    for (const [uid, q] of [['C2', 'a'], ['X', 'b'], [null, 'c']] as const) {
      const db = memDb(seed());
      const r: any = await processSale(db, O, q, uid, sale());
      expect(r.rejected).toBeTruthy();
      expect(db.data.sales[O].invoices).toBeUndefined();
      expect(db.data.sales[O].products.p1.quantity).toBe(50);
    }
  });

  it('الخصم فوق حد المالك بلا موافقة: يُسجَّل المسموح فقط ويُعلَّم الفرق', async () => {
    const db = memDb(seed());
    db.data.sales[O].posSettings = { maxDiscountPct: 5 };
    const r: any = await processSale(db, O, 'q1', 'C1', sale({ discount: 20 }));
    // 46 × 5% = 2.3
    expect(db.data.sales[O].invoices.q1.discount).toBe(2.3);
    expect(r.flags.discountOverLimit).toBe(17.7);
    expect(r.total).toBe(44);
  });

  it('الخصم بموافقة مدير يُقبل مرة واحدة فقط', async () => {
    const db = memDb(seed());
    db.data.sales[O].approvals = { a1: { type: 'discount', amount: 20, requestedBy: 'C1', branchId: 'b1', status: 'pending' } };
    await expect(decideApproval(db, 'C1', { ownerUid: O, approvalId: 'a1', approve: true })).rejects.toThrow(UserError);
    await expect(decideApproval(db, 'M2', { ownerUid: O, approvalId: 'a1', approve: true })).rejects.toThrow('للمالك أو مدير الفرع');
    await decideApproval(db, 'M1', { ownerUid: O, approvalId: 'a1', approve: true });
    await processSale(db, O, 'q1', 'C1', sale({ discount: 20, approvalId: 'a1' }));
    expect(db.data.sales[O].invoices.q1.discount).toBe(20);
    await processSale(db, O, 'q2', 'C1', sale({ discount: 20, approvalId: 'a1' }));
    expect(db.data.sales[O].invoices.q2.flags.discountOverLimit).toBeGreaterThan(0);
  });

  it('عدّاد الطلبات المعلّقة', () => {
    expect(pendingDelta(null, { sessionId: 'S1' })).toBe(1);
    expect(pendingDelta({ status: 'processing' }, { status: 'done' })).toBe(-1);
    expect(pendingDelta({}, { status: 'processing' })).toBe(0);
  });
});

describe('الإغلاق والترحيل', () => {
  it('يحسب المتوقع والعجز من الخادم، ويرحّل قيداً متوازناً فيه تكلفة البضاعة والعجز', async () => {
    const db = memDb(seed());
    await processSale(db, O, 'q1', 'C1', sale());
    await processSale(db, O, 'q2', 'C1', sale({ items: [{ productId: 'p2', quantity: 2 }], method: 'card' }));
    expect(expectedCash(db.data.sales[O].posSessions.S1)).toBe(146);
    await expect(closeSession(db, 'C2', { ownerUid: O, sessionId: 'S1', countedCash: 140 })).rejects.toThrow(UserError);
    const r = await closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 140 });
    expect(r.totals.overShort).toBe(-6);
    expect(r.posting.ok).toBe(true);
    const ops = Object.values(db.data.users[O].operations) as any[];
    expect(Math.abs(ops.reduce((a, o) => a + o.amount, 0))).toBeLessThan(0.001);
    const byStatement = (s: string) => ops.find((o) => o.statement.startsWith(s))?.amount;
    expect(byStatement('مقبوضات نقطة البيع نقداً')).toBe(40); // 46 − 6 عجز
    expect(ops.every((o) => o.branchId === 'b1' && o.cashRegisterId === 'R1' && o.posSessionId === 'S1')).toBe(true);
    expect(byStatement('مقبوضات الشبكة')).toBe(10);
    expect(byStatement('مبيعات نقطة البيع')).toBe(-50);
    expect(byStatement('ضريبة')).toBe(-6);
    expect(byStatement('عجز الصندوق')).toBe(6);
    expect(byStatement('تكلفة مبيعات')).toBe(30); // 24 + 2 × 3
    expect(db.data.sales[O].cashRegisters.R1.sessionOpen).toBe(false);
    await expect(closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 140 })).rejects.toThrow('مغلقة');
    await expect(postSession(db, O, 'S1')).rejects.toThrow('مرحّلة');
  });

  it('لا يغلق وفي الطابور بيع معلّق للجلسة', async () => {
    const db = memDb(seed());
    db.data.sales[O].posQueuePending = { S1: 1 };
    await expect(closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 100 })).rejects.toThrow('بانتظار');
  });

  it('عملة نقطة البيع المختلفة: تُغلق الجلسة ويبقى سبب تعذّر الترحيل', async () => {
    const db = memDb(seed());
    db.data.sales[O].settings = { currency: 'USD' };
    await processSale(db, O, 'q1', 'C1', sale());
    const r = await closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 146 });
    expect(r.posting.ok).toBe(false);
    expect(db.data.sales[O].posSessions.S1.postError).toContain('عملة');
    expect(db.data.users[O].operations).toBeUndefined();
  });
});

describe('عدّ الفئات ومراجعة المشرف', () => {
  it('المعدود = مجموع الفئات ويُحفظ العدّ، والعدّ الفاسد مرفوض', async () => {
    expect(parseCashCount({ '100': 1, '0.5': 3, '10': 0 })).toEqual({ count: { '100': 1, '0_5': 3 }, total: 101.5 });
    expect(() => parseCashCount({ '-5': 1 })).toThrow(UserError);
    expect(() => parseCashCount({ '10': 1.5 })).toThrow(UserError);
    const db = memDb(seed());
    await processSale(db, O, 'q1', 'C1', sale());
    // المتوقع 146؛ countedCash يُتجاهل عند إرسال الفئات
    const r = await closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 999, cashCount: { '100': 1, '20': 2, '5': 1 } });
    expect(r.totals.overShort).toBe(-1);
    expect(db.data.sales[O].posSessions.S1.countedCash).toBe(145);
    expect(db.data.sales[O].posSessions.S1.cashCount).toEqual({ '100': 1, '20': 2, '5': 1 });
  });

  it('مدير الفرع يراجع الجلسة المغلقة، والكاشير ومدير فرع آخر لا', async () => {
    const db = memDb(seed());
    await expect(reviewSession(db, 'M1', { ownerUid: O, sessionId: 'S1' })).rejects.toThrow('لم تُغلق');
    await closeSession(db, 'C1', { ownerUid: O, sessionId: 'S1', countedCash: 100 });
    await expect(reviewSession(db, 'C1', { ownerUid: O, sessionId: 'S1' })).rejects.toThrow(UserError);
    await expect(reviewSession(db, 'M2', { ownerUid: O, sessionId: 'S1' })).rejects.toThrow('مدير الفرع');
    await reviewSession(db, 'M1', { ownerUid: O, sessionId: 'S1', note: 'مطابق' }, 5);
    expect(db.data.sales[O].posSessions.S1.review).toMatchObject({ byUid: 'M1', at: 5, note: 'مطابق' });
  });
});

describe('المرتجع', () => {
  it('الكاشير يحتاج موافقة، ولا يتجاوز المباع، ويعيد المخزون وينقص النقد المتوقع', async () => {
    const db = memDb(seed());
    await processSale(db, O, 'q1', 'C1', sale({ discount: 4.6 })); // خصم 10% بالضبط
    const input = { ownerUid: O, invoiceId: 'q1', sessionId: 'S1', items: [{ productId: 'p1', quantity: 1 }] };
    await expect(processReturn(db, 'C1', input)).rejects.toThrow('موافقة');
    db.data.sales[O].approvals = { a2: { type: 'return', invoiceId: 'q1', requestedBy: 'C1', branchId: 'b1', status: 'pending' } };
    await decideApproval(db, 'M1', { ownerUid: O, approvalId: 'a2', approve: true });
    const r = await processReturn(db, 'C1', { ...input, approvalId: 'a2' });
    expect(r.amount).toBe(20.7); // 23 × 90%
    expect(db.data.sales[O].products.p1.quantity).toBe(49);
    expect(expectedCash(db.data.sales[O].posSessions.S1)).toBe(Math.round((100 + 41 - 20.7) * 100) / 100);
    // المدير لا يحتاج موافقة، لكن لا يرجع أكثر من المتبقي
    db.data.sales[O].posSessions.S2 = { registerId: 'R2', cashierUid: 'M1', openingCash: 0 };
    await expect(processReturn(db, 'M1', { ...input, sessionId: 'S2', items: [{ productId: 'p1', quantity: 2 }] })).rejects.toThrow('أكبر من المتبقي');
    await processReturn(db, 'M1', { ...input, sessionId: 'S2' });
    await expect(processReturn(db, 'M1', { ...input, sessionId: 'S2' })).rejects.toThrow('أكبر من المتبقي');
  });
});

it('نسخة الخادم من lib/pos.ts مطابقة لنسخة الويب (npm run sync)', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  expect(readFileSync(join(__dirname, '../src/shared/pos.ts'), 'utf8')).toBe(readFileSync(join(__dirname, '../../web_sales/web/src/lib/pos.ts'), 'utf8'));
});
