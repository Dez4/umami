import { Text } from '@umami/react-zen';
import { LoadingPanel } from '@/components/common/LoadingPanel';
import { Panel } from '@/components/common/Panel';
import { useApi, useDateParameters } from '@/components/hooks';
import { type ArchiveDay, lexihintId } from '@/lib/lexihint';
import styles from './ArchiveConversions.module.css';

function percent(count: number, total: number) {
  return total ? `${((count / total) * 100).toFixed(1)}%` : '—';
}

export function ArchiveConversions() {
  const { get, useQuery } = useApi();
  const { startAt, endAt, timezone } = useDateParameters();
  const dates = { startAt, endAt, timezone };
  const { data, isLoading, error } = useQuery<ArchiveDay[]>({
    queryKey: ['websites:events:archive', lexihintId, dates],
    queryFn: () => get(`/websites/${lexihintId}/events/archive`, dates),
  });
  return (
    <Panel title="每日归档转化" minWidth="0" width="100%">
      <Text color="muted">
        {timezone} · 按访问日去重，仅读取上方日期范围。归档在前台显示满 2
        秒或提前展开答案、点击求解器即计入访问。
      </Text>
      <LoadingPanel
        data={data}
        isLoading={isLoading}
        error={error}
        renderEmpty={() => <Text color="muted">所选时段尚未开始统计。</Text>}
      >
        <div className={styles.scroll}>
          <table aria-label="每日归档人数和转化率">
            <thead>
              <tr>
                <th>访问日期</th>
                <th>有效访客</th>
                <th>展开答案</th>
                <th>展开率</th>
                <th>进入求解器</th>
                <th>访问 → 进入</th>
                <th>展开后进入</th>
                <th>展开 → 进入</th>
                <th>仅直接进入</th>
              </tr>
            </thead>
            <tbody>
              {data?.map(({ day, readers, expanded, arrived, afterExpand }) => (
                <tr key={day}>
                  <th scope="row">{day}</th>
                  <td>{readers}</td>
                  <td>{expanded}</td>
                  <td>{percent(expanded, readers)}</td>
                  <td>{arrived}</td>
                  <td>{percent(arrived, readers)}</td>
                  <td>{afterExpand}</td>
                  <td>{percent(afterExpand, expanded)}</td>
                  <td>{arrived - afterExpand}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </LoadingPanel>
      <Text color="muted">
        进入以求解器实际显示为准。展开后进入须在同一归档先展开再进入。每人每天只计一次，分母为零时显示
        —。上线首日仅含发布后的数据。
      </Text>
    </Panel>
  );
}
