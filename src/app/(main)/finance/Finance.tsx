'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  ListChecks,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from '@/components/common/Link';
import { PageBody } from '@/components/common/PageBody';
import { useApi, useNavigation } from '@/components/hooks';
import { useConfig } from '@/components/hooks/useConfig';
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
  const batched = !!useConfig()?.ingestIntervalMinutes;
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
    refetchInterval: month === current && !batched ? 300000 : false,
    refetchOnWindowFocus: batched && month === current,
  });
  const prior = useQuery({ ...options(previous), enabled: canGoBack && !editing });
  const rate = useQuery<RevenueExchangeRate>({
    queryKey: ['finance-rate', userId],
    queryFn: () => get('/dashboard/exchange-rate'),
    staleTime: 1800000,
    refetchInterval: batched ? false : 1800000,
    refetchOnWindowFocus: batched,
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
  const sync = useMutation({
    mutationFn: async () => {
      const result = await post('/finance/sync', {});
      if (result?.ok !== true) throw new Error('Sync failed');
    },
    retry: false,
    // The merchant sync covers multiple months. Refetch both visible periods, not the FX quote.
    onSuccess: () => cache.invalidateQueries({ queryKey: ['finance', userId] }),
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
              disabled={!data || selected.isFetching || selected.isError || sync.isPending}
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
            {data.sync && (
              <SyncStatus
                data={data}
                busy={sync.isPending}
                disabled={selected.isFetching || selected.isError || !!editing}
                failed={sync.isError}
                onSync={() => {
                  setNotice('');
                  sync.mutate();
                }}
              />
            )}
            <Overview
              data={data}
              summary={summary}
              rate={fx}
              syncFailed={sync.isError && !!data.sync && month >= data.sync.fromMonth}
            />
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
                    ? `上次手工核对 ${checkedTime.format(new Date(data.book.checkedAt))}`
                    : data.auto || !data.sales.length
                      ? ''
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
                记录的美元支付成功事件，按事件时间归属。未上报或被过滤的订单不计入 GMV。
              </p>
              <p>
                NET SALE = GMV − 交易手续费 − 代收税费 − 退款 − 退款费 − 提现费 −
                其他扣款。交易手续费还包括商户实际收取的失败交易费和 3DS
                验证费。已同步的退款和费用请勿重复记入其他扣款。
              </p>
              <p>
                所有财月均使用最近公布的美元兑人民币参考汇率。折算金额仅供参考，按美元总额直接换算，分站金额四舍五入后相加可能略有差异。
              </p>
              <p>
                手填金额优先，留空时使用 Waffo Pancake 商户账单中已匹配的实际手续费和税费。
                尚无实际手续费时，银行卡和常规数字钱包按含税实付 × 3.9% + $0.50
                逐笔向上取整到美分。微信和支付宝通常只收
                3.9%，请按实际账单修正。其他渠道不套用此费率。待核对的税费、其他渠道手续费及未登记的提现费暂不扣减。
              </p>
              <p>
                提现费使用账单实收费用。若仅有申请金额，按每笔 1% 推算，每笔最低
                $10。手工填写提现金额时，整月按手填记录计算。各站按当期 Waffo
                扣除交易手续费、税费、退款及退款费后的正余额比例分摊，尾差按余数由大到小分配。若没有可分摊收入，费用单列。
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

function SyncStatus({
  data: { auto, sync, month },
  busy,
  disabled,
  failed,
  onSync,
}: {
  data: FinanceData;
  busy: boolean;
  disabled: boolean;
  failed: boolean;
  onSync: () => void;
}) {
  if (!sync) return null;
  if (month < sync.fromMonth) {
    return <p className={s.sync}>Waffo 自动对账从 {sync.fromMonth} 财月开始，本期使用手工账单。</p>;
  }
  const error = failed || !!sync.error;
  const attention = error || !!auto?.warnings.length;
  const Icon = attention ? CircleAlert : auto ? CircleCheck : CircleDashed;
  return (
    <section className={s.sync} aria-label="Waffo 自动对账">
      <div className={s.syncInfo}>
        <h2>
          <Icon data-attention={attention} aria-hidden="true" />
          Waffo 每日自动对账
          {auto ? (
            <span>
              已匹配 {auto.matched} / {auto.expected} 笔
            </span>
          ) : (
            <span>本期尚未同步</span>
          )}
        </h2>
        {auto && <p>最近成功 {checkedTime.format(new Date(auto.asOf))} · 北京时间</p>}
        <p>按商户账单核对手续费和税费，未结算的手续费仍按费率预估。</p>
        {error && !busy && (
          <p role="alert">
            {sync.error &&
              sync.lastAttempt &&
              !failed &&
              `${checkedTime.format(new Date(sync.lastAttempt))} `}
            同步失败，已保留{auto ? '上次成功的账单' : '现有账单'}，请稍后重试。
          </p>
        )}
        {!!auto?.warnings.length && (
          <ul>
            {auto.warnings.map(warning => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        {!auto && !!sync.fingerprint && (
          <details>
            <summary>查看配对指纹</summary>
            <code>{sync.fingerprint}</code>
          </details>
        )}
      </div>
      <button type="button" onClick={onSync} aria-busy={busy} disabled={disabled || busy}>
        <RefreshCw aria-hidden="true" />
        {busy ? '同步中…' : error ? '重试同步' : '立即同步'}
      </button>
    </section>
  );
}

function Overview({
  data,
  summary,
  rate,
  syncFailed,
}: {
  data: FinanceData;
  summary: Summary;
  rate?: RevenueExchangeRate;
  syncFailed: boolean;
}) {
  const { total: t, rows } = summary;
  const approx = provisional(t) || syncFailed;
  const pending =
    t.pendingTax ||
    t.pendingFee ||
    t.pendingPayout ||
    t.pendingRefund ||
    t.unverified ||
    syncFailed;
  const payouts = data.book.payouts?.length
    ? data.book.payouts
    : (data.auto?.payouts ?? data.book.payouts);
  const refundTotal = t.refunds + t.refundFees;
  const extraFees = data.auto?.extraFees?.reduce((sum, row) => sum + row.amount, 0) ?? 0;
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
            {(t.count > 0 || t.fees > 0 || t.payout > 0 || refundTotal > 0 || pending) && (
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
            {t.fees === 0 && t.pendingFee > 0 && t.pendingFee === t.count ? '—' : money(t.fees)}
            {t.fees > 0 && <Yuan cents={t.fees} rate={rate} />}
            {extraFees > 0 && <small>含失败交易及 3DS 费用 {money(extraFees)}</small>}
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
            {payouts === null ? (
              <span>待核</span>
            ) : payouts.length ? (
              ` · ${payouts.length} 笔`
            ) : (
              ' · 未提现'
            )}
            {t.estimatedPayout && <span>含推算</span>}
          </dt>
          <dd>
            {payouts === null ? '—' : money(t.payout)}
            {t.payout > 0 && <Yuan cents={t.payout} rate={rate} />}
          </dd>
        </div>
        {refundTotal > 0 && (
          <div>
            <dt>退款及退款费{t.pendingRefund && <span>费用待核</span>}</dt>
            <dd>
              {money(refundTotal)}
              <Yuan cents={refundTotal} rate={rate} />
            </dd>
          </div>
        )}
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
          {t.estimatedPayout && '部分提现费按申请金额推算。'}
          {t.pendingRefund && '退款费待核对。'}
          {t.unverified && '本期自动对账尚未核实。'}
          {t.pendingFee || t.pendingTax || t.pendingPayout || t.pendingRefund
            ? '未确认的费用暂未扣除。'
            : '请以结算账单为准。'}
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
  const visible = active
    ? rows.filter(r => r.count || r.fees || r.adjustment || r.refunds || r.refundFees)
    : rows;
  const hasRefunds = summary.total.refunds + summary.total.refundFees > 0;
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
              {hasRefunds && <th>退款及退款费</th>}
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
                  {r.fees === 0 && r.pendingFee === r.count && r.count > 0 ? (
                    '待核'
                  ) : (
                    <>
                      {r.estimated > 0 && '≈ '}
                      {money(r.fees)}
                      {r.pendingFee > 0 && <small>部分待核</small>}
                    </>
                  )}
                </td>
                <td data-label="税费">
                  {r.pendingTax && r.taxes === 0 ? '待核' : money(r.taxes)}
                  {r.pendingTax > 0 && r.taxes > 0 && <small>部分待核</small>}
                </td>
                <td data-label="提现费">
                  {r.pendingPayout ? '待核' : money(r.payout)}
                  {r.estimatedPayout && r.payout > 0 && <small>含推算</small>}
                </td>
                {hasRefunds && (
                  <td data-label="退款及退款费">
                    {r.refunds || r.refundFees ? money(r.refunds + r.refundFees) : '—'}
                    {r.refundFees > 0 && <small>含退款费 {money(r.refundFees)}</small>}
                    {r.pendingRefund && <small>退款费待核</small>}
                  </td>
                )}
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
