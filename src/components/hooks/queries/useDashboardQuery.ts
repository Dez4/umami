import type { ReactQueryOptions } from '@/lib/types';
import { useApp } from '@/store/app';
import { useApi } from '../useApi';
import { useModified } from '../useModified';

export function useDashboardQuery(options?: ReactQueryOptions) {
  const { get, useQuery } = useApi();
  const userId = useApp(state => state.user?.id);
  const { modified } = useModified('dashboard');

  return useQuery({
    queryKey: ['dashboard', { userId, modified }],
    queryFn: () => get('/dashboard'),
    enabled: !!userId,
    ...options,
  });
}
