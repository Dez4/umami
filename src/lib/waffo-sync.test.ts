import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WaffoStatement } from './waffo-reconcile';
import { getWaffoSync, syncWaffo } from './waffo-sync';

const db = vi.hoisted(() => ({ findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: { client: { $primary: () => ({ appSetting: db }) } } }));

const secret = 'fictional-configuration-for-isolated-unit-tests';
const reader = createHmac('sha256', secret)
  .update('umami:waffo-finance-feed:reader:v1')
  .digest('hex');
const fingerprint = createHash('sha256').update(reader).digest('hex');
const send = vi.fn<typeof fetch>();
const day = '2026-12-11';
const sale = { day, domain: 'test.example.com', amount: 390, fee: 66, tax: 0 };
const refund = { day, domain: sale.domain, amount: 70, fee: 0 };
const payout = { day, amount: 5000, fee: 1000 };
const extraFee = { day, domain: sale.domain, amount: 10 };
const source: WaffoStatement = {
  asOf: '2026-12-10T16:00:00.000Z',
  fromMonth: '2026-12',
  sales: [sale, sale],
  refunds: [refund],
  extraFees: [extraFee, extraFee],
  payouts: [payout],
  warnings: ['2026-12:REFUND', 'ALL:OTHER_CODE'],
};
let stored: string | undefined;

