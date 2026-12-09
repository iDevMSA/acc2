import { checkJournal } from './journal';

describe('checkJournal', () => {
  it('accepts a balanced two-line entry', () => {
    const r = checkJournal([
      { accountId: '0001', debit: '100', credit: '' },
      { accountId: '0002', debit: '', credit: '100' },
    ]);
    expect(r.error).toBeNull();
    expect(r.signed).toEqual([
      { accountId: '0001', amount: 100, note: undefined },
      { accountId: '0002', amount: -100, note: undefined },
    ]);
  });

  it('accepts a balanced multi-line entry', () => {
    const r = checkJournal([
      { accountId: 'cash', debit: 115, credit: 0 },
      { accountId: 'sales', debit: 0, credit: 100 },
      { accountId: 'vat', debit: 0, credit: 15 },
      { accountId: '', debit: '', credit: '' },
    ]);
    expect(r.error).toBeNull();
    expect(r.signed).toHaveLength(3);
  });

  it('blocks an unbalanced entry', () => {
    const r = checkJournal([
      { accountId: 'a', debit: 100, credit: 0 },
      { accountId: 'b', debit: 0, credit: 90 },
    ]);
    expect(r.error).toContain('غير متوازن');
    expect(r.diff).toBe(10);
  });

  it('blocks a single-sided entry', () => {
    expect(checkJournal([{ accountId: 'a', debit: 100, credit: 0 }]).error).toContain('سطرين');
  });

  it('blocks a line with both sides or no account', () => {
    expect(
      checkJournal([
        { accountId: 'a', debit: 10, credit: 10 },
        { accountId: 'b', debit: 0, credit: 0 },
      ]).error,
    ).toContain('السطر 1');
    expect(
      checkJournal([
        { accountId: '', debit: 10, credit: 0 },
        { accountId: 'b', debit: 0, credit: 10 },
      ]).error,
    ).toContain('اختر الحساب');
  });
});
