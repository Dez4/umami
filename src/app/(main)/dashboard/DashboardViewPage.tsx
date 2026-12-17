'use client';
import { Column } from '@umami/react-zen';
import { useEffect } from 'react';
import { BoardControls } from '@/app/(main)/boards/[boardId]/BoardControls';
import { BoardViewBody } from '@/app/(main)/boards/[boardId]/BoardViewBody';
import { Empty } from '@/components/common/Empty';
import { PageBody } from '@/components/common/PageBody';
import { useBoard, useMessages, useNavigation } from '@/components/hooks';
import { DashboardProvider } from './DashboardProvider';
import { DashboardRevenue } from './DashboardRevenue';
import { DashboardViewHeader } from './DashboardViewHeader';
import { useDashboardSites } from './useDashboardSites';

function DashboardContent({ loading }: { loading: boolean }) {
  const { board } = useBoard();
  const { t, messages } = useMessages();
  const rows = board?.parameters?.rows ?? [];
  const hasComponents = rows.some(row => row.columns?.some(column => !!column.component));

  if (!hasComponents) {
    if (loading) return null;
    return <Empty message={t(messages.emptyDashboard)} />;
  }

  return <BoardViewBody />;
}

export function DashboardViewPage() {
  const { teamId, router } = useNavigation();
  const sites = useDashboardSites(!teamId);

  useEffect(() => {
    if (teamId) {
      router.replace('/dashboard');
    }
  }, [teamId, router]);

  if (teamId) {
    return null;
  }

  return (
    <DashboardProvider key={sites.userId} websites={sites.websites}>
      <PageBody>
        <Column data-dashboard-overview="">
          <DashboardViewHeader />
          <BoardControls />
          <DashboardRevenue sites={sites} />
          <DashboardContent loading={sites.loading || sites.error} />
        </Column>
      </PageBody>
    </DashboardProvider>
  );
}
