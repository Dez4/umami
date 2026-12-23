import { useMutation, useQuery } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type FinanceData, fiscalMonth, periodLabel, shiftMonth } from '@/lib/finance';
import { setUser } from '@/store/app';
import { render, screen, waitFor, within } from '@/test/render';
import { Finance } from './Finance';

const { get, post, replace } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('@/components/hooks', () => ({
  useApi: () => ({ get, post, useQuery, useMutation }),
  useNavigation: () => ({
    query: {},
    replaceParams: (query: { month: string }) => query.month,
    router: { replace },
  }),
  useMessages: () => ({}),
}));

const month = fiscalMonth();
const key = 'd'.repeat(64);
const fixture: FinanceData = {
  month,
  sites: [
    { id: 'a', domain: 'a.example.org' },
    { id: 'b', domain: 'b.example.org' },
  ],
  sales: [{ key, provider: 'waffo', websiteId: 'a', day: `${month}-12`, amount: 5000 }],
  otherCurrencies: [],
  book: {
    revision: 1,
    entries: [{ key, fee: 245, tax: 300 }],
    payouts: [],
    adjustments: [{ websiteId: 'a', amount: 90, note: '前期手续费' }],
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  setUser({ id: 'owner', isAdmin: true });
  get.mockImplementation(async (url, params) =>
    url === '/finance'
      ? { ...fixture, month: params.month }
      : { rate: 7, date: '2025-01-02', source: 'Frankfurter' },
  );
});
afterEach(() => setUser(null));

test('private finance data is never fetched by an ordinary user', () => {
  setUser({ id: 'other', isAdmin: false });
  render(<Finance />);
  expect(get).not.toHaveBeenCalled();
});
test('shows ledger deductions in net sales, filters zero activity and navigates to the prior period', async () => {
  const { user } = render(<Finance />);
  const table = within(await screen.findByRole('table'));
  expect(screen.getByText(periodLabel(month))).toBeVisible();
  expect(table.getByText('$50.00')).toBeVisible();
  expect(table.getByText('$43.65')).toBeVisible();
  expect(screen.getByText(/前期手续费/)).toBeVisible();
  expect(screen.getByText('已核对')).toBeVisible();
  expect(table.getByText('b.example.org')).toBeVisible();
  await user.click(screen.getByRole('checkbox'));
  expect(table.queryByText('b.example.org')).toBeNull();
  await user.click(screen.getByRole('button', { name: '上个财月' }));
  expect(replace).toHaveBeenCalledWith(shiftMonth(month, -1), { scroll: false });
});
test('shows one dated USD/CNY quote for both site rows and totals, including deductions', async () => {
  render(<Finance />);
  await screen.findByText('1 USD = 7 CNY');
  expect(screen.getByText(/2025-01-02 · Frankfurter/)).toBeVisible();
  expect(screen.getAllByText(/≈ [¥￥]350\.00/)).toHaveLength(2);
  expect(screen.getAllByText(/≈ [¥￥]305\.55/)).toHaveLength(2);
  expect(screen.getByText(/≈ [¥￥]17\.15/)).toBeVisible();
  expect(screen.getByText(/≈ [¥￥]6\.30/)).toBeVisible();
});
test('new sales are marked provisional until reconciled', async () => {
  get.mockImplementation(async (url, p) =>
    url === '/finance'
      ? { ...fixture, month: p.month, book: { revision: 0, entries: [], payouts: null } }
      : {},
  );
  render(<Finance />);
  const table = within(await screen.findByRole('table'));
  expect(table.getByText('≈ $47.55')).toBeVisible();
  expect(screen.getByText(/汇率暂不可用/)).toBeVisible();
  expect(screen.queryByText(/[¥￥]/)).toBeNull();
  expect(screen.queryByText('已核对')).toBeNull();
  expect(screen.getByText(/未确认的费用暂未扣除/)).toBeVisible();
});

