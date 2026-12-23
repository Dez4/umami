import { expect, test } from 'vitest';
import { type FinanceData, type Sale, summarize } from './finance';
import { reconcile, type WaffoStatement } from './waffo-reconcile';

const day = '2028-02-29';
const domain = 'a.example.com';
const payment = { domain, day, amount: 2000, fee: 128, tax: 20 };
const sale: Sale = { websiteId: 'a', key: 'a'.repeat(64), provider: 'waffo', day, amount: 2000 };
const second: Sale = { ...sale, key: 'b'.repeat(64), provider: 'pancake' };
const data: FinanceData = {
  month: '2028-02',
  sites: [
    { id: 'a', domain },
    { id: 'b', domain: 'b.example.com' },
  ],
  sales: [sale],
  otherCurrencies: [],
  book: { revision: 4, entries: [], payouts: null },
};
const statement: WaffoStatement = {
  asOf: '2028-03-11T00:30:00Z',
  fromMonth: '2028-02',
  sales: [payment],
  refunds: [],
  payouts: [],
  warnings: [],
};

test('limits reads to covered fiscal months without modifying either input or other providers', () => {
  const prior = { ...data, month: '2028-01' };
  expect(reconcile(prior, statement)).toBe(prior);
  const input: FinanceData = {
    ...data,
    sales: [
      sale,
      { ...second, provider: 'paypal' },
      { ...sale, key: 'c'.repeat(64), provider: 'unknown' },
    ],
  };
  const before = structuredClone({ input, statement });
  const result = reconcile(input, statement);
  expect(result.auto).toEqual({
    asOf: statement.asOf,
    matched: 1,
    expected: 1,
    warnings: [],
    entries: [{ key: sale.key, fee: 128, tax: 20 }],
    refunds: [],
    payouts: [],
  });
  expect(result.book).toBe(input.book);
  expect({ input, statement }).toEqual(before);
  expect(reconcile(result, statement)).toEqual(result);
  expect(summarize(result).total).toMatchObject({
    gross: 6000,
    fees: 128,
    taxes: 20,
    pendingFee: 2,
  });
});

test('accepts identical repeated fees and taxes for same-day, same-price payments', () => {
  const result = reconcile(
    { ...data, sales: [sale, second] },
    {
      ...statement,
      sales: [payment, { ...payment, domain: 'WWW.A.EXAMPLE.COM' }],
    },
  );
  expect(result.auto).toMatchObject({ matched: 2, expected: 2, warnings: [] });
  expect(result.auto.entries.map(e => e.key)).toEqual([sale.key, second.key]);
  expect(summarize(result).total).toMatchObject({ gross: 4000, fees: 256, taxes: 40, net: 3704 });
});

test('matches exactly the two included boundary days across a year change', () => {
  const days = ['2028-12-10', '2028-12-11', '2029-01-10', '2029-01-11'];
  const sales = days.map((day, i) => ({ ...sale, day, key: String(i).repeat(64) }));
  const result = reconcile(
    { ...data, sales, month: '2028-12' },
    {
      ...statement,
      asOf: '2029-01-12T00:00:00Z',
      sales: days.map(day => ({ ...payment, day })),
    },
  );
  expect(result.auto).toMatchObject({ matched: 2, expected: 2, warnings: [] });
  expect(result.auto.entries.map(e => e.key)).toEqual([sales[1].key, sales[2].key]);
});

test('rejects whole groups with mismatched counts, dates, amounts, websites or ambiguous costs', () => {
  for (const sales of [
    [payment],
    [payment, payment, payment],
    [payment, { ...payment, day: '2028-03-01' }],
    [payment, { ...payment, amount: 2001 }],
    [payment, { ...payment, domain: 'b.example.com' }],
    [payment, { ...payment, fee: 130 }],
    [payment, { ...payment, tax: null }],
  ]) {
    const { auto } = reconcile({ ...data, sales: [sale, second] }, { ...statement, sales });
    expect(auto).toMatchObject({ expected: 2, matched: 0, entries: [] });
    expect(auto.warnings.length).toBeGreaterThan(0);
  }
});

test('keeps confirmed zeros and manual overrides while supplementing missing fields', () => {
  const input = {
    ...data,
    book: { ...data.book, entries: [{ key: sale.key, fee: 0, tax: null }] },
  };
  const result = reconcile(input, statement);
  expect(result.auto.warnings.join()).toContain('人工');
  expect(summarize(result).total).toMatchObject({ fees: 0, taxes: 20, unverified: true });
  expect(result.book.entries[0]).toEqual({ key: sale.key, fee: 0, tax: null });
  const missing = reconcile(data, { ...statement, sales: [{ ...payment, fee: null, tax: 0 }] });
  expect(missing.auto.entries).toEqual([{ key: sale.key, fee: null, tax: 0 }]);
  expect(summarize(missing).total).toMatchObject({ estimated: 1, pendingTax: 0 });
});

test('uses Beijing days from the 11th through the next 10th for refunds and pooled payouts', () => {
  const days = ['2028-02-10', '2028-02-11', '2028-03-10', '2028-03-11'];
  const source = {
    ...statement,
    refunds: days.map((day, i) => ({
      domain: 'b.example.com',
      day,
      amount: 100 + i,
      fee: i === 1 ? null : 0,
    })),
    payouts: days.map((day, i) => ({ day, amount: 50000 + i, fee: i === 1 ? 1000 : null })),
  };
  const result = reconcile({ ...data, book: { ...data.book, payouts: [] } }, source);
  expect(result.auto.refunds).toEqual([
    { websiteId: 'b', amount: 101, fee: null },
    { websiteId: 'b', amount: 102, fee: 0 },
  ]);
  expect(result.auto.payouts).toEqual([
    { amount: 50001, fee: 1000 },
    { amount: 50002, fee: null },
  ]);
  expect(summarize(result).total).toMatchObject({
    refunds: 203,
    pendingRefund: true,
    payout: 2000,
    estimatedPayout: true,
  });
  const manual = reconcile({ ...data, book: { ...data.book, payouts: [120000] } }, source);
  expect(manual.auto.payouts).toBeNull();
  expect(manual.auto.warnings.join()).toContain('人工录入提现');
  expect(summarize(manual).total.payout).toBe(1200);
});

