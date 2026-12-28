import { useApi } from '@/components/hooks';
import { type DeliveryReport, daylightId, type Outcome } from '@/lib/daylight-delivery';
import styles from './DaylightDelivery.module.css';

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
  timeZoneName: 'short',
});

export function DaylightDelivery() {
  const { get, useQuery } = useApi();
  const { data, isError, isFetching, refetch } = useQuery<DeliveryReport>({
    queryKey: ['daylight-delivery', daylightId],
    queryFn: () => get(`/websites/${daylightId}/delivery`),
    retry: false,
    refetchInterval: false,
    staleTime: 60_000,
  });
  const rows = data?.rows ?? [];
  const covered = rows.some(r => r.proxy);
  const count = (...k: Outcome[]) =>
    rows.reduce((n, r) => n + k.reduce((v, key) => v + (r.proxy?.[key] ?? 0), 0), 0);
  const stored = rows.reduce((n, r) => n + r.pages + r.actions, 0);
  const errors = count('error', 'refused', 'unknown', 'script_error');
  const timeout = count('timeout', 'script_timeout');
  const mismatches = rows.filter(r => r.mismatch).length;
  const status = isError
    ? '读取失败'
    : !data
      ? '读取中'
      : !data.available
        ? '代理计数不可用'
        : !covered
          ? '暂无代理样本'
          : errors || timeout || mismatches
            ? '请核查'
            : '已连接';
  const stats = [
    ['代理接收', count('page', 'action')],
    ['异常', errors],
    ['超时', timeout],
    ['过滤', count('bot', 'invalid')],
    ['已入库', stored],
  ];
  return (
    <section className={styles.panel} aria-label="DaylightVerse 投递监控">
      <div className={styles.line}>
        <strong>统计投递</strong>
        <span
          role="status"
          data-warn={isError || (data && !data.available) || !!(errors || timeout || mismatches)}
        >
          {status}
        </span>
        <span>全站 · 最近 24 小时（含当前小时）</span>
        <button type="button" onClick={() => refetch()} disabled={isFetching}>
          {isFetching ? '读取中' : '刷新'}
        </button>
      </div>
      {data && !isError && (
        <>
          <div className={styles.stats}>
            {stats.map(([key, n], i) => (
              <div key={key}>
                <span>{key}</span>
                <b>{i !== 4 && !covered ? '—' : n}</b>
              </div>
            ))}
          </div>
          <details>
            <summary>按纽约时间查看明细{mismatches > 0 && ` · ${mismatches} 个时段有差额`}</summary>
            <p>
              代理接收按 Umami 回执计算。数据库按事件发生时间统计已写入的浏览和动作，队列通常每 20
              分钟提交。首个采样小时与结束未满 25 分钟的时段暂不判差额。超时后仍可能写入。
            </p>
            <p>
              过滤包括机器人和无效请求。异常包括上游拒绝、未知回执和代理错误。脚本加载异常与超时单列。破折号表示没有对应的代理统计。隐私退出和内部测试不计数。
            </p>
            <div className={styles.scroll}>
              <table aria-label="每小时统计投递">
                <thead>
                  <tr>
                    {[
                      '纽约时间',
                      '浏览接收',
                      '动作接收',
                      '机器人',
                      '无效',
                      '上游拒绝',
                      '未知回执',
                      '代理异常',
                      '采集超时',
                      '脚本异常',
                      '脚本超时',
                      '浏览入库',
                      '动作入库',
                      '对账',
                    ].map(label => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ hour, proxy: p, pages, actions, pending, mismatch, partial }) => (
                    <tr key={hour} data-warn={mismatch}>
                      <th scope="row">{fmt.format(hour)}</th>
                      {(
                        [
                          'page',
                          'action',
                          'bot',
                          'invalid',
                          'refused',
                          'unknown',
                          'error',
                          'timeout',
                          'script_error',
                          'script_timeout',
                        ] as const
                      ).map(key => (
                        <td key={key}>{p?.[key] ?? '—'}</td>
                      ))}
                      <td>{pages}</td>
                      <td>{actions}</td>
                      <td>
                        {!p
                          ? '—'
                          : partial
                            ? '首小时'
                            : pending
                              ? '待核对'
                              : mismatch
                                ? '有差额'
                                : '相符'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