function advance(ms = 60_000) {
  vi.setSystemTime(Date.now() + ms);
}
async function initialSync() {
  send.mockResolvedValueOnce(Response.json(source));
  expect(await syncWaffo()).toBe(true);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(source.asOf));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('CLOUD_MODE', '');
  vi.stubEnv('CLICKHOUSE_URL', '');
  vi.stubEnv('DATABASE_URL', 'postgresql://localhost/fixture');
  vi.stubEnv('CRON_SECRET', secret);
  vi.stubGlobal('fetch', send);
  vi.resetAllMocks();
  stored = undefined;
  db.findUnique.mockImplementation(async () => (stored ? { value: stored } : null));
  db.create.mockImplementation(async ({ data }) => {
    if (stored) throw new Error('duplicate');
    stored = data.value;
  });
  db.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.value !== stored) return { count: 0 };
    stored = data.value;
    return { count: 1 };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ['VERCEL_ENV', 'preview'],
  ['VERCEL_ENV', ''],
  ['NODE_ENV', 'development'],
  ['CLOUD_MODE', '1'],
  ['CLICKHOUSE_URL', 'enabled'],
  ['DATABASE_URL', ''],
  ['CRON_SECRET', ''],
  ['CRON_SECRET', 'x'.repeat(31)],
])('disabled configuration does not read or write data (%s)', async (name, value) => {
  vi.stubEnv(name, value);
  expect(await getWaffoSync()).toEqual({});
  expect(await syncWaffo()).toBe(false);
  expect(db.findUnique).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('only the fingerprint is available before setup, including after reader rotation', async () => {
  expect(await getWaffoSync()).toEqual({ sync: { fromMonth: '2026-12', fingerprint } });
  vi.stubEnv('CRON_SECRET', `${secret}-rotated`);
  expect((await getWaffoSync()).sync.fingerprint).not.toBe(fingerprint);
  expect(send).not.toHaveBeenCalled();
});

test('sends only a derived reader to the fixed endpoint and persists the strict statement', async () => {
  await initialSync();
  expect(send).toHaveBeenCalledWith(
    'https://dodwqfzdvpbftzqsycft.supabase.co/functions/v1/waffo-finance-feed',
    {
      method: 'POST',
      body: '{}',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-finance-reader': reader },
      signal: expect.anything(),
    },
  );
  const result = await getWaffoSync();
  expect(result).toEqual({
    sync: { fingerprint, fromMonth: '2026-12', lastAttempt: source.asOf },
    source,
  });
  for (const text of [stored, JSON.stringify(result)]) {
    expect(text).not.toContain(reader);
    expect(text).not.toContain(secret);
  }
  expect(await syncWaffo()).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
});

test.each([
  { fromMonth: '2026-11' },
  { asOf: '2026-12-10T16:02:00Z' },
  { asOf: '2026-12-10T15:59:59Z' },
  { unexpected: 'ignored?' },
  { warnings: ['ALL:some unsafe text'] },
  { sales: [{ ...sale, customer: 'unexpected' }] },
  { sales: [{ ...sale, day: '2026-12-10' }] },
  { sales: [{ ...sale, day: '2026-12-12' }] },
  { sales: [{ ...sale, tax: sale.amount + 1 }] },
  { sales: [{ ...sale, amount: 3.9 }] },
  { sales: [{ ...sale, domain: 'unsafe@example.com' }] },
  { sales: [{ ...sale, fee: -1 }] },
  { sales: [{ ...sale, fee: undefined }] },
  { sales: [{ ...sale, tax: undefined }] },
  { refunds: [{ ...refund, amount: 0 }] },
  { extraFees: [{ ...extraFee, fee: 0 }] },
  { extraFees: [{ ...extraFee, amount: -1 }] },
  { payouts: [{ ...payout, fee: payout.amount + 1 }] },
])('rejects invalid feeds before saving financial data (%#)', async patch => {
  send.mockResolvedValueOnce(Response.json({ ...source, ...patch }));
  expect(await syncWaffo()).toBe(false);
  const result = await getWaffoSync();
  expect(result.source).toBeUndefined();
  expect(result.sync.error).toBeTruthy();
  expect(result.sync.fingerprint).toBe(fingerprint);
});

test.each([
  { sales: [sale] },
  { sales: [sale, { ...sale, domain: 'other.example.com' }] },
  { sales: [sale, { ...sale, amount: 350 }] },
  { sales: [sale, { ...sale, day: '2026-12-12' }] },
  { sales: [sale, { ...sale, fee: null }] },
  { sales: [sale, { ...sale, tax: null }] },
  { refunds: [] },
  { refunds: [{ ...refund, fee: null }] },
  { extraFees: undefined },
  { extraFees: [extraFee] },
  { extraFees: [extraFee, { ...extraFee, domain: 'other.example.com' }] },
  { payouts: [] },
  {
    payouts: [
      { ...payout, fee: null },
      { ...payout, amount: 5100 },
    ],
  },
])('never removes rows or loses known amounts in a bucket (%#)', async patch => {
  await initialSync();
  advance(86400_000);
  send.mockResolvedValueOnce(
    Response.json({ ...source, ...patch, asOf: new Date().toISOString() }),
  );
  expect(await syncWaffo()).toBe(false);
  const result = await getWaffoSync();
  expect(result.source).toEqual(source);
  expect(result.sync.error).toContain('不完整');
});

test('accepts new rows and resolved fees but rejects rollback to an earlier asOf', async () => {
  await initialSync();
  advance();
  const pending = { ...sale, fee: null };
  const added = { ...source, sales: [pending, sale, sale], asOf: new Date().toISOString() };
  send.mockResolvedValueOnce(Response.json(added));
  expect(await syncWaffo()).toBe(true);
  advance();
  const resolved = { ...added, sales: [sale, sale, sale], asOf: new Date().toISOString() };
  send.mockResolvedValueOnce(Response.json(resolved));
  expect(await syncWaffo()).toBe(true);
  advance();
  send.mockResolvedValueOnce(Response.json({ ...resolved, asOf: added.asOf }));
  expect(await syncWaffo()).toBe(false);
  expect((await getWaffoSync()).source).toEqual(resolved);
});

test('time out, malformed JSON, and HTTP failures remain private and retryable', async () => {
  await initialSync();
  send
    .mockRejectedValueOnce(new Error(reader))
    .mockResolvedValueOnce(new Response(secret, { status: 403 }))
    .mockResolvedValueOnce(new Response(secret));
  for (let i = 0; i < 3; i++) {
    advance();
    expect(await syncWaffo()).toBe(false);
    expect(await syncWaffo()).toBe(false);
    const result = await getWaffoSync();
    expect(result.source).toEqual(source);
    expect(result.sync.error).toContain('失败');
    expect(result.sync.lastAttempt).toBe(new Date().toISOString());
    expect(stored + JSON.stringify(result)).not.toContain(secret);
    expect(stored + JSON.stringify(result)).not.toContain(reader);
  }
  expect(send).toHaveBeenCalledTimes(4);
  advance();
  await initialSync();
  expect((await getWaffoSync()).sync.error).toBeUndefined();
});

test('flags stale data even if no new attempt has been made, never refreshes from stale data', async () => {
  await initialSync();
  advance(36 * 3600_000);
  expect((await getWaffoSync()).sync.error).toContain('36');
  send.mockResolvedValueOnce(Response.json(source));
  expect(await syncWaffo()).toBe(false);
  expect((await getWaffoSync()).sync.error).toContain('36');
});

test('competing initial creates, updates and delayed writes cannot overwrite another lease', async () => {
  send.mockResolvedValueOnce(Response.json(source));
  expect((await Promise.all([syncWaffo(), syncWaffo()])).sort()).toEqual([false, true]);
  expect(send).toHaveBeenCalledTimes(1);
  advance();
  const newer = { ...source, asOf: new Date().toISOString(), payouts: [payout, payout] };
  send.mockImplementationOnce(async () => {
    advance();
    send.mockResolvedValueOnce(Response.json(newer));
    await syncWaffo();
    return Response.json(source);
  });
  expect(await Promise.all([syncWaffo(), syncWaffo()])).toEqual([false, false]);
  expect(send).toHaveBeenCalledTimes(3);
  expect((await getWaffoSync()).source).toEqual(newer);
});

test('database errors leave a recoverable lease and never expose internal details', async () => {
  send.mockResolvedValueOnce(Response.json(source));
  db.updateMany.mockRejectedValueOnce(new Error(secret));
  expect(await syncWaffo()).toBe(false);
  advance();
  expect((await getWaffoSync()).sync.error).toContain('失败');
  await initialSync();
  db.findUnique.mockRejectedValueOnce(new Error(secret));
  const result = await getWaffoSync();
  expect(result.sync.error).toContain('无法读取');
  expect(JSON.stringify(result)).not.toContain(secret);
});
