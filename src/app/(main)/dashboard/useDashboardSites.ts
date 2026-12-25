import { useState } from 'react';
import { useApi } from '@/components/hooks/useApi';
import { useConfig } from '@/components/hooks/useConfig';
import { useModified } from '@/components/hooks/useModified';
import { useApp } from '@/store/app';
import { loadRevenueWebsites } from './dashboardRevenueData';

// One account-scoped snapshot for both the traffic cards and the revenue breakdown.
export function useDashboardSites(enabled = true) {
  const { get, useQuery } = useApi();
  const batched = !!useConfig()?.ingestIntervalMinutes;
  const userId = useApp(state => state.user?.id);
  const { modified } = useModified('websites');
  const [revision, setRevision] = useState(0);
  const query = useQuery({
    queryKey: ['dashboard:websites', userId, modified, revision],
    queryFn: () => loadRevenueWebsites(get, 'createdAt'),
    enabled: enabled && !!userId,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: batched ? false : 60_000,
    refetchIntervalInBackground: false,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === userId ? previous : undefined,
    retry: false,
  });

  return {
    userId,
    websites: query.data ?? [],
    loading: query.isPending || query.isPlaceholderData,
    error: query.isError,
    revision,
    refresh: () => setRevision(value => value + 1),
  };
}
