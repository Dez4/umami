export interface RevenueExchangeRate {
  base: 'USD';
  quote: 'CNY';
  rate: number;
  date: string;
  source: 'Frankfurter';
  fetchedAt: string;
}

const RATE_URL = 'https://api.frankfurter.dev/v2/rate/USD/CNY';

export async function getUsdCnyExchangeRate(): Promise<RevenueExchangeRate> {
  // Fetch only the fixed currency pair. Revenue and website data never leave Umami.
  const response = await fetch(RATE_URL, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Exchange rate request failed');

  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid exchange rate');
  }
  const { base, quote, rate, date } = data as Record<string, unknown>;
  if (
    base !== 'USD' ||
    quote !== 'CNY' ||
    typeof rate !== 'number' ||
    !Number.isFinite(rate) ||
    rate <= 0 ||
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date)
  ) {
    throw new Error('Invalid exchange rate');
  }
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid exchange rate date');
  }

  return { base, quote, rate, date, source: 'Frankfurter', fetchedAt: new Date().toISOString() };
}
