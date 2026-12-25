import { LoadingPanel } from '@/components/common/LoadingPanel';
import { useRealtimeQuery } from '@/components/hooks';
import { RealtimeChart } from '@/components/metrics/RealtimeChart';
import { SnapshotNote } from './SnapshotNote';

export function BoardRealtimeChart({ websiteId }: { websiteId: string }) {
  const query = useRealtimeQuery(websiteId);
  const { data, isLoading, error } = query;

  return (
    <LoadingPanel data={data} isLoading={isLoading} error={error} minHeight="320px">
      <RealtimeChart data={data} unit="minute" />
      <SnapshotNote query={query} />
    </LoadingPanel>
  );
}
