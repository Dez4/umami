import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { purgeExpiredEscReplays } from '@/queries/prisma/escReplayRetention';
import { GET } from './route';

vi.mock('@/queries/prisma/escReplayRetention', () => ({ purgeExpiredEscReplays: vi.fn() }));
const secret = 'fictional-cron-secret-for-isolated-tests-only';
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CRON_SECRET', secret);
  vi.stubEnv('DATABASE_URL', 'postgresql://fake:fake@localhost/test');
  vi.stubEnv('CLICKHOUSE_URL', '');
});
afterEach(() => vi.unstubAllEnvs());
const request = (auth = true) =>
  new Request('https://fake/api/cron/esc-replay-retention', {
    headers: auth ? { authorization: `Bearer ${secret}` } : {},
  });
test('unauthenticated requests cannot cause deletion', async () => {
  expect((await GET(request(false))).status).toBe(401);
  expect(purgeExpiredEscReplays).not.toHaveBeenCalled();
});
test('configured cron returns only deletion counts and cutoff', async () => {
  vi.mocked(purgeExpiredEscReplays).mockResolvedValue({
    chunks: 3,
    bookmarks: 2,
    cutoff: '2026-12-15T04:17:00Z',
  });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({
    ok: true,
    chunks: 3,
    bookmarks: 2,
    cutoff: '2026-12-15T04:17:00Z',
  });
});
test('database errors do not disclose SQL, identifiers or secrets', async () => {
  vi.mocked(purgeExpiredEscReplays).mockRejectedValue(
    new Error('SECRET_TOKEN / SQL / fake@example.test'),
  );
  const log = vi.spyOn(console, 'log');
  const response = await GET(request());
  expect(response.status).toBe(500);
  expect(await response.text()).toBe('{"error":"Cleanup failed"}');
  expect(log).not.toHaveBeenCalled();
});
test('unsupported storage fails closed without cleanup', async () => {
  vi.stubEnv('CLICKHOUSE_URL', 'http://fake');
  expect((await GET(request())).status).toBe(503);
  expect(purgeExpiredEscReplays).not.toHaveBeenCalled();
});
