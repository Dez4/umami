'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from '@/components/common/Link';
import { PageBody } from '@/components/common/PageBody';
import { useApi, useNavigation } from '@/components/hooks';
import {
  type Book,
  type FinanceData,
  fiscalMonth,
  money,
  monthSchema,
  periodLabel,
  provisional,
  shiftMonth,
  summarize,
} from '@/lib/finance';
import type { RevenueExchangeRate } from '@/lib/revenue-exchange-rate';
import { useApp } from '@/store/app';
import s from './Finance.module.css';
import { FinanceEditor } from './FinanceEditor';

type Summary = ReturnType<typeof summarize>;
const cny = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const checkedTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const endpoint = '/finance';

function Yuan({ cents, rate }: { cents: number; rate?: RevenueExchangeRate }) {
  if (!rate) return null;
  return <small>≈ {cny.format((cents * rate.rate) / 100)}</small>;
}

export function Finance() {
  const user = useApp(state => state.user);
  if (!user?.isAdmin || process.env.cloudMode) return <PageBody>仅管理员可查看财务分析。</PageBody>;
  return <Report key={user.id} userId={user.id} />;
}

function Report({ userId }: { userId: string }) {
  const { get, post, useQuery, useMutation } = useApi();
  const { query, replaceParams, router } = useNavigation();
  const cache = useQueryClient();
  const [current, setCurrent] = useState(() => fiscalMonth());
  const [editing, setEditing] = useState<FinanceData | null>(null);
  const [notice, setNotice] = useState('');
  const parsed = monthSchema.safeParse(query.month);
  const month = parsed.success && parsed.data < current ? parsed.data : current;
  const previous = shiftMonth(month, -1);
  const canGoBack = month > '2000-01';
  const go = (target: string) => {
    if (!monthSchema.safeParse(target).success || target > current) return;
    setNotice('');
    router.replace(replaceParams(target === current ? {} : { month: target }), { scroll: false });
  };
  useEffect(() => {
    const id = window.setInterval(() => setCurrent(fiscalMonth()), 60000);
    return () => window.clearInterval(id);
  }, []);
  const options = (period: string) => ({
    queryKey: ['finance', userId, period],
    queryFn: async (): Promise<FinanceData> => {
      const result = await get(endpoint, { month: period });
      if (result?.month !== period) throw new Error('Invalid financial period');
      return result;
    },
    retry: false,
    gcTime: 0,
    staleTime: 30000,
    enabled: !editing,
  });
  const selected = useQuery({
    ...options(month),
    refetchInterval: month === current ? 300000 : false,
  });
  const prior = useQuery({ ...options(previous), enabled: canGoBack && !editing });
  const rate = useQuery<RevenueExchangeRate>({
    queryKey: ['finance-rate', userId],
    queryFn: () => get('/dashboard/exchange-rate'),
    staleTime: 1800000,
    refetchInterval: 1800000,
    retry: false,
  });
  const fx = !rate.isError && rate.data?.rate > 0 && rate.data.date ? rate.data : undefined;
  const save = useMutation({
    mutationFn: ({ month, book }: { month: string; book: Book }): Promise<FinanceData> =>
      post(endpoint, { month, book }),
    retry: false,
    onSuccess(result) {
      cache.setQueryData(options(result.month).queryKey, result);
      setEditing(null);
      setNotice('对账已保存');
    },
  });
  const data = selected.data;
  const summary = data && summarize(data);
  const last = prior.data && summarize(prior.data).total;
  const refresh = () => {
    setNotice('');
    selected.refetch();
    if (canGoBack) prior.refetch();
    rate.refetch();
  };

  return (
    <PageBody>
      <div className={s.page}>
        <header className={s.header}>
          <div>
            <h1>财务分析</h1>
            <p>每月 11 日至次月 10 日 · 北京时间 · 美元记账</p>
          </div>
          <div className={s.tools}>
            <div className={s.calendar}>
              <button
                type="button"
                aria-label="上个财月"
                disabled={!canGoBack}
                onClick={() => go(previous)}
              >
                <ChevronLeft />
              </button>
              <label>
                <CalendarDays />
                {periodLabel(month)}
                <input
                  type="month"
                  aria-label="财月起始月份"
                  min="2000-01"
                  max={current}
                  value={month}
                  onChange={e => go(e.target.value)}
                  onClick={e => e.currentTarget.showPicker?.()}
                />
              </label>
              <button
                type="button"
                aria-label="下个财月"
                disabled={month === current}
                onClick={() => go(shiftMonth(month, 1))}
              >
                <ChevronRight />
              </button>
            </div>
            {month !== current && (
              <button type="button" onClick={() => go(current)}>
                本财月
              </button>
            )}
            <button
              type="button"
              title="刷新数据"
              aria-label="刷新数据"
              onClick={refresh}
              disabled={selected.isFetching}
            >
              <RefreshCw />
            </button>
            <button
              type="button"
              className={s.primary}
              disabled={!data || selected.isFetching || selected.isError}
              onClick={() => {
                save.reset();
                setNotice('');
                setEditing(data);
              }}
            >
              <ListChecks />
              核对账单
            </button>
          </div>
        </header>
        {selected.isError && (
          <p className={s.warning} role="alert">
            财务数据加载失败。{data ? '当前保留上次读取的金额。' : ''}
            <button type="button" onClick={refresh}>
              重试
            </button>
          </p>
        )}
        {selected.isPending && (
          <div role="status" className={s.loading}>
            正在汇总本财月的成交与扣款…
          </div>
        )}
        {data && (
          <>
            <div className={s.exchange}>
              <ArrowRightLeft aria-hidden="true" />
              {fx ? (
                <>
                  <strong>1 USD = {fx.rate} CNY</strong>
                  <span>
                    {fx.date} · {fx.source} 参考汇率
                  </span>
                </>
              ) : (
                <span>
                  {rate.isPending ? '正在获取人民币汇率…' : '汇率暂不可用，仅显示美元金额'}
                </span>
              )}
            </div>
            <Overview data={data} summary={summary} rate={fx} />
            <div className={s.meta}>
              {last && !prior.isError && (
                <button type="button" className={s.prior} onClick={() => go(previous)}>
                  <ChevronLeft />
                  上期 {periodLabel(previous)} <span>GMV {money(last.gross)}</span>
                  <span>
                    {provisional(last) ? '预估净额' : '净额'} {money(last.net)}
                  </span>
                </button>
              )}
              <span role="status">
                {notice ||
                  (data.book.checkedAt
                    ? `上次核对 ${checkedTime.format(new Date(data.book.checkedAt))}`
                    : '费用尚未核对')}
              </span>
            </div>
            {data.otherCurrencies.length > 0 && (
              <p className={s.warning}>
                本页仅合计美元，未折算 {data.otherCurrencies.join('、')} 订单。
              </p>
            )}
            <Sites key={month} summary={summary} data={data} rate={fx} />
            <details className={s.help}>
              <summary>
                统计口径与费率 <ChevronDown />
              </summary>
              <p>
                GMV 汇总所选财月内 Umami
                记录的美元支付成功事件，按事件时间归属。未上报或被过滤的订单不会出现在这里。退款、拒付及其他成本只在录入扣款后计入。
              </p>
              <p>
                NET SALE = GMV − 交易手续费 − 代收税费 − 提现费 −
                其他扣款。此处净额按成交财月计算，款项可能仍在结算中。
              </p>
              <p>
                所有财月均使用最近公布的美元兑人民币参考汇率。折算金额仅供参考，按美元总额直接换算，分站金额四舍五入后相加可能略有差异。
              </p>
              <p>
                手续费和税费以手动核对的账单为准。Waffo Pancake
                未核对时，银行卡和常规数字钱包按含税实付 × 3.9% + $0.50
                逐笔向上取整到美分。微信和支付宝通常只收
                3.9%，请按实际账单修正。其他渠道不套用此费率。待核对的税费、其他渠道手续费及未登记的提现费暂不扣减。
              </p>
              <p>
                按本财月登记的每笔商户提现申请金额收取 1%，每笔最低 $10。各站按当期 Waffo
                扣除交易手续费与税费后的正余额比例分摊，尾差按余数由大到小分配。若没有可分摊收入，费用单列。
              </p>
              <p>
                <a href="https://docs.waffo.ai/mor/fees" target="_blank" rel="noopener noreferrer">
                  Waffo 官方费表 <ArrowUpRight />
                </a>
                　
                <a
                  href="https://docs.waffo.ai/features/finance"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  商户结算与提现 <ArrowUpRight />
                </a>
              </p>
            </details>
          </>
        )}
      </div>
      {editing && (
        <FinanceEditor
          data={editing}
          saving={save.isPending}
          error={
            save.isError
              ? (save.error as Error & { status?: number }).status === 409
                ? '账单已在另一个窗口更新，请关闭并刷新后重试。'
                : '未能保存，请检查金额后重试。'
              : ''
          }
          onClose={() => setEditing(null)}
          onSave={book => save.mutate({ month: editing.month, book })}
        />
      )}
    </PageBody>
  );
}

