import { useEffect, useState } from 'react';
import { REALTIME_INTERVAL } from '@/lib/constants';
import type { RealtimeData } from '@/lib/types';
import { useApi } from '../useApi';
import { useConfig } from '../useConfig';

// Only an actively viewed realtime page should keep polling in batched mode.
function useWatching(watch: boolean) {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (!watch) return;
    let timer: number;
    function onActivity() {
      window.clearTimeout(timer);
      setIdle(document.hidden);
      if (!document.hidden) timer = window.setTimeout(() => setIdle(true), 150_000);
    }
    onActivity();
    document.addEventListener('visibilitychange', onActivity);
    document.addEventListener('pointerdown', onActivity);
    document.addEventListener('keydown', onActivity);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onActivity);
      document.removeEventListener('pointerdown', onActivity);
      document.removeEventListener('keydown', onActivity);
    };
  }, [watch]);

  return watch && !idle;
}

export function useRealtimeQuery(websiteId: string, { live = false } = {}) {
  const { get, useQuery } = useApi();
  const batched = !!useConfig()?.ingestIntervalMinutes;
  const watching = useWatching(batched && live && !!websiteId);
  return useQuery<RealtimeData>({
    queryKey: ['realtime', { websiteId }],
    queryFn: async () => {
      return get(`/realtime/${websiteId}`);
    },
    enabled: !!websiteId,
    refetchInterval: batched ? (watching ? 60_000 : false) : REALTIME_INTERVAL,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: batched,
  });
}
