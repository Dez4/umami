import { expect, test } from 'vitest';
import { collect } from '../../integrations/pancake/supabase/functions/waffo-finance-feed/report.mjs';
import { type FinanceData, summarize } from './finance';
import { reconcile, type WaffoStatement } from './waffo-reconcile';

const createdAt = '2027-01-10T16:05:00.000Z';
const shop = { id: 'shop', website: 'https://www.example.org/home', prodEnabled: true };
const entry = {
  id: 'payment',
  testMode: false,
  status: 'succeeded',
  createdAt,
  amount: { amount: '2000', currency: 'USD' },
  pspAmountDetails: { amount: '20.00', currency: 'USD' },
  onetimeOrder: { storeId: 'shop' },
  snapshotAmountDetails: { currency: 'USD', total: '20.00', taxAmount: '2.00' },
};
const payment = {
  ...entry,
  settlementInfo: {
    feeAmount: '12.34',
    feeAmountSettlement: '1.28',
    settlementAmount: '16.72',
    settlementCurrency: 'USD',
    paymentSuccessTime: '2027-01-11 00:05:31',
  },
};
const refund = {
  ...entry,
  id: 'refund',
  payment,
  amount: { amount: '800', currency: 'USD' },
  pspAmountDetails: { amount: '8.00', currency: 'USD' },
  settlementInfo: {
    feeAmountSettlement: '1',
    settlementAmount: '-9.00',
    settlementCurrency: 'USD',
  },
};
const payout = {
  id: 'withdrawal',
  status: 'succeeded',
  createdAt,
  amount: { amount: '35000', currency: 'USD' },
};
const pages =
  (data: Record<string, unknown[]>) =>
  async (q: string, { offset }: { offset: number }) => {
    expect(q).not.toMatch(/email|buyer|metadata|invoice|accountId|mutation/i);
    const name = q.match(/rows: (\w+)/)[1];
    const rows = name === 'stores' ? [shop] : (data[name] ?? []);
    return { total: rows.length, rows: rows.slice(offset, offset + 1) };
  };
const get = async (items: Record<string, unknown[]>) =>
  (await collect(pages(items))) as WaffoStatement;

test('posts only reconciled USD rows, replays are idempotent and paid withdrawals count once', async () => {
  const report = await get({
    payments: [payment],
    refunds: [refund],
    payoutTickets: [payout, { ...payout, id: 'second', status: 'rejected' }],
  });
  expect(report.sales).toEqual([
    { domain: 'example.org', day: '2027-01-11', amount: 2000, tax: 200, fee: 128 },
  ]);
  expect(report.refunds).toEqual([
    { domain: 'example.org', day: '2027-01-11', amount: 800, fee: 100 },
  ]);
  expect(report.payouts).toEqual([{ day: '2027-01-11', amount: 35000, fee: null }]);
  expect(JSON.stringify(report)).not.toMatch(/storeId|paymentId|withdrawal|settlementInfo/);
  const ledger: FinanceData = {
    month: '2027-01',
    sites: [{ id: 'a', domain: 'example.org' }],
    sales: [
      { websiteId: 'a', amount: 2000, provider: 'pancake', key: '1'.repeat(64), day: '2027-01-11' },
    ],
    book: { revision: 0, entries: [], payouts: [] },
    otherCurrencies: [],
  };
  const first = reconcile(ledger, report);
  expect(summarize(first).total).toMatchObject({
    gross: 2000,
    fees: 128,
    taxes: 200,
    payout: 1000,
    refunds: 800,
    refundFees: 100,
    net: -228,
  });
  expect(summarize(reconcile(first, report))).toEqual(summarize(first));
  expect(ledger.book.entries).toHaveLength(0);
});

test('tax reversal and crossing midnight use confirmed net and preserve original amounts for continuity', async () => {
  const info = { ...payment.settlementInfo, paymentSuccessTime: '2027-01-12 00:00:00' };
  const report = await get({
    payments: [{ ...payment, settlementInfo: info }],
    refunds: [
      { ...refund, settlementInfo: { ...refund.settlementInfo, settlementAmount: '-8.20' } },
    ],
  });
  expect(report.sales[0]).toMatchObject({ createdDay: '2027-01-11', day: '2027-01-12' });
  expect(report.refunds[0]).toMatchObject({ amount: 720, gross: 800, fee: 100 });
});
test('pending settlements are never turned into zero fees and old months are protected', async () => {
  const report = await get({
    payments: [entry, { ...entry, id: 'old', createdAt: '2026-12-10T15:59:59Z' }],
    payoutTickets: [{ ...payout, status: 'processing' }],
  });
  expect(report.sales.map(s => s.fee)).toEqual([null]);
  expect(report.payouts).toEqual([]);
  expect(report.warnings).toEqual(['2027-01:PAYOUT']);
});
test('does not bill a duplicated failed fee twice and does not count a failed transaction as revenue', async () => {
  const extra = {
    resourceDetailRefId: 'fee',
    settlementCurrency: 'USD',
    feeAmountSettlement: '0.10',
  };
  const report = await get({
    payments: [
      { ...entry, status: 'failed', settlementInfo: extra, additionalFeeSettlements: [extra] },
    ],
  });
  expect(report.sales).toHaveLength(0);
  expect(report.extraFees).toEqual([{ day: '2027-01-11', amount: 10, domain: 'example.org' }]);
});
test('rejects test orders, inconsistent units and duplicate pages', async () => {
  await expect(get({ payments: [{ ...entry, testMode: true }] })).rejects.toThrow();
  await expect(
    get({ payments: [{ ...entry, amount: { currency: 'USD', amount: '20' } }] }),
  ).rejects.toThrow();
  await expect(get({ payments: [entry, entry] })).rejects.toThrow();
});
