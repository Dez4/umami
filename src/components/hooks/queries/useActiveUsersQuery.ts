import type { ReactQueryOptions } from '@/lib/types';
import { useApi } from '../useApi';

export function useActiveUsersQuery(
  websiteId: string,
  options?: ReactQueryOptions,
  lookbackMinutes?: number,
) {
  const { get, useQuery } = useApi();
  return useQuery<any>({
    queryKey: lookbackMinutes
      ? ['websites:recent-visitors', websiteId, lookbackMinutes]
      : ['websites:active', websiteId],
    queryFn: () => {
      if (!lookbackMinutes) return get(`/websites/${websiteId}/active`);
      // Count distinct visitors over the full window, not once per minute.
      const endAt = Date.now();
      return get(`/websites/${websiteId}/stats`, {
        startAt: endAt - lookbackMinutes * 60_000,
        endAt,
      });
    },
    enabled: !!websiteId,
    ...options,
  });
}
