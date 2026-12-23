import { useMutation, useQuery } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type FinanceData, fiscalMonth, periodLabel, shiftMonth } from '@/lib/finance';
import { setUser } from '@/store/app';
import { render, screen, within } from '@/test/render';
import { Finance } from './Finance';

const { get, replace } = vi.hoisted(() => ({ get: vi.fn(), replace: vi.fn() }));
vi.mock('@/components/hooks', () => ({
  useApi: () => ({ get, useQuery, useMutation }),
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
