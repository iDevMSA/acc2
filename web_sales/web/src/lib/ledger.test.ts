import { Operation, countsTowardFreeLimit, profitAndLoss } from './ledger';

const op = (accountId: string, amountUSD: number): Operation => ({
  id: `${accountId}${amountUSD}`,
  accountId,
  amount: amountUSD,
  exchangeRate: 1,
  currency: 'USD',
  amountUSD,
  statement: '',
  date: '2026-12-01T10:00:00.000',
});

describe('profitAndLoss', () => {
  const accounts = {
    cash: { category: 'asset' },
    rev: { category: 'revenue' },
    exp: { category: 'expense' },
    cust: { category: 'other' },
  };

  it('uses account nature, not the sign of each leg', () => {
    // قبض 1000 إيراد خدمات، ثم صرف 300 مصروف، ثم تحصيل 500 من زبون (ليس إيراداً)
    const ops = [op('cash', 1000), op('rev', -1000), op('exp', 300), op('cash', -300), op('cash', 500), op('cust', -500)];
    expect(profitAndLoss(ops, accounts)).toEqual({ revenue: 1000, expense: 300, net: 700 });
  });
});

describe('countsTowardFreeLimit', () => {
  it('ignores chart-of-accounts and system accounts', () => {
    expect(countsTowardFreeLimit({ category: 'revenue' }, 'general')).toBe(false);
    expect(countsTowardFreeLimit({ category: 'asset' }, 'cash')).toBe(false);
    expect(countsTowardFreeLimit({ category: 'other' }, 'general', true)).toBe(false);
  });
  it('counts customers, suppliers and uncategorised accounts', () => {
    expect(countsTowardFreeLimit({ category: 'asset' }, 'customer')).toBe(true);
    expect(countsTowardFreeLimit({ category: 'liability' }, 'supplier')).toBe(true);
    expect(countsTowardFreeLimit({ category: 'other' }, 'general')).toBe(true);
  });
});
