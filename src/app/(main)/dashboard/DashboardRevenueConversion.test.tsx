import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/components/hooks/useApi', () => ({ useApi: () => ({ get, useQuery }) }));

import { DashboardRevenueConversion } from './DashboardRevenueConversion';

const exchangeRate = {
  base: 'USD',
  quote: 'CNY',
  rate: 7.2,
  date: '2026-12-09',
  source: 'Frankfurter',
  fetchedAt: '2026-12-10T07:00:00.000Z',
};

function setup(amount = 53.3) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (value: number, revision: number) => (
    <QueryClientProvider client={client}>
      <DashboardRevenueConversion amount={value} revision={revision} />
    </QueryClientProvider>
  );
  const result = render(ui(amount, 0));
  return {
    ...result,
    client,
    update: (value: number, revision = 0) => result.rerender(ui(value, revision)),
  };
}

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue(exchangeRate);
});

test('converts the selected USD total and shows the source date without sending revenue', async () => {
  setup();
  expect(await screen.findByLabelText('按最新参考汇率折算的人民币收入')).toHaveTextContent(
    '¥383.76',
  );
  expect(screen.getByText(/1 USD = 7.2 CNY/)).toHaveTextContent('2026-12-09');
  expect(screen.getByRole('link', { name: 'Frankfurter' })).toHaveAttribute(
    'href',
    'https://frankfurter.dev/',
  );
  expect(get.mock.calls).toEqual([['/dashboard/exchange-rate']]);
});

test('recomputes on a period total change and preserves zero as a valid total', async () => {
  const { update } = setup();
  await screen.findByLabelText('按最新参考汇率折算的人民币收入');
  update(0);
  expect(screen.getByLabelText('按最新参考汇率折算的人民币收入')).toHaveTextContent('¥0.00');
  update(100);
  expect(screen.getByLabelText('按最新参考汇率折算的人民币收入')).toHaveTextContent('¥720.00');
  expect(get).toHaveBeenCalledTimes(1);
});

test('manual refresh requests a fresh rate and never presents the old rate as current', async () => {
  const { update } = setup();
  await screen.findByText(/¥383.76/);
  let resolve: (value: typeof exchangeRate) => void;
  get.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  update(53.3, 1);
  await screen.findByText('人民币汇率更新中…');
  expect(screen.queryByLabelText('按最新参考汇率折算的人民币收入')).not.toBeInTheDocument();
  await act(async () => resolve({ ...exchangeRate, rate: 7 }));
  expect(await screen.findByLabelText('按最新参考汇率折算的人民币收入')).toHaveTextContent(
    '¥373.10',
  );
  expect(get).toHaveBeenCalledTimes(2);
});

test('a failed refresh hides the stale conversion without inventing a fallback rate', async () => {
  const { client } = setup();
  await screen.findByText(/¥383.76/);
  get.mockRejectedValue(new Error('upstream unavailable'));
  await act(async () =>
    client.invalidateQueries({ queryKey: ['dashboard:revenue:exchange-rate'] }),
  );
  await waitFor(() => expect(screen.getByText('汇率暂不可用，点击刷新重试')).toBeInTheDocument());
  expect(screen.queryByLabelText('按最新参考汇率折算的人民币收入')).not.toBeInTheDocument();
});
