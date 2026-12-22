import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ESC_REPLAY_WEBSITE_ID, ITD_REPLAY_WEBSITE_ID } from '@/lib/esc-replay-policy';
import { parseRequest } from '@/lib/request';
import { getWebsite } from '@/queries/prisma';
import { GET, OPTIONS } from './route';

vi.mock('@/lib/request', () => ({
  parseRequest: vi.fn(),
}));

vi.mock('@/queries/prisma', () => ({
  getWebsite: vi.fn(),
}));

const parseRequestMock = vi.mocked(parseRequest);
const getWebsiteMock = vi.mocked(getWebsite);

beforeEach(() => {
  vi.clearAllMocks();
  parseRequestMock.mockResolvedValue({ error: undefined });
});
afterEach(() => vi.unstubAllEnvs());

describe('recorder config route CORS', () => {
  test('handles preflight requests', async () => {
    const response = OPTIONS();

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('x-umami-cache');
  });

  test('includes CORS headers on config responses', async () => {
    getWebsiteMock.mockResolvedValue(null as any);

    const response = await GET(new Request('http://localhost/api/websites/test/recorder'), {
      params: Promise.resolve({ websiteId: '11111111-1111-4111-8111-111111111111' }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Cache-Control')).toContain('max-age=60');
  });
});

test.each([
  [ESC_REPLAY_WEBSITE_ID, '[data-esc-replay-block]'],
  [ITD_REPLAY_WEBSITE_ID, '.rr-block'],
])(
  'config for %s is strict, uncached and fails closed until cleanup is configured',
  async (websiteId, blockSelector) => {
    getWebsiteMock.mockResolvedValue({
      recorderEnabled: true,
      replayConfig: { replayEnabled: true, maskLevel: 'moderate', heatmapEnabled: true },
    } as any);
    vi.stubEnv('CRON_SECRET', '');
    vi.stubEnv('DATABASE_URL', 'postgresql://fake:fake@localhost/test');
    vi.stubEnv('CLICKHOUSE_URL', '');
    const read = (headers = {}) =>
      GET(new Request('https://fake/api/recorder', { headers }), {
        params: Promise.resolve({ websiteId }),
      });
    const disabled = await read();
    expect(disabled.headers.get('Cache-Control')).toBe('no-store');
    expect(await disabled.json()).toMatchObject({
      enabled: false,
      replayEnabled: false,
      heatmapEnabled: false,
      maskLevel: 'strict',
    });
    vi.stubEnv('CRON_SECRET', 'fictional-cron-secret-for-isolated-tests-only');
    expect(await (await read()).json()).toMatchObject({
      enabled: true,
      sampleRate: 0.2,
      maxDuration: 300000,
      maskLevel: 'strict',
      heatmapEnabled: false,
      blockSelector,
    });
    expect(await (await read({ DNT: '1' })).json()).toEqual({ enabled: false });
    expect(await (await read({ 'Sec-GPC': '1' })).json()).toEqual({ enabled: false });
    getWebsiteMock.mockResolvedValue({
      recorderEnabled: false,
      replayConfig: { replayEnabled: true },
    } as any);
    expect(await (await read()).json()).toEqual({ enabled: false });
  },
);