function Overview({
  data,
  summary,
  rate,
}: {
  data: FinanceData;
  summary: Summary;
  rate?: RevenueExchangeRate;
}) {
  const { total: t, rows } = summary;
  const approx = provisional(t);
  const pending = t.pendingTax || t.pendingFee || t.pendingPayout;
  const ratio = t.gross ? `净额率 ${((t.net / t.gross) * 100).toFixed(1)}%` : '暂无成交';
  return (
    <>
      <div className={s.overview}>
        <div className={s.gross}>
          <h2>
            GMV <span>成交总额</span>
          </h2>
          <div className={s.figure}>
            {money(t.gross)}
            <Yuan cents={t.gross} rate={rate} />
          </div>
          <p>
            {t.count} 笔订单　{rows.filter(r => r.count).length} 个成交网站
          </p>
        </div>
        <div className={s.net}>
          <h2>
            NET SALE <span>净销售额</span>
            {(t.count > 0 || t.payout > 0) && (
              <em data-pending={approx}>{pending ? '待核对' : approx ? '预估' : '已核对'}</em>
            )}
          </h2>
          <div className={s.figure}>
            {approx ? '≈ ' : ''}
            {money(t.net)}
            <Yuan cents={t.net} rate={rate} />
          </div>
          <p>
            {ratio}　合计扣款 {money(t.gross - t.net)}
          </p>
        </div>
      </div>
      <dl className={s.fees}>
        <div>
          <dt>
            交易手续费{t.estimated > 0 && <span>含预估</span>}
            {t.pendingFee > 0 && <span>待核</span>}
          </dt>
          <dd>
            {t.pendingFee > 0 && t.pendingFee === t.count ? '—' : money(t.fees)}
            {t.fees > 0 && <Yuan cents={t.fees} rate={rate} />}
          </dd>
        </div>
        <div>
          <dt>代收税费{t.pendingTax > 0 && <span>待核</span>}</dt>
          <dd>
            {t.pendingTax === t.count && t.count > 0 ? '—' : money(t.taxes)}
            {t.taxes > 0 && <Yuan cents={t.taxes} rate={rate} />}
          </dd>
        </div>
        <div>
          <dt>
            提现费
            {data.book.payouts === null ? (
              <span>待核</span>
            ) : data.book.payouts.length ? (
              ` · ${data.book.payouts.length} 笔`
            ) : (
              ' · 未提现'
            )}
          </dt>
          <dd>
            {data.book.payouts === null ? '—' : money(t.payout)}
            {t.payout > 0 && <Yuan cents={t.payout} rate={rate} />}
          </dd>
        </div>
        <div>
          <dt>其他扣款</dt>
          <dd>
            {money(t.adjustment)}
            {t.adjustment > 0 && <Yuan cents={t.adjustment} rate={rate} />}
          </dd>
        </div>
      </dl>
      {approx && (
        <p className={s.warning}>
          {t.estimated > 0 && `${t.estimated} 笔按 Waffo 标准卡费率预估。`}
          {t.pendingFee > 0 && `${t.pendingFee} 笔其他渠道手续费待核对。`}
          {t.pendingTax > 0 && `${t.pendingTax} 笔税费待核对。`}
          {t.pendingPayout && '本期提现记录待核对。'}
          {pending ? '未确认的费用暂未扣除。' : '结算后可按账单更新。'}
        </p>
      )}
    </>
  );
}

