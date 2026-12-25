'use client';
import { useApi } from '@/components/hooks/useApi';
import { useConfig } from '@/components/hooks/useConfig';
import styles from './DashboardRevenue.module.css';

const renminbi = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const rateFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const refreshInterval = 30 * 60 * 1000;

interface ExchangeRate {
  base: 'USD';
  quote: 'CNY';
  rate: number;
  date: string;
  source: 'Frankfurter';
  fetchedAt: string;
}

export function DashboardRevenueConversion({
  amount,
  revision,
}: {
  amount: number;
  revision: number;
}) {
  const { get, useQuery } = useApi();
  const batched = !!useConfig()?.ingestIntervalMinutes;
  const query = useQuery<ExchangeRate>({
    queryKey: ['dashboard:revenue:exchange-rate', revision],
    queryFn: () => get('/dashboard/exchange-rate'),
    staleTime: refreshInterval,
    refetchInterval: batched ? false : refreshInterval,
    refetchOnWindowFocus: batched,
    retry: false,
  });

  if (query.isPending || query.isFetching) {
    return <span className={styles.rateNote}>人民币汇率更新中…</span>;
  }

  if (query.isError || !query.data || !Number.isFinite(amount * query.data.rate)) {
    return <span className={styles.rateNote}>汇率暂不可用，点击刷新重试</span>;
  }

  const rate = query.data;

  return (
    <>
      <span className={styles.convertedAmount} aria-label="按最新参考汇率折算的人民币收入">
        ≈ {renminbi.format(amount * rate.rate)}
      </span>
      <span className={styles.rateNote} title={`汇率获取时间：${rate.fetchedAt}`}>
        1 USD = {rateFormat.format(rate.rate)} CNY
        <br />
        <a href="https://frankfurter.dev/" target="_blank" rel="noopener noreferrer">
          Frankfurter
        </a>
        {' · '}
        <time dateTime={rate.date}>{rate.date}</time>
        {' · 参考折算'}
      </span>
    </>
  );
}
