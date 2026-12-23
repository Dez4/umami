import { expect, test } from 'vitest';
import {
  type Book,
  bookSchema,
  cardFee,
  type FinanceData,
  money,
  payoutFee,
  provisional,
  type Sale,
  summarize,
} from './finance';

function sale(
  websiteId: string,
  amount: number,
  provider: Sale['provider'] = 'waffo',
  key = websiteId,
): Sale {
  return { websiteId, amount, provider, key: key.padStart(64, '0'), day: '2028-02-29' };
}

function data(
  sales: Sale[],
  payouts: Book['payouts'] = [],
  entries: Book['entries'] = [],
): FinanceData {
  return {
    month: '2028-02',
    sites: ['c', 'b', 'a'].map(id => ({ id, domain: `${id}.example.com` })),
    sales,
    otherCurrencies: [],
    book: { revision: 0, entries, payouts },
  };
}

test('rounds each estimated gross card fee upward before summing', () => {
  expect(cardFee(1000)).toBe(89);
  const sales = [sale('a', 1001), sale('b', 2002, 'pancake')];
  const { total } = summarize(data(sales, null));
  expect(total).toMatchObject({
    count: 2,
    gross: 3003,
    fees: 90 + 129,
    net: 2784,
    estimated: 2,
    pendingTax: 2,
    pendingPayout: true,
    pendingFee: 0,
  });
  expect(provisional(total)).toBe(true);
});

test('preserves confirmed zero fees, taxes and payouts and flags missing values independently', () => {
  const sales = [sale('a', 700), sale('b', 900, 'paypal')];
  const entries = sales.map(({ key }) => ({ key, fee: 0, tax: 0 }));
  const { total } = summarize(data(sales, [], entries));
  expect(total.net).toBe(1600);
  expect(provisional(total)).toBe(false);
  expect(summarize(data(sales, null, entries)).total.pendingPayout).toBe(true);
  expect(
    summarize(
      data(
        sales,
        [],
        [
          { ...entries[0], tax: null },
          { ...entries[1], fee: null },
        ],
      ),
    ).total,
  ).toMatchObject({ pendingTax: 1, pendingFee: 1, estimated: 0, fees: 0 });
});

test('applies the minimum to each withdrawal and validates cents and unique entries', () => {
  expect(payoutFee(99999)).toBe(1000);
  expect(payoutFee(100000)).toBe(1000);
  expect(payoutFee(100150)).toBe(1002);
  const book = data([], [1001, 50000, 120000]).book;
  expect(bookSchema.safeParse(book).success).toBe(true);
  for (const amount of [1000, 1001.1, -1]) {
    expect(bookSchema.safeParse({ ...book, payouts: [amount] }).success).toBe(false);
  }
  const entry = { key: sale('a', 4000).key, fee: 30, tax: 10 };
  expect(bookSchema.safeParse({ ...book, entries: [entry, entry] }).success).toBe(false);
  const { total, unallocated } = summarize(data([], book.payouts));
  expect(total).toMatchObject({ count: 0, gross: 0, payout: 3200, net: -3200 });
  expect(unallocated).toBe(3200);
});

test('shares pooled fees by positive Waffo proceeds after fees and tax, excluding PayPal', () => {
  const sales = [
    sale('a', 3000),
    sale('b', 5500, 'pancake'),
    sale('c', 10500),
    sale('a', 18000, 'paypal', 'd'),
  ];
  const entries = sales.map(({ key }) => ({ key, fee: 200, tax: 300 }));
  const { rows, total, unallocated } = summarize(data(sales, [17500], entries));
  // Weights 1:2:4 leave two cents for the highest fractional shares.
  expect(Object.fromEntries(rows.map(r => [r.id, r.payout]))).toEqual({ a: 143, b: 286, c: 571 });
  expect(total).toMatchObject({ gross: 37000, fees: 800, taxes: 1200, payout: 1000, net: 34000 });
  expect(rows.reduce((sum, r) => sum + r.net, 0) - unallocated).toBe(total.net);
  expect(unallocated).toBe(0);
});

test('uses a stable tie breaker even if the site list changes order', () => {
  const sales = ['c', 'b', 'a'].map(id => sale(id, 5000));
  const input = data(sales, [15000]);
  for (const sites of [input.sites, [...input.sites].reverse()]) {
    const { rows } = summarize({ ...input, sites });
    expect(rows.map(row => row.payout)).toEqual([334, 333, 333]);
  }
});

test('keeps unmatched payout costs separate from PayPal, unknown providers and inactive sites', () => {
  const input = data([sale('a', 4000, 'paypal'), sale('b', 2000, 'unknown')], [15000]);
  const { rows, total, unallocated } = summarize(input);
  expect(total).toMatchObject({ fees: 0, estimated: 0, pendingFee: 2, net: 5000 });
  expect(unallocated).toBe(1000);
  expect(rows.map(r => r.net)).toEqual([4000, 2000, 0]);
});

test('rejects a sale outside the visible site list', () => {
  expect(() => summarize(data([sale('d', 1100)]))).toThrow('Unmatched finance website');
});

test('deducts additional charges only from the matching site and total net sales', () => {
  const purchase = sale('a', 5000);
  const input = data([purchase], [], [{ key: purchase.key, tax: 80, fee: 150 }]);
  input.book = bookSchema.parse({
    ...input.book,
    checkedAt: '2028-03-01T00:00:00Z',
    adjustments: [
      { websiteId: 'a', amount: 60, note: 'Failed payments' },
      { websiteId: 'a', amount: 100, note: 'Refund fee' },
      { websiteId: 'b', amount: 30, note: 'Failed payment' },
    ],
  });
  const { rows, total } = summarize(input);
  expect(rows.find(row => row.id === 'a')).toMatchObject({ adjustment: 160, net: 4610 });
  expect(rows.find(row => row.id === 'b')).toMatchObject({ adjustment: 30, net: -30, count: 0 });
  expect(total).toMatchObject({
    count: 1,
    gross: 5000,
    fees: 150,
    taxes: 80,
    adjustment: 190,
    net: 4580,
  });
});

test('rejects invalid additional charges and charges outside the visible site list', () => {
  const input = data([]);
  const item = { websiteId: 'd', amount: 80, note: 'Fee' };
  for (const patch of [{ amount: -1 }, { amount: 0 }, { amount: 2.5 }, { note: '  ' }]) {
    expect(
      bookSchema.safeParse({ ...input.book, adjustments: [{ ...item, ...patch }] }).success,
    ).toBe(false);
  }
  input.book.adjustments = [item];
  expect(() => summarize(input)).toThrow('Unmatched finance website');
});

test('formats USD cents without adding amounts for other currency notices', () => {
  const { total } = summarize({ ...data([sale('a', 123456)]), otherCurrencies: ['EUR', 'JPY'] });
  expect(money(total.gross)).toBe('$1,234.56');
});
