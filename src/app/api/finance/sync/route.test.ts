import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ESC_REPLAY_WEBSITE_ID } from '@/lib/esc-replay-policy';
import { POST } from './route';

const { checkAuth, findFirst, syncWaffo } = vi.hoisted(() => ({
  checkAuth: vi.fn(),
  findFirst: vi.fn(),
  syncWaffo: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ checkAuth }));
vi.mock('@/lib/prisma', () => ({
  default: { client: { $primary: () => ({ website: { findFirst } }) } },
}));
vi.mock('@/lib/load', () => ({}));
vi.mock('@/queries/prisma', () => ({}));
vi.mock('@/lib/waffo-sync', () => ({ syncWaffo }));

const admin = { authType: 'session', user: { id: 'owner', isAdmin: true } };
const ownership = {
  where: { id: ESC_REPLAY_WEBSITE_ID, userId: admin.user.id, deletedAt: null },
  select: { id: true },
};

async function run(status: number) {
  const response = await POST(
    new Request('https://example.com/api/finance/sync', { method: 'POST' }),
  );
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return response.json();
}

beforeEach(() => {
  vi.stubEnv('CLOUD_MODE', '');
  vi.resetAllMocks();
  checkAuth.mockResolvedValue(admin);
  findFirst.mockResolvedValue({ id: ESC_REPLAY_WEBSITE_ID });
  syncWaffo.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

test('cloud mode hides the endpoint before checking credentials or ownership', async () => {
  vi.stubEnv('CLOUD_MODE', '1');
  await run(404);
  expect(checkAuth).not.toHaveBeenCalled();
  expect(findFirst).not.toHaveBeenCalled();
  expect(syncWaffo).not.toHaveBeenCalled();
});

test.each([
  [null, 401],
  [{ ...admin, user: { id: 'owner', isAdmin: false } }, 403],
  [{ ...admin, user: { isAdmin: true } }, 403],
  [{ ...admin, authType: 'share' }, 403],
  [{ ...admin, authType: 'api-key' }, 403],
  [{ ...admin, shareToken: {} }, 403],
  [{ ...admin, apiKey: {} }, 403],
  [{ ...admin, passwordChangeRequired: true }, 403],
  [{ ...admin, twoFactorSetupPending: true }, 403],
])('rejects restricted sessions before merchant lookup (%#)', async (auth, status) => {
  checkAuth.mockResolvedValue(auth);
  await run(status);
  expect(findFirst).not.toHaveBeenCalled();
  expect(syncWaffo).not.toHaveBeenCalled();
});

test('administrator membership alone does not authorize the merchant feed', async () => {
  checkAuth.mockResolvedValue({ ...admin, user: { id: 'second-admin', isAdmin: true } });
  findFirst.mockResolvedValue(null);
  await run(403);
  expect(findFirst).toHaveBeenCalledWith({
    ...ownership,
    where: { ...ownership.where, userId: 'second-admin' },
  });
  expect(syncWaffo).not.toHaveBeenCalled();
});

test('only direct ownership of the active merchant website allows a manual sync', async () => {
  expect(await run(200)).toEqual({ ok: true });
  expect(findFirst).toHaveBeenCalledWith(ownership);
  expect(syncWaffo).toHaveBeenCalledExactlyOnceWith();
});

test.each(['auth', 'owner', 'sync', 'unavailable'])('hides internal %s failures', async kind => {
  const failure = new Error('private diagnostics');
  if (kind === 'auth') checkAuth.mockRejectedValue(failure);
  if (kind === 'owner') findFirst.mockRejectedValue(failure);
  if (kind === 'sync') syncWaffo.mockRejectedValue(failure);
  if (kind === 'unavailable') syncWaffo.mockResolvedValue(false);
  expect(await run(503)).toEqual({
    error: { message: 'Service unavailable', code: 'service-unavailable', status: 503 },
  });
  expect(syncWaffo).toHaveBeenCalledTimes(kind === 'auth' || kind === 'owner' ? 0 : 1);
});
