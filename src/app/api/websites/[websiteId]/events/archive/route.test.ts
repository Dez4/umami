import { beforeEach, expect, test, vi } from 'vitest';
import { lexihintId } from '@/lib/lexihint';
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

function get(websiteId = lexihintId, zone = 'Asia/Shanghai') {
  const request = new Request(
    `https://example.com/api/websites/${websiteId}/events/archive?startAt=1797811200000&endAt=1797897599999&timezone=${zone}`,
  );
  return GET(request, { params: Promise.resolve({ websiteId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  checkAuth.mockResolvedValue({ user: { id: 'reader' } });
  allowed.mockResolvedValue(true);
});

test('only an authenticated viewer of LexiHint events may read archive counts', async () => {
  expect((await get('another-site')).status).toBe(401);
  allowed.mockResolvedValueOnce(false);
  expect((await get()).status).toBe(401);
  checkAuth.mockResolvedValueOnce({ shareToken: { websiteId: lexihintId } });
  expect((await get()).status).toBe(401);
  expect((await get(lexihintId, 'Unknown/Timezone')).status).toBe(400);
  expect(rawQuery).not.toHaveBeenCalled();
});

test('keeps the selected reporting period and timezone private', async () => {
  rawQuery.mockResolvedValue([]);
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(rawQuery.mock.calls[0][1]).toEqual({
    websiteId: lexihintId,
    timezone: 'Asia/Shanghai',
    startAt: new Date(1797811200000),
    endAt: new Date(1797897599999),
  });
});
