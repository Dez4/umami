import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ parseRequest: vi.fn(), getRate: vi.fn() }));
vi.mock('@/lib/request', () => ({ parseRequest: mocks.parseRequest }));
vi.mock('@/lib/revenue-exchange-rate', () => ({ getUsdCnyExchangeRate: mocks.getRate }));

import { GET } from './route';

const quote = {
  base: 'USD',
  quote: 'CNY',
  rate: 6.6698,
  date: '2026-12-10',
  source: 'Frankfurter',
  fetchedAt: '2026-12-10T06:00:00.000Z',
};

describe('GET /api/dashboard/exchange-rate', () => {
  beforeEach(() => {
    mocks.parseRequest.mockReset().mockResolvedValue({ auth: { user: { id: 'account' } } });
    mocks.getRate.mockReset().mockResolvedValue(quote);
  });

  test('requires authentication before contacting the provider', async () => {
    mocks.parseRequest.mockResolvedValue({ error: () => new Response(null, { status: 401 }) });
    const response = await GET(new Request('https://example.com/api/dashboard/exchange-rate'));
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mocks.getRate).not.toHaveBeenCalled();
  });

  test('returns the fixed pair even when arbitrary currencies or URLs are supplied', async () => {
    const request = new Request(
      'https://example.com/api/dashboard/exchange-rate?base=EUR&url=https://other.example',
    );
    const response = await GET(request);
    expect(mocks.parseRequest).toHaveBeenCalledWith(request);
    expect(mocks.getRate).toHaveBeenCalledExactlyOnceWith();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual(quote);
  });

  test.each([new Error('invalid provider data'), new DOMException('Timeout', 'TimeoutError')])(
    'returns an uncached 503 on provider failure',
    async error => {
      mocks.getRate.mockRejectedValue(error);
      const response = await GET(new Request('https://example.com/api/dashboard/exchange-rate'));
      expect(response.status).toBe(503);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).toEqual({
        error: {
          message: 'Service unavailable',
          code: 'exchange-rate-unavailable',
          status: 503,
        },
      });
    },
  );
});
