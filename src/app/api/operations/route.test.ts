import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const { checkAuth, appSetting } = vi.hoisted(() => ({
  checkAuth: vi.fn(),
  appSetting: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}));

vi.mock('@/lib/auth', () => ({ checkAuth }));
vi.mock('@/lib/prisma', () => ({ default: { client: { appSetting } } }));
vi.mock('@/lib/load', () => ({}));
vi.mock('@/queries/prisma', () => ({}));

import { GET, POST } from './route';

const admin = { authType: 'session', user: { id: 'first', isAdmin: true } };
const initial = { revision: 0, goal: '', plans: [] };
const saved = { ...initial, revision: 1, goal: '目标' };
const key = 'operations:first';
const url = 'https://example.com/api/operations';

function get() {
  return GET(new Request(url));
}

function post(data: unknown = initial) {
  return POST(new Request(url, { method: 'POST', body: JSON.stringify(data) }));
}

beforeEach(() => {
  vi.stubEnv('CLOUD_MODE', '');
  vi.resetAllMocks();
  checkAuth.mockResolvedValue(admin);
  appSetting.findUnique.mockResolvedValue(null);
});

afterEach(() => vi.unstubAllEnvs());

test('reads only the signed-in administrator’s own plans', async () => {
  const first = await get();
  expect(first.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await first.json()).toEqual(initial);
  expect(appSetting.findUnique).toHaveBeenCalledWith({ where: { key } });

  checkAuth.mockResolvedValue({ ...admin, user: { id: 'second', isAdmin: true } });
  appSetting.findUnique.mockResolvedValue({ value: JSON.stringify(saved) });
  expect(await (await get()).json()).toEqual(saved);
  expect(appSetting.findUnique).toHaveBeenLastCalledWith({ where: { key: 'operations:second' } });
});

test.each([
  [null, 401],
  [{ ...admin, user: { id: 'first', isAdmin: false } }, 403],
  [{ ...admin, authType: 'share' }, 403],
  [{ ...admin, authType: 'api-key' }, 403],
  [{ ...admin, shareToken: {} }, 403],
  [{ ...admin, passwordChangeRequired: true }, 403],
  [{ ...admin, twoFactorSetupPending: true }, 403],
])('denies restricted access (%j)', async (auth, status) => {
  checkAuth.mockResolvedValue(auth);
  for (const response of [await get(), await post()]) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  }
  expect(appSetting.findUnique).not.toHaveBeenCalled();
});

test('does not expose the route in cloud mode', async () => {
  vi.stubEnv('CLOUD_MODE', '1');
  expect((await get()).status).toBe(404);
  expect((await post()).status).toBe(404);
  expect(checkAuth).not.toHaveBeenCalled();
});

test('rejects invalid input before reading any plans', async () => {
  for (const invalid of [
    { revision: -1 },
    { revision: 1.2 },
    { goal: 'a'.repeat(301) },
    { plans: {} },
  ]) {
    expect((await post({ ...initial, ...invalid })).status).toBe(400);
  }
  expect(appSetting.findUnique).not.toHaveBeenCalled();
});

test('validates site plans, strips unknown fields and persists normalized tasks with the goal', async () => {
  const plan = {
    domain: 'Example.com',
    phase: '观察中',
    goal: 'Checkout',
    cadence: 'Weekly',
    updated: '2026-12-15',
    tasks: [{ title: 'Review', kind: '计划', date: '2026-12-21', repeat: '每周', time: '09:00' }],
    extra: 'ignore',
  };
  expect(
    (await post({ revision: 0, plans: [plan, { ...plan, domain: 'example.com' }] })).status,
  ).toBe(400);
  expect(appSetting.create).not.toHaveBeenCalled();
  const response = await post({ revision: 0, plans: [plan] });
  const data = await response.json();
  expect(data).toMatchObject({
    revision: 1,
    goal: '',
    plans: [{ domain: 'example.com', tasks: [{ title: 'Review', done: [] }] }],
  });
  expect(data.plans[0]).not.toHaveProperty('extra');
  expect(appSetting.create).toHaveBeenCalledWith({ data: { key, value: JSON.stringify(data) } });
});

test('creates a first revision using the session identity and rejects concurrent creates', async () => {
  const response = await post({ ...initial, goal: ' 目标 ', userId: 'other' });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual(saved);
  expect(appSetting.create).toHaveBeenCalledWith({ data: { key, value: JSON.stringify(saved) } });
  appSetting.create.mockRejectedValue({ code: 'P2002' });
  expect((await post()).status).toBe(409);
});

test('checks the submitted revision and atomically replaces the exact stored value', async () => {
  const value = JSON.stringify(saved, null, 2);
  appSetting.findUnique.mockResolvedValue({ value });
  expect((await post()).status).toBe(409);
  expect(appSetting.updateMany).not.toHaveBeenCalled();

  appSetting.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  const next = { ...saved, revision: 2 };
  expect(await (await post(saved)).json()).toEqual(next);
  expect(appSetting.updateMany).toHaveBeenCalledWith({
    where: { key, value },
    data: { value: JSON.stringify(next) },
  });
  const conflict = await post(saved);
  expect(conflict.status).toBe(409);
  expect(conflict.headers.get('Cache-Control')).toBe('private, no-store');
});

test('never overwrites unreadable data or exposes failed storage operations', async () => {
  appSetting.findUnique.mockResolvedValueOnce({ value: 'private invalid data' });
  appSetting.create.mockRejectedValue(new Error('private database error'));
  expect((await post()).status).toBe(503);
  expect(appSetting.updateMany).not.toHaveBeenCalled();
  const response = await post();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private');
});
