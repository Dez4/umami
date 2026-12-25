import { StatusLight, Text } from '@umami/react-zen';
import { useMemo } from 'react';
import Link from '@/components/common/Link';
import { useActiveUsersQuery, useMessages } from '@/components/hooks';
import { useConfig } from '@/components/hooks/useConfig';
import { useTimezone } from '@/components/hooks/useTimezone';

export function ActiveUsers({
  websiteId,
  value,
  refetchInterval = 60000,
  allowLink = true,
}: {
  websiteId: string;
  value?: number;
  refetchInterval?: number;
  allowLink?: boolean;
}) {
  const { t, labels } = useMessages();
  const batched = !!useConfig()?.ingestIntervalMinutes;
  const { formatTimezoneDate } = useTimezone();
  const { data, dataUpdatedAt } = useActiveUsersQuery(websiteId, {
    refetchInterval: batched ? false : refetchInterval,
    refetchOnWindowFocus: batched,
  });

  const count = useMemo(() => {
    if (websiteId) {
      return data?.visitors || 0;
    }

    return value !== undefined ? value : 0;
  }, [data, value, websiteId]);

  if (count === 0) {
    return null;
  }

  const content =
    batched && websiteId ? (
      <Text size="sm" color="muted">
        {formatTimezoneDate(new Date(dataUpdatedAt).toISOString(), 'HH:mm')} · 近 5 分钟已入库{' '}
        {count} 人
      </Text>
    ) : (
      <StatusLight variant="success">
        <Text size="sm" weight="medium">
          {count} {t(labels.online)}
        </Text>
      </StatusLight>
    );

  if (!allowLink) {
    return content;
  }

  return <Link href={`/websites/${websiteId}/realtime`}>{content}</Link>;
}