test('preserves historic test charges and avoids repeating a manual refund deduction', () => {
  const adjustments = [
    { websiteId: 'a', amount: 55, note: '历史测试手续费' },
    { websiteId: 'b', amount: 250, note: '人工扣款' },
  ];
  const refunds = [domain, 'b.example.com'].map(domain => ({ domain, day, amount: 230, fee: 20 }));
  const result = reconcile(
    { ...data, book: { ...data.book, adjustments } },
    { ...statement, refunds },
  );
  expect(result.auto.refunds).toEqual([{ websiteId: 'a', amount: 230, fee: 20 }]);
  expect(result.auto.warnings.join()).toContain('人工扣款');
  expect(summarize(result).total).toMatchObject({
    adjustment: 305,
    refunds: 230,
    refundFees: 20,
    net: 1297,
  });
});

test('counts distinct failed attempts in the correct month even without a matching sale', () => {
  const fee = { domain: 'b.example.com', day, amount: 12 };
  const extraFees = [
    { ...fee, day: '2028-02-10' },
    { ...fee, day: '2028-02-11' },
    fee,
    fee,
    { ...fee, day: '2028-03-10' },
    { ...fee, day: '2028-03-11' },
  ];
  const adjustments = [{ websiteId: 'b', amount: 12, note: '历史测试手续费' }];
  const result = reconcile(
    { ...data, book: { ...data.book, adjustments } },
    { ...statement, extraFees },
  );
  expect(result.auto.extraFees).toEqual(Array(4).fill({ websiteId: 'b', amount: 12 }));
  expect(result.auto).toMatchObject({ warnings: [], matched: 1, expected: 1 });
  expect(result.book.adjustments).toEqual(adjustments);
  expect(summarize(result).total).toMatchObject({ count: 1, gross: 2000, net: 1792 });
});

test('skips manual failed payment and 3DS conflicts only for that website and flags the gap', () => {
  const extraFees = [domain, 'b.example.com'].map(domain => ({ domain, day, amount: 15 }));
  for (const note of ['交易失败手续费', '3DS 验证费', '3-D Secure fee', 'Failed payment fees']) {
    const adjustments = [{ websiteId: 'a', amount: 60, note }];
    const result = reconcile(
      { ...data, book: { ...data.book, adjustments } },
      { ...statement, extraFees },
    );
    expect(result.auto.extraFees).toEqual([{ websiteId: 'b', amount: 15 }]);
    expect(result.auto.warnings.join()).toContain('人工扣款');
    expect(summarize(result).total).toMatchObject({ net: 1777, unverified: true });
  }
});

test('leaves invalid or unassigned fees pending and keeps upstream fee warnings', () => {
  const extraFees = [
    { domain: 'hidden.example.com', day, amount: 15 },
    { domain, day, amount: -1 },
    { domain, day, amount: 1.5 },
    { domain, day: '2028-02-30', amount: 25 },
  ];
  const result = reconcile(data, { ...statement, extraFees, warnings: ['2028-02:FEE'] });
  expect(result.auto.extraFees).toEqual([]);
  expect(result.auto.warnings.join()).toContain('手续费异常');
  expect(JSON.stringify(result.auto)).not.toContain('hidden.example.com');
  expect(summarize(result).total).toMatchObject({ net: 1852, unverified: true });
});

test('ignores unknown or ambiguous domains without disclosing them', () => {
  const sites = [...data.sites, { id: 'c', domain }];
  const refunds = [{ domain: 'hidden.example.com', day, amount: 2000, fee: 10 }];
  const { auto } = reconcile({ ...data, sites }, { ...statement, refunds });
  expect(auto).toMatchObject({ entries: [], matched: 0, refunds: [] });
  expect(auto.warnings.join()).toContain('网站');
  expect(JSON.stringify(auto)).not.toContain('hidden.example.com');
});

test('rejects malformed records and flags statement sales missing in Umami', () => {
  const result = reconcile(data, {
    ...statement,
    sales: [
      { ...payment, tax: 2001 },
      { ...payment, day: '2028-03-01' },
    ],
    refunds: [
      { domain, day: '2028-02-30', amount: 150, fee: 10 },
      { domain, day, amount: 150, fee: -1 },
    ],
    payouts: [{ day, amount: 2500.5, fee: 1000 }],
  });
  expect(result.auto).toMatchObject({ matched: 0, entries: [], refunds: [], payouts: [] });
  expect(result.auto.warnings.join()).toContain('笔数不一致');
});

test('returns only translated current-month and global warnings, never raw details', () => {
  const warnings = [
    '2028-01:FEE',
    '2028-03:TAX',
    'ALL:CURRENCY',
    '2028-02:DISPUTE',
    'ALL:DISPUTE',
    '2028-02:PRIVATE:details',
    'ALL:__proto__',
    'private-text',
  ];
  const { auto } = reconcile(data, { ...statement, warnings });
  expect(auto.warnings).toEqual([
    '非美元交易未计入美元报表。',
    '有拒付待核对。',
    '账单存在异常，请核对。',
  ]);
});
