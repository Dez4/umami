import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { POST } from '@/app/api/ingest/batch/route';
import { saveVisitBatch } from '@/queries/sql/events/saveVisitBatch';
import { getVisitStatus, storeVisit, writerFingerprint } from './visit-buffer';
import { shouldBufferVisit } from './visit-policy';

vi.mock('@/queries/sql/events/saveVisitBatch', () => ({ saveVisitBatch: vi.fn() }));

const args = {
  websiteId: '5175c6f8-f09a-4a9c-b4c5-3f11b9c2a149',
  hostname: 'ygobuilder.com',
  urlPath: '/cards/detail',
  sessionId: randomUUID(),
  visitId: randomUUID(),
  eventType: 1,
  createdAt: new Date('2026-12-10T23:59:59.999Z'),
};
const write = vi.mocked(saveVisitBatch);
const send = vi.fn();
const queued = () => JSON.parse(send.mock.calls[0][1].body);
const receipt = (items: unknown[]) =>
  POST(
    new Request('https://test.invalid/api/ingest/batch', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  );

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'umami-psi-sepia.vercel.app');
  vi.stubEnv('DATABASE_URL', 'postgresql://localhost/test');
  vi.stubEnv('APP_SECRET', randomUUID());
  vi.stubEnv('CRON_SECRET', randomUUID());
  vi.stubEnv('CLICKHOUSE_URL', '');
  vi.stubGlobal('fetch', send);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  send.mockImplementation(async (_, init) => Response.json({ accepted: JSON.parse(init.body).id }));
  write.mockImplementation(async items => items.map(i => i.id));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test('durably accepts only on a matching receipt, authenticated envelopes survive delayed delivery', async () => {
  await storeVisit(args);
  expect(write).not.toHaveBeenCalled();
  const msg = queued();
  expect(Object.keys(msg).sort()).toEqual(['box', 'id']);
  expect(JSON.stringify(msg)).not.toContain(args.sessionId);
  expect(send.mock.calls[0][1].headers.Authorization).not.toContain(writerFingerprint());
  const tampered = { ...msg, id: randomUUID() };
  expect((await receipt([tampered])).status).toBe(401);
  expect(write).not.toHaveBeenCalled();
  vi.stubEnv('VISIT_BUFFER_DISABLED', '1');
  expect(
    shouldBufferVisit(new Request('https://test.invalid'), 'event', {
      website: args.websiteId,
      hostname: args.hostname,
    }),
  ).toBe(false);
  expect(await (await receipt([msg, tampered])).json()).toEqual({ acked: [msg.id] });
  expect(write).toHaveBeenCalledWith([{ id: msg.id, args }]);
});

test('an ambiguous acknowledgment uses the same event UUID for direct commit and later delivery', async () => {
  send.mockResolvedValueOnce(Response.json({ accepted: randomUUID() }));
  await storeVisit(args);
  const msg = queued();
  expect(write).toHaveBeenCalledWith([{ id: msg.id, args }]);
  await receipt([msg]);
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
});

test('a failed direct commit retries the identical envelope, never acknowledges a double failure', async () => {
  send.mockRejectedValueOnce(new Error());
  write.mockRejectedValueOnce(new Error());
  await storeVisit(args);
  expect(send.mock.calls[0][1].body).toEqual(send.mock.calls[1][1].body);
  send.mockRejectedValue(new Error());
  write.mockRejectedValue(new Error());
  await expect(storeVisit(args)).rejects.toThrow('not acknowledged');
  expect((await receipt([queued()])).status).toBe(503);
});

test('different sites or owners cannot reuse an encrypted message and no untrusted row reaches SQL', async () => {
  await storeVisit(args);
  vi.stubEnv('APP_SECRET', randomUUID());
  expect((await receipt([queued()])).status).toBe(401);
  expect((await receipt(Array(41).fill(queued()))).status).toBe(400);
  expect(write).not.toHaveBeenCalled();
});

test('exposes only aggregate queue status and flags lag', async () => {
  send.mockResolvedValueOnce(
    Response.json({
      accepted: 4,
      acked: 1,
      failures: 2,
      pending: 3,
      lastAckAt: null,
      oldest: Date.now() - 26 * 60000,
      extra: 'private',
    }),
  );
  expect(await getVisitStatus()).toEqual({
    accepted: 4,
    acked: 1,
    failures: 2,
    pending: 3,
    lastAckAt: null,
    late: true,
  });
});

test('only read the private counters from the fixed Worker, fail closed on extra data', async () => {
  const { getDaylightCounts } = await import('./visit-buffer');
  const row = { hour: 3600000, kind: 'page', n: 4 };
  send.mockResolvedValueOnce(Response.json({ rows: [row] }));
  expect(await getDaylightCounts()).toEqual([row]);
  const [url, options] = send.mock.calls[0];
  expect(url).toBe('https://umami-visit-buffer.psychonnj.workers.dev/v1/daylight');
  expect(options.redirect).toBe('error');
  expect(options.cache).toBe('no-store');
  for (const extra of [{ ua: 'secret' }, { hour: 1 }, { kind: 'unexpected' }, { n: -1 }]) {
    send.mockResolvedValueOnce(Response.json({ rows: [{ ...row, ...extra }] }));
    await expect(getDaylightCounts()).rejects.toThrow();
  }
  vi.stubEnv('VERCEL_ENV', 'preview');
  await expect(getDaylightCounts()).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(5);
});
