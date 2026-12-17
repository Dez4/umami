import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  get: vi.fn(),
  userId: 'account-a',
  date: { startAt: 1000, endAt: 2000 },
  range: { isAllTime: false, dateRange: { value: '1day' }, compare: 'prev' },
  filters: {} as Record<string, string>,
}));

vi.mock('@/components/hooks/useApi', () => ({ useApi: () => ({ get: state.get, useQuery }) }));
vi.mock('@/components/hooks/useDateParameters', () => ({ useDateParameters: () => state.date }));
vi.mock('@/components/hooks/useDateRange', () => ({ useDateRange: () => state.range }));
vi.mock('@/components/hooks/useFilterParameters', () => ({
  useFilterParameters: () => state.filters,
}));
vi.mock('@/components/hooks/useModified', () => ({ useModified: () => ({ modified: 0 }) }));
vi.mock('@/components/hooks/useNavigation', () => ({
  useNavigation: () => ({
    renderUrl: (path: string, params?: Record<string, string>) =>
      params?.date ? `${path}?date=${encodeURIComponent(params.date)}` : path,
  }),
}));
vi.mock('@/components/hooks/useTimezone', () => ({
  useTimezone: () => ({ fromUtc: (date: number) => new Date(date + 8 * 60 * 60 * 1000) }),
}));
vi.mock('@/store/app', () => ({
  useApp: (selector: (state: object) => unknown) => selector({ user: { id: state.userId } }),
}));
// Currency conversion has its own query/failure tests and never gates the revenue totals.
vi.mock('./DashboardRevenueConversion', () => ({ DashboardRevenueConversion: () => null }));

import { DashboardRevenue } from './DashboardRevenue';
import { useDashboardSites } from './useDashboardSites';

const websites = ['one.example', 'two.example', 'daylightverse.com'].map((domain, index) => ({
  id: `site-${index}`,
  domain,
}));
const siteCount = websites.length;
const lastWebsite = websites[siteCount - 1];
const lastStatsPath = `/websites/${lastWebsite.id}/revenue/stats`;
const detailsLabel = `查看 ${siteCount} 站明细`;
const page = { data: websites, count: siteCount, pageSize: 100 };
const stats = (sum = 0, count = 0) => ({ sum, count, average: 999, unique_count: 999 });

function Summary() {
  const sites = useDashboardSites();
  return <DashboardRevenue sites={sites} />;
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={client}>
      <Summary />
    </QueryClientProvider>
  );
  const result = render(ui());
  return { ...result, rerender: () => result.rerender(ui()) };
}

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve: (value: T) => resolve(value) };
}

