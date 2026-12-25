import { Column, Text } from '@umami/react-zen';
import { LoadingPanel } from '@/components/common/LoadingPanel';
import { useActiveUsersQuery, useMessages } from '@/components/hooks';
import { useConfig } from '@/components/hooks/useConfig';
import { REALTIME_INTERVAL, REALTIME_RANGE } from '@/lib/constants';
import { SnapshotNote } from './SnapshotNote';

export function BoardRealtimeActiveUsers({ websiteId }: { websiteId: string }) {
  const { t, labels } = useMessages();
  const batched = !!useConfig()?.ingestIntervalMinutes;
  // A 5-minute online window would miss most batches.
  const query = useActiveUsersQuery(
    websiteId,
    { refetchInterval: batched ? false : REALTIME_INTERVAL, refetchOnWindowFocus: batched },
    batched ? REALTIME_RANGE : undefined,
  );
  const { data, isLoading, error } = query;
  const count = data?.visitors ?? 0;

  return (
    <LoadingPanel data={data} isLoading={isLoading} error={error} minHeight="136px">
      <Column alignItems="center" justifyContent="center" height="100%" gap="2">
        <Text size="6xl" weight="bold">
          {count}
        </Text>
        <Text size="sm" color="muted">
          {batched ? `近 ${REALTIME_RANGE} 分钟已入库访客` : t(labels.online)}
        </Text>
        {batched && <SnapshotNote query={query} />}
      </Column>
    </LoadingPanel>
  );
}
