import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { EVENT_TYPE } from '@/lib/constants';
import type { SaveEventArgs } from './saveEvent';
import { saveVisitBatch, type VisitItem } from './saveVisitBatch';

const { transact, tx } = vi.hoisted(() => ({
  transact: vi.fn(),
  tx: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    websiteEvent: { createManyAndReturn: vi.fn() },
    eventData: { createMany: vi.fn() },
  },
}));

vi.mock('@/lib/prisma', () => ({
  default: { client: { $transaction: transact } },
  getSchema: () => null,
}));
vi.mock('@/lib/clickhouse', () => ({ default: { enabled: false } }));
vi.mock('@/lib/kafka', () => ({ default: { enabled: false } }));

const start = new Date('2026-12-10T23:59:59.999Z');
const next = new Date('2026-12-11T00:00:00.000Z');
const event = (id: string, args: Partial<SaveEventArgs> = {}): VisitItem => ({
  id,
  args: {
    sessionId: 's1',
    websiteId: 'w1',
    visitId: 'v1',
    eventType: EVENT_TYPE.pageView,
    urlPath: '/',
    createdAt: start,
    ...args,
  },
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('DATABASE_URL', 'postgresql://localhost/test');
  vi.stubEnv('CLICKHOUSE_URL', '');
  transact.mockImplementation(callback => callback(tx));
  tx.$queryRaw.mockResolvedValue([{ id: 'w1', resetAt: null }]);
  tx.websiteEvent.createManyAndReturn.mockImplementation(({ data }) => data);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test('preserves collection time and session, visit, attribution and property mappings', async () => {
  const first = event('e1', {
    browser: 'a'.repeat(30),
    country: 'JP',
    city: 'Tokyo',
    utmSource: 'search',
    pageTitle: 't'.repeat(600),
    eventType: EVENT_TYPE.customEvent,
    eventName: 'generate_start',
    eventData: { plan: 'free', details: { count: 2 } },
  });
  const later = event('e2', { createdAt: next, eventType: EVENT_TYPE.performance, lcp: 33 });
  expect(await saveVisitBatch([later, first, first])).toEqual(['e2', 'e1']);
  expect(transact).toHaveBeenCalledOnce();
  expect(tx.$queryRaw.mock.calls[0][0].join(' ')).toMatch(/deleted_at IS NULL.*FOR SHARE/s);
  expect(tx.$executeRaw.mock.calls[0][0][0]).toContain("SET LOCAL TIME ZONE 'UTC'");
  expect(JSON.parse(tx.$executeRaw.mock.calls[1][1])).toEqual([
    {
      id: 's1',
      websiteId: 'w1',
      createdAt: start.toISOString(),
      browser: 'a'.repeat(20),
      country: 'JP',
      city: 'Tokyo',
    },
  ]);
  expect(tx.websiteEvent.createManyAndReturn).toHaveBeenCalledWith({
    skipDuplicates: true,
    select: { id: true },
    data: [
      expect.objectContaining({
        id: 'e1',
        createdAt: start,
        sessionId: 's1',
        visitId: 'v1',
        utmSource: 'search',
        pageTitle: 't'.repeat(500),
        eventName: 'generate_start',
      }),
      expect.objectContaining({ id: 'e2', createdAt: next, lcp: 33 }),
    ],
  });
  expect(tx.eventData.createMany).toHaveBeenCalledWith({
    data: [
      expect.objectContaining({
        websiteEventId: 'e1',
        createdAt: start,
        dataKey: 'plan',
        stringValue: 'free',
      }),
      expect.objectContaining({
        websiteEventId: 'e1',
        createdAt: start,
        dataKey: 'details.count',
        numberValue: 2,
      }),
    ],
  });
});

test('only adds properties for rows actually inserted, even on concurrent replay', async () => {
  const custom = { eventType: EVENT_TYPE.customEvent, eventData: { format: 'png' } };
  const items = [event('a', custom), event('b', custom)];
  tx.websiteEvent.createManyAndReturn
    .mockResolvedValueOnce([{ id: 'b' }])
    .mockResolvedValueOnce([]);
  expect(await saveVisitBatch(items)).toEqual(['a', 'b']);
  expect(await saveVisitBatch(items)).toEqual(['a', 'b']);
  expect(tx.eventData.createMany).toHaveBeenCalledOnce();
  expect(tx.eventData.createMany).toHaveBeenCalledWith({
    data: [expect.objectContaining({ websiteEventId: 'b', dataKey: 'format' })],
  });
});

test('acknowledges deleted and reset data without recreating sessions or events', async () => {
  tx.$queryRaw.mockResolvedValue([{ id: 'w1', resetAt: start }]);
  const stale = [
    event('gone', { websiteId: 'w2' }),
    event('before', { createdAt: new Date(0) }),
    event('equal'),
  ];
  expect(await saveVisitBatch(stale)).toEqual(['gone', 'before', 'equal']);
  expect(tx.$executeRaw).toHaveBeenCalledOnce(); // transaction-local time zone only
  expect(tx.websiteEvent.createManyAndReturn).not.toHaveBeenCalled();
  await saveVisitBatch([...stale, event('current', { createdAt: next })]);
  expect(tx.websiteEvent.createManyAndReturn.mock.calls[0][0].data).toEqual([
    expect.objectContaining({ id: 'current', createdAt: next }),
  ]);
});

test('does not acknowledge a site lookup, property insert or commit failure', async () => {
  const items = [event('a', { eventData: { format: 'png' } })];
  tx.$queryRaw.mockRejectedValueOnce(new Error('lookup'));
  await expect(saveVisitBatch(items)).rejects.toThrow('lookup');
  expect(tx.$executeRaw).toHaveBeenCalledOnce();
  expect(tx.$executeRaw.mock.calls[0][0][0]).toContain('SET LOCAL TIME ZONE');
  expect(tx.websiteEvent.createManyAndReturn).not.toHaveBeenCalled();
  tx.eventData.createMany.mockRejectedValueOnce(new Error('properties'));
  await expect(saveVisitBatch(items)).rejects.toThrow('properties');
  transact.mockImplementationOnce(async callback => {
    await callback(tx);
    throw new Error('commit');
  });
  await expect(saveVisitBatch(items)).rejects.toThrow('commit');
});

test.each([
  { eventName: 'purchase_success' },
  { eventData: { revenue: 10, currency: 'USD' } },
  { eventData: { revenue: 0 } },
  { distinctId: 'identified' },
  { eventType: EVENT_TYPE.linkEvent },
  { createdAt: undefined },
  { createdAt: new Date('invalid') },
])('rejects non-visit payloads before writing anything (%o)', async args => {
  await expect(saveVisitBatch([event('a'), event('b', args)])).rejects.toThrow(
    'Invalid queued visit',
  );
  expect(transact).not.toHaveBeenCalled();
});

test('empty batches leave Postgres asleep and mixed deployments cannot enqueue', async () => {
  expect(await saveVisitBatch([])).toEqual([]);
  vi.stubEnv('CLICKHOUSE_URL', 'http://localhost');
  await expect(saveVisitBatch([event('a')])).rejects.toThrow('PostgreSQL');
  expect(transact).not.toHaveBeenCalled();
});
