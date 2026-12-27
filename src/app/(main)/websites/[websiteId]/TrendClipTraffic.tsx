import { Text } from '@umami/react-zen';
import { LoadingPanel } from '@/components/common/LoadingPanel';
import { Panel } from '@/components/common/Panel';
import { useApi, useDateParameters } from '@/components/hooks';
import { useFilterParameters } from '@/components/hooks/useFilterParameters';
import { type trafficQuality, trendclipId } from '@/lib/trendclip-traffic';
import styles from './TrendClipTraffic.module.css';

const fields = {
  visitors: '访客',
  views: '浏览量',
  guides: '教程浏览',
  tools: '生成器浏览',
  pricing: '价格页浏览',
} as const;
type Report = ReturnType<typeof trafficQuality>;

export function TrendClipTraffic() {
  const { get, useQuery } = useApi();
  const { startAt, endAt, timezone } = useDateParameters();
  const filters = useFilterParameters({ includePagination: false });
  const scoped = Object.entries(filters).some(([k, v]) => k !== 'match' && !!v);
  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ['websites:traffic-quality', trendclipId, startAt, endAt],
    queryFn: () => get(`/websites/${trendclipId}/traffic-quality`, { startAt, endAt }),
    enabled: !scoped,
  });
  const time = new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return (
    <Panel title="访问质量" minWidth="0" width="100%">
      {scoped ? (
        <Text color="muted">清除细分筛选后可查看所选日期的全站对照。</Text>
      ) : (
        <LoadingPanel data={data} isLoading={isLoading} error={error}>
          {data && (
            <>
              <Text color="muted">仅此表排除疑似自动访问，其他图表仍显示原始统计。</Text>
              <div className={styles.scroll}>
                <table aria-label="TrendClip 原始与过滤后数据">
                  <thead>
                    <tr>
                      <th>统计口径</th>
                      {Object.values(fields).map(label => (
                        <th key={label}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(['filtered', 'raw', 'suspect'] as const).map(kind => (
                      <tr key={kind}>
                        <th scope="row">
                          {{ filtered: '过滤后', raw: '原始', suspect: '疑似自动访问' }[kind]}
                        </th>
                        {(Object.keys(fields) as (keyof typeof fields)[]).map(key => (
                          <td key={key}>
                            {kind === 'suspect'
                              ? data.raw[key] - data.filtered[key]
                              : data[kind][key]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <details className={styles.details}>
                <summary>
                  {data.batches.length
                    ? `排除 ${data.raw.views - data.filtered.views} 次疑似自动浏览 · 查看时间和规则`
                    : '未发现集中访问 · 查看规则'}
                </summary>
                {data.batches.length > 0 && (
                  <ul>
                    {data.batches.map(b => (
                      <li key={b.start}>
                        {time.format(b.start)} – {time.format(b.end)}（{timezone}） · {b.count}{' '}
                        次浏览
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  10 分钟内有至少 8 位匿名访客直接进入至少 6
                  个不同页面，浏览器、系统、设备类型和语言一致，且至少两对相邻访问间隔不超过 2
                  秒。只排除单页且没有其他行为的访客。相邻命中记录合并显示。
                </p>
                <p>过滤后仍可能含自动访问，最新结果会随延迟上报而变化。</p>
              </details>
            </>
          )}
        </LoadingPanel>
      )}
    </Panel>
  );
}