function Sites({
  data,
  summary,
  rate,
}: {
  data: FinanceData;
  summary: Summary;
  rate?: RevenueExchangeRate;
}) {
  const [active, setActive] = useState(false);
  const { rows, unallocated } = summary;
  const visible = active ? rows.filter(r => r.count || r.adjustment) : rows;
  const hasAdjustments = Boolean(data.book.adjustments?.length);
  return (
    <section className={s.sites}>
      <div className={s.sectionTitle}>
        <h2>
          网站明细 <span>{visible.length} 个</span>
        </h2>
        <label>
          <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} />
          仅看有收支的网站
        </label>
      </div>
      {hasAdjustments && (
        <div className={s.notes}>
          <strong>扣款备注</strong>
          {data.book.adjustments.map((item, i) => (
            <p key={`${item.websiteId}-${i}`}>
              {rows.find(r => r.id === item.websiteId)?.domain}　{item.note}　−{money(item.amount)}
            </p>
          ))}
        </div>
      )}
      <div className={s.scroll}>
        <table>
          <thead>
            <tr>
              <th>网站</th>
              <th>订单</th>
              <th>GMV</th>
              <th>手续费</th>
              <th>税费</th>
              <th>提现费</th>
              {hasAdjustments && <th>其他扣款</th>}
              <th>NET SALE</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(r => (
              <tr key={r.id}>
                <th scope="row">
                  <Link prefetch={false} href={`/websites/${r.id}/revenue`}>
                    {r.domain}
                    <ArrowUpRight />
                  </Link>
                  {r.count > 0 && <small>{Array.from(r.providers).join(' · ')}</small>}
                </th>
                <td data-label="订单">{r.count}</td>
                <td data-label="GMV">
                  {money(r.gross)}
                  {r.count > 0 && <Yuan cents={r.gross} rate={rate} />}
                </td>
                <td data-label="手续费">
                  {r.pendingFee === r.count && r.count > 0 ? (
                    '待核'
                  ) : (
                    <>
                      {(r.estimated > 0 || r.pendingFee > 0) && '≈ '}
                      {money(r.fees)}
                    </>
                  )}
                </td>
                <td data-label="税费">{r.pendingTax ? '待核' : money(r.taxes)}</td>
                <td data-label="提现费">{r.pendingPayout ? '待核' : money(r.payout)}</td>
                {hasAdjustments && <td data-label="其他扣款">{money(r.adjustment)}</td>}
                <td data-label="NET SALE" data-active={!!r.net}>
                  {provisional(r) && '≈ '}
                  {money(r.net)}
                  {(r.count > 0 || r.net !== 0) && <Yuan cents={r.net} rate={rate} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visible.length === 0 && <p className={s.empty}>没有符合条件的网站</p>}
      {unallocated > 0 && (
        <p className={s.notes}>本期提现费 {money(unallocated)} 无可分摊收入，已从全站净额扣除。</p>
      )}
    </section>
  );
}
