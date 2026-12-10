import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getUsdCnyExchangeRate } from './revenue-exchange-rate';

const quote = { date: '2026-12-10', base: 'USD', quote: 'CNY', rate: 6.6698 };
const fetchMock = vi.fn();

describe('getUsdCnyExchangeRate', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  test('fetches the latest fixed currency pair without sending revenue or identifiers', async () => {
    fetchMock.mockResolvedValue(Response.json(quote));
    const result = await getUsdCnyExchangeRate();
    expect(result).toEqual({
      ...quote,
      source: 'Frankfurter',
      fetchedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://api.frankfurter.dev/v2/rate/USD/CNY',
      {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      },
    );
  });

  test('sets a five second deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValue(Response.json(quote));
    await getUsdCnyExchangeRate();
    expect(timeout).toHaveBeenCalledWith(5000);
  });

  test.each([
    null,
    [],
    { ...quote, base: 'EUR' },
    { ...quote, quote: 'JPY' },
    { ...quote, rate: '6.6698' },
    { ...quote, rate: 0 },
    { ...quote, rate: -1 },
    { ...quote, rate: Number.NaN },
    { ...quote, rate: Number.POSITIVE_INFINITY },
    { ...quote, date: '2026-2-1' },
    { ...quote, date: '2026-02-30' },
    { ...quote, date: '2026-13-01' },
    { ...quote, date: undefined },
  ])('rejects invalid rate data %#', async data => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => data });
    await expect(getUsdCnyExchangeRate()).rejects.toThrow('Invalid exchange rate');
  });

  test('does not use an error response as a quote', async () => {
    fetchMock.mockResolvedValue(Response.json(quote, { status: 503 }));
    await expect(getUsdCnyExchangeRate()).rejects.toThrow('Exchange rate request failed');
  });

  test('propagates a timeout without fabricating a fallback quote', async () => {
    fetchMock.mockRejectedValue(new DOMException('Timeout', 'TimeoutError'));
    await expect(getUsdCnyExchangeRate()).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  test('rejects malformed JSON', async () => {
    fetchMock.mockResolvedValue(new Response('not-json'));
    await expect(getUsdCnyExchangeRate()).rejects.toThrow();
  });
});
