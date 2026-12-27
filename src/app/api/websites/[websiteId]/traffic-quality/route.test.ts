import { beforeEach, expect, test, vi } from 'vitest';
import { type TrafficRow, trafficQuality, trendclipId } from '@/lib/trendclip-traffic';
import { GET } from './route';

const { checkAuth, allowed, rawQuery } = vi.hoisted(() => ({
  checkAuth: vi.fn(),
  allowed: vi.fn(),
  rawQuery: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ checkAuth }));
vi.mock('@/lib/prisma', () => ({ default: { rawQuery } }));
vi.mock('@/lib/load', () => ({}));
vi.mock('@/queries/prisma', () => ({}));
vi.mock('@/permissions', () => ({ canViewWebsiteSection: allowed }));

const base = Date.UTC(2026, 11, 23, 17, 50, 34);
const from = new Date(base);
const to = new Date(base + 86400000);
const burst: TrafficRow[] = [
  0, 572, 198135, 199576, 205193, 321291, 322480, 401312, 405998, 406701,
].map((ms, i) => ({
  at: new Date(base + ms),
  session: `visit-${i}`,
  path: i < 7 ? `/blog/${i}` : ['/pricing', '/about', '/contact'][i - 7],
  signature: 'browser|os|device|lang',
  eligible: true,
}));

function get(websiteId = trendclipId, end = +to) {
  const request = new Request(
    `https://example.com/api/websites/${websiteId}/traffic-quality?startAt=${base}&endAt=${end}`,
  );
  return GET(request, { params: Promise.resolve({ websiteId }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  checkAuth.mockResolvedValue({ user: { id: 'reader' } });
  allowed.mockResolvedValue(true);
});

test('only authenticated TrendClip overview readers may compare totals', async () => {
  expect((await get('another-site')).status).toBe(401);
  allowed.mockResolvedValueOnce(false);
  expect((await get()).status).toBe(401);
  checkAuth.mockResolvedValueOnce({ shareToken: { websiteId: trendclipId } });
  expect((await get()).status).toBe(401);
  expect((await get(trendclipId, base - 1)).status).toBe(400);
  expect(rawQuery).not.toHaveBeenCalled();
});

test('replays a December burst alongside ordinary views and returns only aggregates', async () => {
  const ordinary = Array.from({ length: 42 }, (_, i) => ({
    ...burst[0],
    session: `normal-${i}`,
    at: new Date(base + (i + 1) * 1200000),
    path:
      i < 20
        ? `/blog/${i}`
        : ['/pricing', '/template/example', '/ai-kissing-video-generator'][i - 20] || '/',
  }));
  rawQuery.mockResolvedValue([...ordinary, ...burst]);
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(allowed).toHaveBeenCalledWith(expect.anything(), trendclipId, 'overview');
  const [sql, parameters] = rawQuery.mock.calls[0];
  expect(parameters).toEqual({ websiteId: trendclipId, startAt: from, endAt: to });
  expect(sql).not.toMatch(/\b(update|insert|delete|truncate|drop)\b/i);
  expect(await response.json()).toEqual({
    raw: { visitors: 52, views: 52, guides: 27, tools: 2, pricing: 2 },
    filtered: { visitors: 42, views: 42, guides: 20, tools: 2, pricing: 1 },
    batches: [{ start: base, end: base + 406701, count: 10 }],
  });
});

test('an anonymous single hit, common path, missing metadata or regular timing never suffice', () => {
  for (const rows of [
    burst.slice(0, 1),
    burst.slice(0, 7),
    burst.map(r => ({ ...r, path: '/' })),
    burst.map(r => ({ ...r, signature: null })),
    burst.map((r, i) => ({ ...r, signature: `browser-${i % 2}` })),
    burst.map((r, i) => ({ ...r, at: new Date(base + 3000 * i) })),
    burst.map((r, i) => ({ ...r, at: new Date(base + Math.floor(i / 2) * 610000 + i) })),
  ]) {
    const report = trafficQuality(rows, from, to);
    expect(report.filtered).toEqual(report.raw);
    expect(report.batches).toEqual([]);
  }
});

test('visitors with interactions or conversions stay in both counts even during a burst', () => {
  const active = { ...burst[0], session: 'active', eligible: false };
  const report = trafficQuality([...burst, active, { ...active, path: '/pricing' }], from, to);
  expect(report.filtered).toMatchObject({ visitors: 1, views: 2, pricing: 1 });
  expect(report.raw).toMatchObject({ visitors: 11, views: 12 });
});

test('use adjacent traffic to classify a burst but report only the selected interval', () => {
  const report = trafficQuality(burst, burst[7].at, burst[8].at);
  expect(report.batches).toEqual([{ start: +burst[7].at, end: +burst[8].at, count: 2 }]);
  expect(report.raw.views).toBe(2);
  expect(report.filtered.views).toBe(0);
});
