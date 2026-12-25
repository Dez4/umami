import { IconLabel } from '@/components/common/IconLabel';
import { LinkButton } from '@/components/common/LinkButton';
import { PageHeader } from '@/components/common/PageHeader';
import { useMessages, useNavigation } from '@/components/hooks';
import { useApi } from '@/components/hooks/useApi';
import { useConfig } from '@/components/hooks/useConfig';
import { LayoutDashboard } from '@/components/icons';
import { useApp } from '@/store/app';

export function DashboardViewHeader() {
  const { t, labels } = useMessages();
  const { renderUrl } = useNavigation();
  const interval = useConfig()?.ingestIntervalMinutes;
  const user = useApp(state => state.user);
  const { get, useQuery } = useApi();
  const status = useQuery({
    queryKey: ['visit-buffer-status', user?.id],
    enabled: !!interval && !!user?.isAdmin,
    queryFn: () => get('/ingest/status'),
    refetchInterval: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const snapshot = status.isError
    ? ' · 暂存状态待核查'
    : status.data
      ? ` · ${status.data.late ? '入库延迟，' : ''}待入库 ${status.data.pending} 条`
      : '';

  return (
    <PageHeader
      title={t(labels.dashboard)}
      description={interval ? `访问约每 ${interval} 分钟入库 · 支付实时上报${snapshot}` : undefined}
    >
      <LinkButton href={renderUrl('/dashboard/edit', false)}>
        <IconLabel icon={<LayoutDashboard />}>{t(labels.design)}</IconLabel>
      </LinkButton>
    </PageHeader>
  );
}
