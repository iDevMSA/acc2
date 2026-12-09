import { areaOfWrite, assertCanWrite, canOpen, parseMember, ROLES } from './team';
import { describeWrite } from './audit';

const member = (role: keyof typeof ROLES, perms = {}) => parseMember('m1', { role, perms: { ...ROLES[role].perms, ...perms }, active: true });

test('an invoice write belongs to trade even though it also writes operations and stock', () => {
  expect(areaOfWrite(['erp/invoices/I1', 'operations/o1', 'operations/o2', 'erp/stockMoves/m1'])).toBe('trade');
  expect(areaOfWrite(['operations/o1'])).toBe('accounts');
  expect(areaOfWrite(['erp/vouchers/V1', 'operations/o1'])).toBe('cash');
  expect(areaOfWrite(['sales/products/p1'])).toBe('pos');
  expect(areaOfWrite(['companyInfo'])).toBe('settings');
});

test('permissions are enforced per area on save', () => {
  const viewer = member('viewer');
  expect(() => assertCanWrite(viewer, ['operations/o1'])).toThrow('الحسابات والقيود');
  expect(() => assertCanWrite(viewer, ['alerts/dismissed/x'])).not.toThrow();
  const acc = member('accountant');
  expect(() => assertCanWrite(acc, ['erp/invoices/I1', 'operations/o1'])).not.toThrow();
  expect(() => assertCanWrite(acc, ['erp/stockMoves/m1'])).toThrow('المخازن');
  expect(() => assertCanWrite(acc, ['companyInfo'])).toThrow('الإعدادات');
  expect(() => assertCanWrite(null, ['companyInfo'])).not.toThrow();
});

test('pages follow permissions; team and e-invoicing are owner-only', () => {
  const bm = member('branchManager');
  expect(canOpen(bm, '/pos-admin')).toBe(true);
  expect(canOpen(bm, '/taxes')).toBe(false);
  expect(canOpen(bm, '/accounts/12')).toBe(true);
  expect(canOpen(bm, '/team')).toBe(false);
  expect(canOpen(member('accountant'), '/einvoice')).toBe(false);
  expect(canOpen(null, '/team')).toBe(true);
  expect(canOpen(member('accountant', { reports: 'none' }), '/reports')).toBe(false);
});

test('audit description: verbs, grouping and before/after', () => {
  const before: Record<string, unknown> = { 'accounts/A1': { name: 'قديم' }, 'erp/invoices/I1': { number: 4, total: 100 } };
  const d = describeWrite(
    {
      'accounts/A1/name': 'جديد',
      'erp/invoices/I2': { number: 5 },
      'operations/o1': { amount: 5 },
      'operations/o2': { amount: -5 },
      'operations/o0/deletedAt': '2026-10-23',
      'erp/invoices/I1': null,
    },
    (p) => before[p],
  );
  expect(d.action).toBe('تعديل حساب، إضافة فاتورة، إضافة قيد (2)، حذف قيد، حذف فاتورة');
  expect(d.area).toBe('trade');
  const acc = d.changes.find((c) => c.path === 'accounts/A1')!;
  expect(JSON.parse(acc.before!)).toEqual({ name: 'قديم' });
  expect(JSON.parse(acc.after!)).toEqual({ name: 'جديد' });
});

describe('المرحلة 2: مستوى "بيع" للكاشير وجهة التجارة', () => {
  const { can, sanitizePerms, sanitizeTradeSide, operatesRegister } = require('./team');
  const cashier = parseMember('c', { role: 'cashier', perms: ROLES.cashier.perms });
  it('الكاشير "بيع": لا يرى ولا يدير نقطة البيع، ويكتب طلبات البيع وجلسته فقط', () => {
    expect(cashier.perms.pos).toBe('sell');
    expect(can(cashier, 'pos', 'view')).toBe(false);
    expect(() => assertCanWrite(cashier, ['sales/posQueue/q1', 'sales/approvals/a1'])).not.toThrow();
    expect(() => assertCanWrite(cashier, ['sales/cashRegisters/R1/sessionOpen'])).not.toThrow();
    expect(() => assertCanWrite(cashier, ['sales/products/p1/sellPrice'])).toThrow();
    expect(() => assertCanWrite(cashier, ['sales/invoices/i1'])).toThrow();
  });
  it('"بيع" لقسم نقطة البيع وحده', () => {
    expect(sanitizePerms('accountant', { trade: 'sell' }).trade).toBe('edit');
    expect(sanitizePerms('viewer', { pos: 'sell' }).pos).toBe('sell');
    expect(operatesRegister('cashier', ROLES.cashier.perms)).toBe(true);
    expect(operatesRegister('cashier', { ...ROLES.cashier.perms, pos: 'none' })).toBe(false);
  });
  it('جهة التجارة من القالب أو المدخل', () => {
    expect(sanitizeTradeSide('salesAccountant', undefined)).toBe('sale');
    expect(sanitizeTradeSide('purchasesAccountant', undefined)).toBe('purchase');
    expect(sanitizeTradeSide('accountant', undefined)).toBe(null);
    expect(sanitizeTradeSide('salesAccountant', 'all')).toBe(null);
    expect(sanitizeTradeSide('accountant', 'purchase')).toBe('purchase');
  });
});
