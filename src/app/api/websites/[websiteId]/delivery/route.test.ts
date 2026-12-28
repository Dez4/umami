import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { daylightId, deliveryReport, hourMs } from '@/lib/daylight-delivery';
import { GET } from './route';

const { checkAuth, allowed, rawQuery, read } = vi.hoisted(() => ({
  checkAuth: vi.fn(),
  allowed: vi.fn(),
  rawQuery: vi.fn(),
  read: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ checkAuth }));
vi.mock('@/lib/prisma', () => ({ default: { rawQuery } }));
vi.mock('@/lib/load', () => ({}));
vi.mock('@/queries/prisma', () => ({}));
vi.mock('@/lib/visit-buffer', () => ({ getDaylightCounts: read }));
vi.mock('@/permissions', () => ({ canViewWebsiteSection: allowed }));
const admin = { authType: 'session', user: { id: 'owner', isAdmin: true } };
const t = Date.UTC(2026, 11, 29, 8);
const get = (websiteId = daylightId) =>
  GET(new Request(`https://example.test/api/websites/${websiteId}/delivery`), {
    params: Promise.resolve({ websiteId }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(t + 5 * 60_000);
  checkAuth.mockResolvedValue(admin);
  allowed.mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

test('private administrator session and site access are required', async () => {
  for (const user of [
    { ...admin, shareToken: {} },
    { ...admin, apiKey: true },
    { ...admin, authType: 'apikey' },
    { ...admin, user: { id: 'other' } },
  ]) {
    checkAuth.mockResolvedValueOnce(user);
    expect((await get()).status).toBe(403);
  }
  expect((await get('another')).status).toBe(403);
  allowed.mockResolvedValueOnce(false);
  expect((await get()).status).toBe(403);
  expect(rawQuery).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
test('read only, hourly counts for the intended site and hostname, no raw rows', async () => {
  read.mockResolvedValue([
    { hour: t, kind: 'action', n: 2 },
    { hour: t, kind: 'bot', n: 1 },
  ]);
  rawQuery.mockResolvedValue([{ hour: t, pages: 0, actions: 1, private: 'private-marker' }]);
  const res = await get();
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  const report = await res.json();
  expect(report.rows.length).toBe(24);
  expect(report.rows[0]).toMatchObject({
    proxy: { action: 2, bot: 1 },
    pages: 0,
    actions: 1,
    pending: true,
    mismatch: false,
  });
  expect(report.rows[1].proxy).toBeNull();
  expect(JSON.stringify(report)).not.toContain('private-marker');
  const [sql, params] = rawQuery.mock.calls[0];
  expect(sql).toContain("hostname='daylightverse.com'");
  expect(sql).not.toMatch(/\b(insert|update|delete|session_id|visit_id|event_name)\b/i);
  expect(params.websiteId).toBe(daylightId);
  expect(sql).toContain('to_timestamp({{endAt::float8}} / 1000)');
  expect(params.endAt).toEqual(t + 5 * 60_000);
  expect(params.startAt).toBe(t - 23 * hourMs);
});
test('counter outage is distinct from zero, DB failure never fabricates results', async () => {
  read.mockRejectedValue(Error('private'));
  rawQuery.mockResolvedValue([{ hour: t, pages: 3, actions: 1 }]);
  const report = await (await get()).json();
  expect(report.available).toBe(false);
  expect(report.rows[0]).toMatchObject({ proxy: null, pages: 3, actions: 1, mismatch: false });
  rawQuery.mockRejectedValue(Error('private'));
  expect((await get()).status).toBe(503);
});
test('exclude partial and grace hours, detect late or unmatched page and action independently', () => {
  const counts = [
    { hour: t - 4 * hourMs, kind: 'page' as const, n: 1 },
    { hour: t - hourMs, kind: 'page' as const, n: 1 },
  ];
  const db = [{ hour: t - hourMs, pages: 0, actions: 1 }];
  const now = deliveryReport(t + 24 * 60_000, counts, db);
  expect(now.rows[4]).toMatchObject({ partial: true, mismatch: false });
  expect(now.rows[1]).toMatchObject({ pending: true, mismatch: false });
  expect(deliveryReport(t + 25 * 60_000, counts, db).rows[1].mismatch).toBe(true);
  expect(
    deliveryReport(t + 25 * 60_000, counts, [{ hour: t - hourMs, pages: 1, actions: 0 }]).rows[1]
      .mismatch,
  ).toBe(false);
});
