import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { touch } from '@/components/hooks/useModified';
import { getComponentEntity } from '@/lib/boards';
import type { BoardComponentConfig } from '@/lib/types';
import { DashboardViewPage } from './DashboardViewPage';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/components/hooks/useApi', () => ({
  useApi: () => ({ ...api, useQuery, useMutation }),
}));
vi.mock('@/store/app', () => ({
  useApp: selector => selector({ user: { id: 'current' } }),
}));
vi.mock('@/components/hooks/useDateParameters', () => ({
  useDateParameters: () => ({ startAt: 1, endAt: 2 }),
}));
vi.mock('@/components/hooks/useDateRange', () => ({
  useDateRange: () => ({ dateRange: { value: '1day' } }),
}));
vi.mock('@/components/hooks/useFilterParameters', () => ({ useFilterParameters: () => ({}) }));
vi.mock('@/components/hooks/useTimezone', () => ({ useTimezone: () => ({}) }));
vi.mock('@/components/hooks/useNavigation', () => ({
  useNavigation: () => ({ renderUrl: path => path }),
}));
vi.mock('@/app/(main)/boards/BoardProvider', async () => ({
  BoardContext: (await import('react')).createContext(null),
}));
vi.mock('@/components/hooks', async () => ({
  ...(await import('@/components/hooks/useApi')),
  ...(await import('@/components/hooks/useModified')),
  ...(await import('@/components/hooks/useNavigation')),
  ...(await import('@/components/hooks/queries/useDashboardQuery')),
  ...(await import('@/components/hooks/context/useBoard')),
  useMessages: () => ({ t: x => x, labels: {}, messages: { emptyDashboard: 'empty' } }),
}));
vi.mock('@/app/(main)/boards/boardComponentRegistry', () => ({
  getComponentDefinition: () => ({}),
}));
vi.mock('@/app/(main)/boards/[boardId]/BoardControls', () => ({ BoardControls: () => null }));
vi.mock('@/app/(main)/boards/[boardId]/BoardViewColumn', () => ({
  BoardViewColumn: ({ component }: { component: BoardComponentConfig }) => (
    <span>
      {component.type}-{getComponentEntity(component).entityId}
    </span>
  ),
}));
vi.mock('./DashboardViewHeader', () => ({ DashboardViewHeader: () => null }));
vi.mock('./DashboardRevenueConversion', () => ({ DashboardRevenueConversion: () => null }));
vi.mock('@umami/react-zen', () => ({
  Column: ({ children }) => children,
  Box: ({ children }) => children,
  Row: ({ children }) => children,
  Loading: () => null,
  useToast: () => ({}),
}));
vi.mock('@/components/common/Empty', () => ({ Empty: () => null }));

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

test('the homepage syncs both lists on add, foreground and polling without ever saving the board', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false } },
  });
  const saved = {
    type: 'dashboard',
    parameters: {
      rows: [
        {
          id: 'saved',
          columns: [{ id: 'existing', component: { type: 'WebsiteMetricsBar', websiteId: 'a' } }],
        },
        {
          id: 'chart',
          columns: [{ id: 'chart-a', component: { type: 'WebsiteChart', websiteId: 'a' } }],
        },
      ],
    },
  };
  let sites = [{ id: 'a', domain: 'a.example' }];
  api.get.mockImplementation(async (path: string) => {
    if (path === '/dashboard') return saved;
    if (path === '/websites') return { data: sites, count: sites.length, pageSize: 100 };
    if (path.endsWith('/revenue/stats')) return { sum: null, count: 0 };
    throw new Error(path);
  });
  const listCalls = () => api.get.mock.calls.filter(([path]) => path === '/websites').length;
  render(
    <QueryClientProvider client={client}>
      <DashboardViewPage />
    </QueryClientProvider>,
  );
  await screen.findByText('查看 1 站明细');
  expect(screen.getAllByText('WebsiteMetricsBar-a')).toHaveLength(1);
  expect(listCalls()).toBe(1);

  sites = [...sites, { id: 'b', domain: 'b.example' }];
  act(() => touch('websites'));
  await screen.findByText('查看 2 站明细');
  expect(screen.getByText('b.example')).toHaveAttribute('href', '/websites/b/revenue');
  expect(screen.getAllByText('WebsiteMetricsBar-b')).toHaveLength(1);

  sites = [{ id: 'b', domain: 'new.example' }];
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await screen.findByText('new.example');
  expect(screen.queryByText('WebsiteMetricsBar-a')).not.toBeInTheDocument();
  expect(screen.queryByText('a.example')).not.toBeInTheDocument();
  expect(screen.getByText('WebsiteChart-a')).toBeInTheDocument();

  sites = [...sites, { id: 'c', domain: 'c.example' }];
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  await screen.findByText('c.example');
  expect(screen.getAllByText('WebsiteMetricsBar-c')).toHaveLength(1);
  expect(listCalls()).toBe(4);
  expect(api.post).not.toHaveBeenCalled();
});