describe('DashboardRevenue', () => {
  beforeEach(() => {
    state.get.mockReset();
    state.userId = 'account-a';
    state.date = { startAt: 1000, endAt: 2000 };
    state.range = { isAllTime: false, dateRange: { value: '1day' }, compare: 'prev' };
    state.filters = {};
  });

  test('shows all configured sites including zero revenue, with weighted AOV and shared filters', async () => {
    state.filters = { country: 'US' };
    state.get.mockImplementation(async (path: string) => {
      if (path === '/websites') return page;
      if (path === '/websites/site-0/revenue/stats') return stats(10, 2);
      if (path === '/websites/site-1/revenue/stats') return stats(90, 1);
      return { sum: null, count: 0 };
    });
    const { container } = setup();
    await screen.findByText('$100.00');
    expect(screen.getByText('$33.33')).toBeInTheDocument();
    expect(container.querySelector('[data-dashboard-revenue]')).toBeInTheDocument();
    expect(screen.getByText(`${siteCount} 个站点 · USD · 跟随首页时间与筛选`)).toBeInTheDocument();
    fireEvent.click(screen.getByText(detailsLabel));
    expect(screen.getAllByRole('link')).toHaveLength(siteCount);
    const daylight = screen.getByRole('link', { name: 'daylightverse.com' });
    expect(daylight.closest('li')).toHaveTextContent('$0.00');
    expect(daylight.closest('li')).toHaveTextContent('0 笔');
    expect(screen.getAllByText('$0.00')).toHaveLength(siteCount - 2);
    expect(state.get).toHaveBeenCalledWith(lastStatsPath, {
      startAt: 1000,
      endAt: 2000,
      compare: 'prev',
      country: 'US',
      currency: 'USD',
    });
  });

  test('waits for the last site instead of displaying a partial total', async () => {
    const last = deferred<ReturnType<typeof stats>>();
    state.get.mockImplementation((path: string) => {
      if (path === '/websites') return Promise.resolve(page);
      if (path === lastStatsPath) return last.promise;
      return Promise.resolve(stats(1, 1));
    });
    const { container } = setup();
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(siteCount + 1));
    expect([...container.querySelectorAll('dd')].map(node => node.textContent)).toEqual([
      '—',
      '—',
      '—',
    ]);
    await act(async () => last.resolve(stats(1, 1)));
    await screen.findByText(`$${siteCount.toFixed(2)}`);
  });

  test('clears old totals on a date change and never combines old and new responses', async () => {
    const last = deferred<ReturnType<typeof stats>>();
    state.get.mockImplementation((path: string, params: { startAt?: number }) => {
      if (path === '/websites') return Promise.resolve(page);
      if (params.startAt === 3000 && path === lastStatsPath) return last.promise;
      return Promise.resolve(params.startAt === 3000 ? stats(2, 1) : stats(1, 1));
    });
    const { container, rerender } = setup();
    await screen.findByText(`$${siteCount.toFixed(2)}`);
    state.date = { startAt: 3000, endAt: 4000 };
    rerender();
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(siteCount * 2 + 1));
    expect([...container.querySelectorAll('dd')].map(node => node.textContent)).toEqual([
      '—',
      '—',
      '—',
    ]);
    await act(async () => last.resolve(stats(2, 1)));
    await screen.findByText(`$${(siteCount * 2).toFixed(2)}`);
    expect(screen.getByText('$2.00', { selector: 'dd' })).toBeInTheDocument();
  });

  test('names failed sites, hides totals, and retries the full batch', async () => {
    let failing = true;
    state.get.mockImplementation(async (path: string) => {
      if (path === '/websites') return page;
      if (failing && path === '/websites/site-1/revenue/stats') throw new Error('offline');
      return stats(1, 1);
    });
    const { container } = setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('two.example');
    expect([...container.querySelectorAll('dd')].map(node => node.textContent)).toEqual([
      '—',
      '—',
      '—',
    ]);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText(`$${siteCount.toFixed(2)}`);
    expect(state.get).toHaveBeenCalledTimes((siteCount + 1) * 2);
  });

  test.each(['segment', 'cohort'])(
    'blocks website-scoped %s filters without sending cross-site requests',
    key => {
      state.get.mockResolvedValue(page);
      state.filters = { [key]: 'site-specific-id' };
      setup();
      expect(screen.getByRole('status')).toHaveTextContent('暂不支持全站收入汇总');
      // The traffic cards still require the account list, never cross-site revenue.
      expect(state.get).toHaveBeenCalledTimes(1);
      expect(state.get).toHaveBeenCalledWith('/websites', expect.any(Object));
    },
  );

  test('shows only current sites when access changes, including two IDs on the same domain', async () => {
    const pair = ['East', 'West'].map(name => ({ id: name, domain: 'both.example', name }));
    state.get.mockImplementation(async (path: string) =>
      path === '/websites' ? { ...page, data: pair, count: pair.length } : stats(3, 1),
    );
    setup();
    await screen.findByText('$6.00');
    fireEvent.click(screen.getByText('查看 2 站明细'));
    for (const site of pair) {
      expect(screen.getByRole('link', { name: `both.example · ${site.name}` })).toHaveAttribute(
        'href',
        `/websites/${site.id}/revenue`,
      );
    }
    expect(screen.queryByText('daylightverse.com')).not.toBeInTheDocument();
  });

  test('never reports a subtotal if an account page fails and supports retry', async () => {
    state.get
      .mockResolvedValueOnce({ data: [websites[0]], count: 2, pageSize: 1 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (path: string) => (path === '/websites' ? page : stats(2, 1)));
    setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('站点列表加载失败');
    expect(state.get).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/站明细/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('$6.00');
  });

  test('All time covers every site and keeps its endpoint stable until an explicit refresh', async () => {
    state.range = {
      isAllTime: false,
      dateRange: { value: 'range:first-site:all' },
      compare: 'prev',
    };
    state.get.mockImplementation(async (path: string) =>
      path === '/websites' ? page : stats(1, 1),
    );
    const { rerender } = setup();
    await screen.findByText(`$${siteCount.toFixed(2)}`);
    const calls = () => state.get.mock.calls.filter(([path]) => path !== '/websites');
    expect(calls()[0][1]).toMatchObject({ startAt: 946684800000, compare: 'yoy' });
    const firstEnd = calls()[0][1].endAt;
    expect(calls().every(([, params]) => params.endAt === firstEnd)).toBe(true);
    fireEvent.click(screen.getByText(detailsLabel));
    const href = screen.getByRole('link', { name: 'two.example' }).getAttribute('href');
    expect(new URL(href, 'http://localhost').searchParams.get('date')).toBe(
      `range:${946684800000 + 8 * 60 * 60 * 1000}:${firstEnd + 8 * 60 * 60 * 1000}:all`,
    );
    rerender();
    expect(calls()).toHaveLength(siteCount);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(calls()).toHaveLength(siteCount * 2));
    expect(calls()[siteCount][1].endAt).toBeGreaterThanOrEqual(firstEnd);
  });

  test("does not reuse another account's website list or revenue cache", async () => {
    state.get.mockImplementation(async (path: string) => {
      if (path === '/websites')
        return state.userId === 'account-a' ? page : { ...page, data: [], count: 0 };
      return stats(1, 1);
    });
    const { container, rerender } = setup();
    await screen.findByText(`$${siteCount.toFixed(2)}`);
    state.userId = 'account-b';
    rerender();
    await screen.findByText(/暂无可访问的站点/);
    expect([...container.querySelectorAll('dd')].map(node => node.textContent)).toEqual([
      '—',
      '—',
      '—',
    ]);
    expect(state.get.mock.calls.filter(([path]) => path === '/websites')).toHaveLength(2);
  });
});