const sync = { fromMonth: month, fingerprint: 'sample-public-fingerprint' };
const auto: FinanceData['auto'] = {
  asOf: '2026-12-12T15:00:00.000Z',
  matched: 1,
  expected: 1,
  warnings: [],
  entries: [{ key, fee: 100, tax: 0 }],
  payouts: [{ amount: 35000, fee: 850 }],
  refunds: [{ websiteId: 'b', amount: 390, fee: 20 }],
};
function syncedFixture(values: Partial<FinanceData> = {}) {
  get.mockImplementation(async (url, p) =>
    url === '/finance' ? { ...fixture, sync, auto, ...values, month: p.month } : {},
  );
}
test('daily sync sends only an empty object and refreshes both finance periods without fetching FX', async () => {
  let synced = false;
  get.mockImplementation(async (url, p) =>
    url === '/finance' ? { ...fixture, sync, auto: synced ? auto : undefined, month: p.month } : {},
  );
  post.mockImplementationOnce(async () => {
    synced = true;
    return { ok: true };
  });
  const { user } = render(<Finance />);
  await user.click(await screen.findByText('查看配对指纹'));
  expect(screen.getByText(sync.fingerprint)).toBeVisible();
  get.mockClear();
  await user.click(screen.getByRole('button', { name: '立即同步' }));
  expect(await screen.findByText('已匹配 1 / 1 笔')).toBeVisible();
  expect(screen.queryByText(sync.fingerprint)).toBeNull();
  expect(screen.getByText(/最近成功 .*23:00/)).toBeVisible();
  expect(post).toHaveBeenCalledExactlyOnceWith('/finance/sync', {});
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledWith('/finance', { month });
  expect(get).toHaveBeenCalledWith('/finance', { month: shiftMonth(month, -1) });
});
test('failed sync retains the previous statement and allows a retry without exposing errors', async () => {
  syncedFixture();
  post
    .mockRejectedValueOnce(new Error('internal-error-detail'))
    .mockResolvedValueOnce({ ok: true });
  const { user } = render(<Finance />);
  await user.click(await screen.findByRole('button', { name: '立即同步' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('已保留上次成功的账单');
  expect(screen.queryByText(/internal-error-detail/)).toBeNull();
  expect(screen.getByText('待核对')).toBeVisible();
  expect(screen.getByText(/最近成功/)).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('$35.15')).toBeVisible();
  await user.click(screen.getByRole('button', { name: '重试同步' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(await screen.findByRole('button', { name: '立即同步' })).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(2);
});
test('shows actual payouts even after a previous no-payout check and keeps refund-only sites visible', async () => {
  syncedFixture({ auto: { ...auto, warnings: ['有一笔费用待核实'] } });
  const { user } = render(<Finance />);
  expect(await screen.findByText('有一笔费用待核实')).toBeVisible();
  expect(screen.getByText('待核对')).toBeVisible();
  expect(screen.getByText('提现费 · 1 笔')).toBeVisible();
  await user.click(screen.getByRole('checkbox'));
  const table = within(screen.getByRole('table'));
  expect(table.getByText('b.example.org')).toBeVisible();
  expect(table.getByText('含退款费 $0.20')).toBeVisible();
  expect(table.getByText('-$4.10')).toBeVisible();
  expect(table.getByText('$8.50')).toBeVisible();
  expect(table.getByText('$35.15')).toBeVisible();
});
test('labels inferred payout fees separately from missing refund fees and suppresses server errors', async () => {
  syncedFixture({
    auto: {
      ...auto,
      payouts: [{ amount: 35000, fee: null }],
      refunds: [{ websiteId: 'b', amount: 390, fee: null }],
    },
    sync: { ...sync, error: 'internal-server-detail', lastAttempt: '2026-12-12T15:10:00Z' },
  });
  render(<Finance />);
  expect(await screen.findByRole('alert')).toHaveTextContent('23:10');
  expect(screen.queryByText(/internal-server-detail/)).toBeNull();
  const table = within(screen.getByRole('table'));
  expect(table.getByText('退款费待核')).toBeVisible();
  expect(table.getByText('含推算')).toBeVisible();
  expect(table.getByText('$10.00')).toBeVisible();
});
test('does not expose pairing or sync controls before the configured first month', async () => {
  syncedFixture({ sync: { ...sync, fromMonth: shiftMonth(month, 1) }, auto: undefined });
  render(<Finance />);
  expect(await screen.findByText(/本期使用手工账单/)).toBeVisible();
  expect(screen.queryByText(sync.fingerprint)).toBeNull();
  expect(screen.queryByRole('button', { name: '立即同步' })).toBeNull();
});
test('retains fee-only sites and displays known amounts when a separate payment still needs review', async () => {
  syncedFixture({
    sales: [{ ...fixture.sales[0], provider: 'paypal' }],
    book: { revision: 0, entries: [], payouts: null },
    auto: {
      ...auto,
      entries: [],
      payouts: [],
      refunds: [],
      extraFees: [
        { websiteId: 'b', amount: 35 },
        { websiteId: 'a', amount: 25 },
      ],
    },
  });
  const { user } = render(<Finance />);
  await user.click(await screen.findByRole('checkbox'));
  const table = within(screen.getByRole('table'));
  expect(table.getByText('b.example.org')).toBeVisible();
  expect(table.getByText('$0.35')).toBeVisible();
  expect(table.getByText('-$0.35')).toBeVisible();
  expect(table.getByText('$0.25')).toBeVisible();
  expect(table.getByText('部分待核')).toBeVisible();
  expect(screen.getByText('$0.60')).toBeVisible();
  expect(screen.queryByText('费用尚未核对')).toBeNull();
});
test('fully synced fees do not require separate manual confirmation', async () => {
  syncedFixture({ book: { revision: 0, entries: [], payouts: null } });
  render(<Finance />);
  expect(await screen.findByText('已核对')).toBeVisible();
  expect(screen.queryByText('费用尚未核对')).toBeNull();
});
