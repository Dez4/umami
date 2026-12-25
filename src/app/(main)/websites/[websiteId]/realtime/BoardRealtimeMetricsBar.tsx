import { LoadingPanel } from '@/components/common/LoadingPanel';
import { useRealtimeQuery } from '@/components/hooks';
import { RealtimeHeader } from './RealtimeHeader';
import { SnapshotNote } from './SnapshotNote';

export function BoardRealtimeMetricsBar({ websiteId }: { websiteId: string }) {
  const query = useRealtimeQuery(websiteId);
  const { data, isLoading, error } = query;

  return (
    <LoadingPanel data={data} isLoading={isLoading} error={error} minHeight="136px">
      <RealtimeHeader data={data} />
      <SnapshotNote query={query} />
    </LoadingPanel>
  );
}
