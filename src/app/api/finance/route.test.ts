import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { GET, POST } from './route';

const { checkAuth, db } = vi.hoisted(() => ({
  checkAuth: vi.fn(),
  db: {
    website: { findMany: vi.fn() },
    eventData: { findMany: vi.fn() },
    appSetting: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock('@/lib/auth', () => ({ checkAuth }));
vi.mock('@/lib/prisma', () => ({ default: { client: { $primary: () => db } } }));
vi.mock('@/lib/load', () => ({}));
vi.mock('@/queries/prisma', () => ({}));

const auth = { authType: 'session', user: { id: 'admin-id', isAdmin: true } };
const url = 'https://example.com/api/finance';
const month = '2026-12';
const setting = { key: 'finance:admin-id:2026-12' };
const empty = { revision: 0, entries: [], payouts: null };
const purchased = {
  id: 'internal-revenue-id',
  eventId: 'internal-event-id',
  currency: 'usd',
  revenue: new Prisma.Decimal('3.90'),
  createdAt: new Date('2026-12-10T16:00:00Z'),
};
const site = { id: 'a', domain: 'a.example.com', revenue: [purchased] };
const prop = { websiteId: 'a', websiteEventId: purchased.eventId, stringValue: 'waffo' };

function get(period = month) {
  return GET(new Request(`${url}?month=${period}`));
}

function post(book: unknown = empty, period = month) {
  return POST(new Request(url, { method: 'POST', body: JSON.stringify({ month: period, book }) }));
}

beforeEach(() => {
  vi.stubEnv('CLOUD_MODE', '');
  vi.stubEnv('CLICKHOUSE_URL', '');
  vi.resetAllMocks();
  checkAuth.mockResolvedValue(auth);
  db.website.findMany.mockResolvedValue([site]);
  db.eventData.findMany.mockResolvedValue([prop]);
  db.appSetting.findUnique.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

test.each([
  [null, 401],
  [{ ...auth, user: { id: 'viewer', isAdmin: false } }, 403],
  [{ ...auth, authType: 'share' }, 403],
  [{ ...auth, authType: 'api-key' }, 403],
  [{ ...auth, apiKey: {} }, 403],
  [{ ...auth, shareToken: {} }, 403],
  [{ ...auth, passwordChangeRequired: true }, 403],
  [{ ...auth, twoFactorSetupPending: true }, 403],
])('blocks restricted users before querying the ledger (%j)', async (user, status) => {
  checkAuth.mockResolvedValue(user);
  for (const res of [await get(), await post()]) {
    expect(res.status).toBe(status);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  }
  expect(db.website.findMany).not.toHaveBeenCalled();
  expect(db.appSetting.findUnique).not.toHaveBeenCalled();
});

test('prevents cloud access and avoids false zeros on unsupported storage', async () => {
  vi.stubEnv('CLOUD_MODE', '1');
  expect((await get()).status).toBe(404);
  vi.stubEnv('CLOUD_MODE', '');
  vi.stubEnv('CLICKHOUSE_URL', 'configured');
  expect((await get()).status).toBe(503);
  expect(db.website.findMany).not.toHaveBeenCalled();
});

test('limits purchases to the user and active teams in a half-open Shanghai month', async () => {
  db.website.findMany.mockResolvedValue([
    {
      ...site,
      revenue: [
        purchased,
        {
          ...purchased,
          id: 'end',
          eventId: 'end-event',
          createdAt: new Date('2027-01-10T15:59:59.999Z'),
          revenue: new Prisma.Decimal('1.005'),
        },
      ],
    },
    { id: 'b', domain: 'b.example.com', revenue: [] },
  ]);
  const res = await get();
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  const data = await res.json();
  expect(db.website.findMany.mock.calls[0][0].where).toEqual({
    deletedAt: null,
    OR: [
      { userId: 'admin-id' },
      { team: { deletedAt: null, members: { some: { userId: 'admin-id' } } } },
    ],
  });
  expect(db.website.findMany.mock.calls[0][0].select.revenue.where).toEqual({
    eventName: 'purchase_success',
    revenue: { gt: 0 },
    createdAt: {
      gte: new Date('2026-12-10T16:00:00Z'),
      lt: new Date('2027-01-10T16:00:00Z'),
    },
  });
  expect(db.appSetting.findUnique).toHaveBeenCalledWith({ where: setting });
  expect(data).toEqual({
    month,
    book: empty,
    otherCurrencies: [],
    sites: [
      { id: 'a', domain: site.domain },
      { id: 'b', domain: 'b.example.com' },
    ],
    sales: [
      {
        websiteId: 'a',
        day: '2026-12-11',
        amount: 390,
        provider: 'waffo',
        key: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      {
        websiteId: 'a',
        day: '2027-01-10',
        amount: 101,
        provider: 'unknown',
        key: expect.any(String),
      },
    ],
  });
  expect(JSON.stringify(data)).not.toContain('internal-');
  expect(data.sales[0].key).not.toEqual(data.sales[1].key);
  expect((await (await get()).json()).sales).toEqual(data.sales);
});

test('keeps sites separate, never multiplies a sale by properties and flags ambiguous providers', async () => {
  db.website.findMany.mockResolvedValue([
    site,
    { ...site, id: 'b' },
    { ...site, id: 'c' },
    { ...site, id: 'd' },
    { ...site, id: 'e' },
  ]);
  db.eventData.findMany.mockResolvedValue([
    prop,
    prop,
    { ...prop, websiteId: 'b', stringValue: 'pancake' },
    { ...prop, websiteId: 'c', stringValue: 'paypal' },
    { ...prop, websiteId: 'd', stringValue: 'waffo' },
    { ...prop, websiteId: 'd', stringValue: 'paypal' },
    { ...prop, websiteId: 'e', stringValue: 'untrusted' },
  ]);
  const { sales } = await (await get()).json();
  expect(sales.map(s => s.provider)).toEqual(['waffo', 'pancake', 'paypal', 'unknown', 'unknown']);
  expect(new Set(sales.map(s => s.key)).size).toBe(5);
  expect(db.eventData.findMany.mock.calls[0][0].where).toEqual({
    dataKey: 'provider',
    websiteId: { in: ['a', 'b', 'c', 'd', 'e'] },
    websiteEventId: { in: [purchased.eventId] },
  });
});

test('excludes non-USD purchases and returns distinct currency codes', async () => {
  db.website.findMany.mockResolvedValue([
    { ...site, revenue: ['eur', 'EUR', 'JPY'].map(currency => ({ ...purchased, currency })) },
  ]);
  expect(await (await get()).json()).toMatchObject({ sales: [], otherCurrencies: ['EUR', 'JPY'] });
  expect(db.eventData.findMany).not.toHaveBeenCalled();
});

test('rejects invalid months and non-integer or oversized reconciliation entries', async () => {
  for (const period of ['2026-13', '2026-9', '2026-12-11', '']) {
    expect((await get(period)).status).toBe(400);
    expect((await post(empty, period)).status).toBe(400);
  }
  const entry = { key: 'a'.repeat(64), fee: 0, tax: null };
  for (const invalid of [
    { revision: -1 },
    { entries: [entry, entry] },
    { entries: [{ ...entry, tax: 1.1 }] },
    { entries: [{ ...entry, fee: -1 }] },
    { entries: [{ ...entry, fee: 1e13 }] },
    { payouts: [1000] },
    { payouts: [1200.5] },
  ])
    expect((await post({ ...empty, ...invalid })).status).toBe(400);
  expect(db.website.findMany).not.toHaveBeenCalled();
});

test('refuses unknown keys and tax greater than the purchase', async () => {
  const {
    sales: [{ key }],
  } = await (await get()).json();
  const entry = { key, fee: 0, tax: 391 };
  for (const invalid of [entry, { ...entry, key: 'a'.repeat(64), tax: 0 }]) {
    expect((await post({ ...empty, entries: [invalid] })).status).toBe(400);
  }
  expect(db.appSetting.create).not.toHaveBeenCalled();
});

test('saves a checked zero with a server timestamp and never overwrites concurrent creation', async () => {
  const {
    sales: [{ key }],
  } = await (await get()).json();
  const input = {
    ...empty,
    payouts: [],
    checkedAt: '2001-01-01T00:00:00.000Z',
    entries: [{ key, fee: 0, tax: 0 }],
  };
  const res = await post(input);
  const { book } = await res.json();
  expect(book).toEqual({ ...input, revision: 1, checkedAt: expect.any(String) });
  expect(book.checkedAt).not.toBe(input.checkedAt);
  expect(db.appSetting.create).toHaveBeenCalledWith({
    data: { ...setting, value: JSON.stringify(book) },
  });
  db.appSetting.create.mockRejectedValueOnce({ code: 'P2002' });
  expect((await post(input)).status).toBe(409);
});

test('filters lost access, preserves hidden notes and uses exact-value comparison for writes', async () => {
  const hidden = { key: 'b'.repeat(64), fee: 35, tax: 12 };
  const value = JSON.stringify({ ...empty, revision: 2, entries: [hidden] }, null, 2);
  db.appSetting.findUnique.mockResolvedValue({ value });
  expect((await (await get()).json()).book.entries).toEqual([]);
  expect((await post()).status).toBe(409);
  expect(db.appSetting.updateMany).not.toHaveBeenCalled();
  const changes = { ...empty, revision: 2, payouts: [5000] };
  db.appSetting.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  const { book } = await (await post(changes)).json();
  expect(book).toMatchObject({ ...changes, revision: 3 });
  const update = db.appSetting.updateMany.mock.calls[0][0];
  expect(update.where).toEqual({ ...setting, value });
  expect(JSON.parse(update.data.value)).toEqual({ ...book, entries: [hidden] });
  const conflict = await post(changes);
  expect(conflict.status).toBe(409);
  expect(conflict.headers.get('Cache-Control')).toBe('private, no-store');
});

test('adjustments only use accessible websites and do not erase inaccessible rows', async () => {
  const visible = { websiteId: 'a', amount: 250, note: 'Monthly deduction' };
  const hidden = { ...visible, websiteId: 'other' };
  const book = { ...empty, adjustments: [visible, hidden] };
  db.appSetting.findUnique.mockResolvedValue({ value: JSON.stringify(book) });
  expect((await (await get()).json()).book.adjustments).toEqual([visible]);
  expect((await post(book)).status).toBe(400);
  expect(db.appSetting.updateMany).not.toHaveBeenCalled();
  db.appSetting.updateMany.mockResolvedValueOnce({ count: 1 });
  const response = await post({ ...empty, adjustments: [visible] });
  expect((await response.json()).book.adjustments).toEqual([visible]);
  const saved = JSON.parse(db.appSetting.updateMany.mock.calls[0][0].data.value);
  expect(saved.adjustments).toEqual([visible, hidden]);
});

test('fails closed on a corrupted book or database error', async () => {
  db.appSetting.findUnique.mockResolvedValueOnce({ value: 'invalid' });
  expect((await post()).status).toBe(503);
  expect(db.appSetting.create).not.toHaveBeenCalled();
  db.website.findMany.mockRejectedValue(new Error('private database error'));
  const res = await get();
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain('private database error');
});
