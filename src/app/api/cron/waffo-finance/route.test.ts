import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { syncWaffo } from '@/lib/waffo-sync';
import { GET } from './route';

vi.mock('@/lib/waffo-sync', () => ({ syncWaffo: vi.fn() }));
const secret = 'fictional-cron-authorization-for-isolated-tests';
const bearer = `Bearer ${secret}`;
const sync = vi.mocked(syncWaffo);

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', secret);
  sync.mockReset().mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

async function run(status: number, authorization?: string) {
  const response = await GET(
    new Request('https://example.com/api/cron/waffo-finance', {
      headers: authorization ? { authorization } : {},
    }),
  );
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ ok: status === 200 });
}

test.each([undefined, secret, `Basic ${secret}`, `${bearer}x`, `${bearer.slice(0, -1)}x`])(
  'missing or incorrect bearer cannot start a scheduled sync (%#)',
  async authorization => {
    await run(401, authorization);
    expect(sync).not.toHaveBeenCalled();
  },
);

test.each(['', 'x'.repeat(31)])(
  'absent or short configured secret fails closed (%#)',
  async value => {
    vi.stubEnv('CRON_SECRET', value);
    await run(401, `Bearer ${value}`);
    expect(sync).not.toHaveBeenCalled();
  },
);

test('valid cron authorization triggers one sync and returns only its success flag', async () => {
  await run(200, bearer);
  expect(sync).toHaveBeenCalledExactlyOnceWith();
});

test.each(['unavailable', 'exception'])('hides sync failure details (%s)', async kind => {
  if (kind === 'unavailable') sync.mockResolvedValue(false);
  else sync.mockRejectedValue(new Error(`private diagnostics ${secret}`));
  await run(503, bearer);
  expect(sync).toHaveBeenCalledExactlyOnceWith();
});
