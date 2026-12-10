'use client';
import { useQueries } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import Link from '@/components/common/Link';
import { useApi } from '@/components/hooks/useApi';
import { useDateParameters } from '@/components/hooks/useDateParameters';
import { useDateRange } from '@/components/hooks/useDateRange';
import { useFilterParameters } from '@/components/hooks/useFilterParameters';
import { useModified } from '@/components/hooks/useModified';
import { useNavigation } from '@/components/hooks/useNavigation';
import { useTimezone } from '@/components/hooks/useTimezone';
import { DEFAULT_RESET_DATE } from '@/lib/constants';
import { getDateRangeValue } from '@/lib/date';
import { useApp } from '@/store/app';
import styles from './DashboardRevenue.module.css';
import { DashboardRevenueConversion } from './DashboardRevenueConversion';
import {
  DASHBOARD_REVENUE_DOMAINS,
  hasWebsiteScopedFilters,
  loadRevenueWebsites,
  normalizeRevenueTotals,
  selectRevenueWebsites,
  sumRevenueTotals,
} from './dashboardRevenueData';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const siteCount = DASHBOARD_REVENUE_DOMAINS.length;

export function DashboardRevenue() {
  const { get, useQuery } = useApi();
  const { startAt, endAt } = useDateParameters();
  const { isAllTime, dateRange, compare } = useDateRange();
  const filters = useFilterParameters({ includePagination: false });
  const { modified } = useModified('websites');
  const { renderUrl } = useNavigation();
  const { fromUtc } = useTimezone();
  const userId = useApp(state => state.user?.id);
  const [revision, setRevision] = useState(0);
  const scopedFilter = hasWebsiteScopedFilters(filters);
  const allTime = isAllTime || dateRange.value?.endsWith(':all');
  // The homepage's All time range is derived from its first widget, not all configured sites.
  const allTimeEnd = useMemo(() => (allTime ? Date.now() : 0), [allTime, revision]);

  const websiteQuery = useQuery({
    queryKey: ['dashboard:revenue:websites', { userId, modified, revision }],
    queryFn: () => loadRevenueWebsites(get),
    enabled: !!userId && !scopedFilter,
    retry: false,
  });
  const { websites, missing, duplicates } = selectRevenueWebsites(websiteQuery.data);
  const complete = missing.length === 0 && duplicates.length === 0;
  const params = {
    startAt: allTime ? Date.parse(`${DEFAULT_RESET_DATE}T00:00:00Z`) : startAt,
    endAt: allTime ? allTimeEnd : endAt,
    compare: allTime ? 'yoy' : compare,
    ...filters,
    currency: 'USD',
  };
  const queries = useQueries({
    queries: websites.map(website => ({
      queryKey: ['dashboard:revenue:stats', { userId, websiteId: website.id, revision, ...params }],
      queryFn: async () =>
        normalizeRevenueTotals(await get(`/websites/${website.id}/revenue/stats`, params)),
      enabled:
        !!userId && !scopedFilter && complete && websiteQuery.isSuccess && !websiteQuery.isFetching,
      // Never retain another date/filter's totals while this batch is loading.
      placeholderData: undefined,
      retry: false,
    })),
  });

  const fetching = websiteQuery.isFetching || queries.some(query => query.isFetching);
  const failures = websites.filter((_, index) => queries[index]?.isError);
  const ready =
    !scopedFilter &&
    complete &&
    websiteQuery.isSuccess &&
    !fetching &&
    queries.length === siteCount &&
    queries.every(query => query.isSuccess);
  const total = ready ? sumRevenueTotals(queries.map(query => query.data)) : null;
  const failed = websiteQuery.isError || failures.length > 0;

  let status = '';
  if (scopedFilter) {
    status = '当前 Segment / Cohort 属于单个站点，暂不支持全站收入汇总。请清除此类筛选后查看。';
  } else if (fetching || websiteQuery.isPending) {
    status = `正在更新 ${siteCount} 个站点的收入，全部完成后显示汇总…`;
  } else if (websiteQuery.isError) {
    status = '站点列表加载失败，未显示不完整的收入。请重试。';
  } else if (missing.length > 0) {
    status = `无法访问以下站点，暂不汇总：${missing.join('、')}。`;
  } else if (duplicates.length > 0) {
    status = `以下域名对应多个站点，请先确认绑定，避免重复计算：${duplicates.join('、')}。`;
  } else if (failures.length > 0) {
    status = `收入加载失败：${failures.map(website => website.domain).join('、')}。未将失败站点计为零。`;
  } else if (!ready) {
    status = '正在等待全部站点的收入数据…';
  }

  return (
    <section
      className={styles.card}
      data-dashboard-revenue=""
      aria-labelledby="dashboard-revenue-title"
      aria-busy={fetching}
    >
      <div className={styles.header}>
        <div className={styles.heading}>
          <h2 id="dashboard-revenue-title">全站收入</h2>
          <p>{siteCount} 个站点 · USD · 跟随首页时间与筛选</p>
        </div>
        <button
          type="button"
          className={styles.refresh}
          onClick={() => setRevision(value => value + 1)}
          disabled={fetching || scopedFilter}
        >
          {fetching ? '更新中…' : failed ? '重试' : '刷新'}
        </button>
      </div>

      <dl className={styles.metrics}>
        <div>
          <dt>总收入</dt>
          <dd className={styles.totalAmount}>
            <span>{total ? money.format(total.sum) : '—'}</span>
            {total && <DashboardRevenueConversion amount={total.sum} revision={revision} />}
          </dd>
        </div>
        <div>
          <dt>成交笔数</dt>
          <dd>{total ? integer.format(total.count) : '—'}</dd>
        </div>
        <div>
          <dt>平均订单金额</dt>
          <dd>{total ? money.format(total.average) : '—'}</dd>
        </div>
      </dl>

      {status && (
        <p
          className={styles.status}
          role={
            !scopedFilter && !fetching && (failed || missing.length > 0 || duplicates.length > 0)
              ? 'alert'
              : 'status'
          }
        >
          {status}
        </p>
      )}

      {ready && (
        <details className={styles.details}>
          <summary>查看 {siteCount} 站明细</summary>
          <ul className={styles.sites}>
            {websites.map((website, index) => (
              <li key={website.id} data-has-revenue={queries[index].data.sum > 0 || undefined}>
                <Link
                  href={renderUrl(
                    `/websites/${website.id}/revenue`,
                    allTime
                      ? {
                          date: `${getDateRangeValue(fromUtc(params.startAt), fromUtc(params.endAt))}:all`,
                          offset: undefined,
                          compare: 'yoy',
                        }
                      : undefined,
                  )}
                  className={styles.link}
                >
                  {website.domain}
                </Link>
                <span>{money.format(queries[index].data.sum)}</span>
                <span className={styles.orders}>
                  {integer.format(queries[index].data.count)} 笔
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
