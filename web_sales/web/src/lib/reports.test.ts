import { Account, Operation, parseAccount } from './ledger';
import { REPORTS, balanceSheet } from './reports';

const acc = (id: string, category: string): Account => parseAccount(id, { id, name: id, category });
let seq = 0;
const op = (accountId: string, amountUSD: number, date = '2026-12-01T10:00:00.000'): Operation => ({
  id: `${++seq}_${accountId}`,
  accountId,
  amount: amountUSD,
  exchangeRate: 1,
  currency: 'USD',
  amountUSD,
  statement: '',
  date,
});

const accounts = [
  acc('cash', 'asset'),
  acc('capital', 'equity'),
  acc('loan', 'liability'),
  acc('sales', 'revenue'),
  acc('rent', 'expense'),
  acc('customer', 'other'),
  acc('supplier', 'other'),
];
// رأس مال 5000، قرض 2000، مبيعات 1000 نقداً + 400 آجلاً، إيجار 300، مشتريات آجلة من مورد 250 كمصروف
const ops = [
  op('cash', 5000), op('capital', -5000),
  op('cash', 2000), op('loan', -2000),
  op('cash', 1000), op('sales', -1000),
  op('customer', 400), op('sales', -400),
  op('rent', 300), op('cash', -300),
  op('rent', 250), op('supplier', -250),
];
const opsByAccount: Record<string, Operation[]> = {};
ops.forEach((o) => (opsByAccount[o.accountId] ??= []).push(o));
const period = { preset: 'all' as const, from: '', to: '' };

describe('balanceSheet', () => {
  it('balances once period profit is in equity and liabilities are positive', () => {
    const b = balanceSheet({ accounts, opsByAccount, period });
    expect(b.totalAssets).toBe(8100); // نقدية 7700 + ذمم مدينة 400
    expect(b.totalLiabilities).toBe(2250); // قرض 2000 + ذمم دائنة 250
    expect(b.profit).toBe(850); // 1400 − 550
    expect(b.totalEquity).toBe(5850);
    expect(b.difference).toBe(0);
  });
});

describe('income reports', () => {
  const ctx: any = {
    accounts,
    accountsById: Object.fromEntries(accounts.map((a) => [a.id, a])),
    operations: ops,
    opsByAccount,
    period,
    mainCurrency: 'USD',
    roleOf: () => 'general',
  };
  it('income statement shows revenue and expense as positive figures', () => {
    const t = REPORTS.find((r) => r.id === 'income-statement')!.build(ctx);
    expect(t.summary).toEqual([
      ['الإيرادات', expect.stringContaining('1,400')],
      ['المصروفات', expect.stringContaining('550')],
      ['صافي الربح', expect.stringContaining('850')],
    ]);
  });
  it('income-expense report ignores cash and party legs', () => {
    const t = REPORTS.find((r) => r.id === 'income-expense')!.build(ctx);
    expect(t.footer).toEqual([['الإجمالي', 1400, 550, 850, 'صافي ربح']]);
  });
});
