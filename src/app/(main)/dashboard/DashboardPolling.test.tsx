import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BoardRealtimeActiveUsers } from '@/app/(main)/websites/[websiteId]/realtime/BoardRealtimeActiveUsers';
import { useRealtimeQuery } from '@/components/hooks/queries/useRealtimeQuery';
import { ActiveUsers } from '@/components/metrics/ActiveUsers';
import { DashboardRevenueConversion } from './DashboardRevenueConversion';
import { useDashboardSites } from './useDashboardSites';

const get = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => ({ ingestIntervalMinutes: 20 }));
vi.mock('@/components/hooks/useApi', () => ({ useApi: () => ({ get, useQuery }) }));
vi.mock('@/components/hooks/useConfig', () => ({ useConfig: () => config }));
vi.mock('@/components/hooks/useTimezone', () => ({
  useTimezone: () => ({ formatTimezoneDate: () => '12:00' }),
}));
vi.mock('@/store/app', () => ({ useApp: selector => selector({ user: { id: 'account' } }) }));
vi.mock('@/components/hooks', async () => ({
  ...(await import('@/components/hooks/queries/useRealtimeQuery')),
  ...(await import('@/components/hooks/queries/useActiveUsersQuery')),
  useMessages: () => ({ t: x => x, labels: {} }),
}));
vi.mock('@/components/common/LoadingPanel', () => ({
  LoadingPanel: ({ children }) => children,
}));
vi.mock('@umami/react-zen', () => ({
  Column: ({ children }) => children,
  Row: ({ children }) => children,
  Text: ({ children }) => children,
  Button: ({ children, onPress }) => <button onClick={onPress}>{children}</button>,
}));

function Snapshot() {
  useDashboardSites();
  return (
    <>
      <ActiveUsers websiteId="b" allowLink={false} />
      <BoardRealtimeActiveUsers websiteId="a" />
      <DashboardRevenueConversion amount={1} revision={0} />
    </>
  );
}

function Watching() {
  useRealtimeQuery('a', { live: true });
  return null;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  config.ingestIntervalMinutes = 20;
  get.mockReset().mockImplementation(async path => {
    if (path === '/websites') return { data: [], count: 0, pageSize: 100 };
    if (path === '/dashboard/exchange-rate') return { rate: 7, date: '2026-12-01' };
    if (path === '/websites/b/active') return { visitors: 1 };
    if (path === '/websites/a/stats') return { visitors: 3 };
    if (path === '/realtime/a') return { totals: { visitors: 3 }, timestamp: Date.now() };
    throw new Error(path);
  });
});

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

test('batched views stay idle, show the reporting delay and keep manual refresh', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Snapshot />
    </QueryClientProvider>,
  );
  await advance(3_600_000);
  expect(get).toHaveBeenCalledTimes(4);
  expect(screen.getByText(/近 30 分钟已入库访客/)).toBeInTheDocument();
  expect(screen.getByText(/访问约每 20 分钟入库/)).toBeInTheDocument();
  const endAt = Date.now();
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  await advance(10);
  expect(get).toHaveBeenCalledTimes(5);
  expect(get).toHaveBeenLastCalledWith('/websites/a/stats', {
    startAt: endAt - 30 * 60_000,
    endAt,
  });
});

test('only the dedicated page polls, then pauses while hidden and after inactivity', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Watching />
    </QueryClientProvider>,
  );
  await advance(60_010);
  expect(get).toHaveBeenCalledTimes(2);
  act(() => focusManager.setFocused(false));
  await advance(600_000);
  expect(get).toHaveBeenCalledTimes(2);
  act(() => focusManager.setFocused(true));
  await advance(600_000);
  expect(get).toHaveBeenCalledTimes(3);
  fireEvent.keyDown(document, { key: 'Tab' });
  await advance(60_010);
  expect(get).toHaveBeenCalledTimes(4);
});

test('direct ingestion still uses the original realtime cadence', async () => {
  config.ingestIntervalMinutes = 0;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Watching />
    </QueryClientProvider>,
  );
  await advance(20_010);
  expect(get).toHaveBeenCalledTimes(3);
});
