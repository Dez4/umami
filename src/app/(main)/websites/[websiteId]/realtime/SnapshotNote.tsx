import type { UseQueryResult } from '@tanstack/react-query';
import { Button, Row, Text } from '@umami/react-zen';
import { useConfig } from '@/components/hooks/useConfig';
import { useTimezone } from '@/components/hooks/useTimezone';

export function SnapshotNote({
  query,
}: {
  query: Pick<UseQueryResult, 'isFetching' | 'refetch' | 'dataUpdatedAt'>;
}) {
  const interval = useConfig()?.ingestIntervalMinutes;
  const { formatTimezoneDate } = useTimezone();
  if (!interval || !query.dataUpdatedAt) return null;
  const updated = formatTimezoneDate(new Date(query.dataUpdatedAt).toISOString(), 'MM-dd HH:mm');

  return (
    <Row alignItems="center" justifyContent="center" gap="1" wrap="wrap">
      <Text size="xs" color="muted">
        {updated} · 访问约每 {interval} 分钟入库
      </Text>
      <Button
        size="sm"
        variant="quiet"
        isDisabled={query.isFetching}
        onPress={() => query.refetch()}
      >
        刷新
      </Button>
    </Row>
  );
}
