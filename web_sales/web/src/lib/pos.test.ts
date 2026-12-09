import { cartTotals, isValidGtin, makeInvoiceNumber, priceForBranch, parseProduct, sessionSales } from './pos';

test('invoice number matches the phone app format', () => {
  expect(makeInvoiceNumber(7, '-abcdefg', 'br12345', new Date(2026, 9, 5))).toBe('05/10-0007--ABC-BR12');
});

test('cart totals add VAT, subtract discount and round like the phone app', () => {
  const t = cartTotals(
    [
      { productId: 'a', productName: 'A', quantity: 2, unitPrice: 10, vatRate: 15 },
      { productId: 'b', productName: 'B', quantity: 1, unitPrice: 4.4, vatRate: 0 },
    ],
    1,
  );
  expect(t.subtotal).toBeCloseTo(24.4);
  expect(t.vat).toBeCloseTo(3);
  expect(t.total).toBeCloseTo(26.4);
  expect(t.rounded).toBe(26);
});

test('branch price overrides the default sell price', () => {
  const p = parseProduct('p', { name: 'x', sellPrice: 10, branchPrices: { b1: 8 } });
  expect(priceForBranch(p, 'b1')).toBe(8);
  expect(priceForBranch(p, 'b2')).toBe(10);
});

test('GTIN check digit validation', () => {
  expect(isValidGtin('3017620422003')).toBe(true);
  expect(isValidGtin('5449000000996')).toBe(true);
  expect(isValidGtin('5449000000997')).toBe(false);
  expect(isValidGtin('abc')).toBe(false);
});

test('session sales split cash, card and VAT from the session invoices only', () => {
  const item = (unitPrice: number, vatRate: number) => ({ productId: 'p', productName: 'P', quantity: 1, unitPrice, vatRate });
  const inv = (createdAt: string, paymentMethod: any, items: any[], extra: any = {}) => ({
    cashRegisterId: 'R1', createdAt, paymentMethod, items, discount: 0, status: 'closed', ...extra,
  });
  const s = sessionSales({ registerId: 'R1', openedAt: '2026-12-01T08:00', closedAt: '2026-12-01T20:00' }, [
    inv('2026-12-01T09:00', 'cash', [item(100, 15)]),
    inv('2026-12-01T10:00', 'card', [item(50, 0)]),
    inv('2026-12-01T11:00', 'cash', [item(10, 0)], { status: 'cancelled' }),
    inv('2026-12-02T09:00', 'cash', [item(999, 0)]),
    { ...inv('2026-12-01T09:30', 'cash', [item(999, 0)]), cashRegisterId: 'R2' },
  ]);
  expect(s).toEqual({ count: 2, cash: 115, nonCash: 50, vat: 15 });
});
