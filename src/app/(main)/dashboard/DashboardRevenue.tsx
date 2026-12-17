'use client';
import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';
import Link from '@/components/common/Link';
import { useApi } from '@/components/hooks/useApi';
import { useDateParameters } from '@/components/hooks/useDateParameters';
import { useDateRange } from '@/components/hooks/useDateRange';
import { useFilterParameters } from '@/components/hooks/useFilterParameters';
import { useNavigation } from '@/components/hooks/useNavigation';
import { useTimezone } from '@/components/hooks/useTimezone';
import { DEFAULT_RESET_DATE } from '@/lib/constants';
import { getDateRangeValue } from '@/lib/date';
import styles from './DashboardRevenue.module.css';
import { DashboardRevenueConversion } from './DashboardRevenueConversion';
import {
  hasWebsiteScopedFilters,
  normalizeRevenueTotals,
  sumRevenueTotals,
} from './dashboardRevenueData';
import type { useDashboardSites } from './useDashboardSites';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

export function DashboardRevenue({ sites }: { sites: ReturnType<typeof useDashboardSites> }) {
  const { userId, websites, revision, refresh, loading, error } = sites;
  const siteCount = websites.length;
  const { get } = useApi();
  const { startAt, endAt } = useDateParameters();
  const { isAllTime, dateRange, compare } = useDateRange();
  const filters = useFilterParameters({ includePagination: false });
  const { renderUrl } = useNavigation();
  const { fromUtc } = useTimezone();
  const scopedFilter = hasWebsiteScopedFilters(filters);
  const allTime = isAllTime || dateRange.value?.endsWith(':all');
  // The homepage's All time range is derived from its first widget, not all configured sites.
  const allTimeEnd = useMemo(() => (allTime ? Date.now() : 0), [allTime, revision]);

  // Separate website IDs may legitimately share a domain (e.g. different teams).
  const labels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { domain } of websites) counts.set(domain, (counts.get(domain) ?? 0) + 1);
    return websites.map(({ domain, name, id }) =>
      counts.get(domain) > 1 ? `${domain} · ${name || id.slice(0, 8)}` : domain,
    );
  }, [websites]);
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
      enabled: !!userId && !scopedFilter && !loading && !error,
      // Never retain another date/filter's totals while this batch is loading.
      placeholderData: undefined,
      retry: false,
    })),
  });

  const fetching = loading || queries.some(query => query.isFetching);
  const failures = websites.filter((_, index) => queries[index]?.isError);
  const ready =
    !scopedFilter &&
    siteCount > 0 &&
    !error &&
    !fetching &&
    queries.length === siteCount &&
    queries.every(query => query.isSuccess);
  const total = ready ? sumRevenueTotals(queries.map(query => query.data)) : null;
  const failed = error || failures.length > 0;

  let status = '';
  if (error) {
    status = '站点列表加载失败，未显示不完整的收入。请重试。';
  } else if (scopedFilter) {
    status = '当前 Segment / Cohort 属于单个站点，暂不支持全站收入汇总。请清除此类筛选后查看。';
  } else if (loading) {
    status = '正在同步站点…';
  } else if (fetching) {
    status = `正在更新 ${siteCount} 个站点的收入，全部完成后显示汇总…`;
  } else if (!siteCount) {
    status = '暂无可访问的站点。添加网站后，流量和收入会自动显示在首页。';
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
          <p>{loading || error ? '全部站点' : `${siteCount} 个站点`} · USD · 跟随首页时间与筛选</p>
        </div>
        <button
          type="button"
          className={styles.refresh}
          onClick={refresh}
          disabled={fetching || (scopedFilter && !error)}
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
        <p className={styles.status} role={failed && !fetching ? 'alert' : 'status'}>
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
                  {labels[index]}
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
