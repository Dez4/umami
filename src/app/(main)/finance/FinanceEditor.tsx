'use client';

import { Plus, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  type Book,
  bookSchema,
  cardFee,
  type FinanceData,
  money,
  payoutFee,
  periodLabel,
  providerName,
} from '@/lib/finance';
import s from './FinanceEditor.module.css';

type Props = {
  data: FinanceData;
  saving: boolean;
  error: string;
  onSave: (book: Book) => void;
  onClose: () => void;
};

const payoutModes = ['待核对', '本月未提现', '已提现'] as const;

function dollars(value: number | null | undefined) {
  return value == null ? '' : (value / 100).toFixed(2);
}

// Accept dollars with up to two decimal places. Blank is unknown, never zero.
function cents(value: string) {
  const text = value.trim();
  if (!text) return null;
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(text)) return Number.NaN;
  const [whole, fraction = ''] = text.split('.');
  const amount = Number(whole + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : Number.NaN;
}

export function FinanceEditor({ data, saving, error, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Keep the draft tied to the revision that the administrator actually opened.
  const [{ book, sales, sites, month, auto }] = useState(data);
  const hasPayouts = auto?.payouts != null;
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<(typeof payoutModes)[number]>(
    book.payouts?.length ? '已提现' : book.payouts === null || hasPayouts ? '待核对' : '本月未提现',
  );
  const [rows, setRows] = useState(() =>
    (book.payouts?.length ? book.payouts : [null]).map((v, id) => ({ id, value: dollars(v) })),
  );
  const nextId = useRef(rows.length);
  const [deductions, setDeductions] = useState(() =>
    (book.adjustments ?? []).map((row, id) => ({ ...row, id })),
  );
  const nextDeduction = useRef(deductions.length);
  const amounts = rows.map(r => cents(r.value));
  const fees = amounts.map(a => (a > 1000 ? payoutFee(a) : null));
  const recorded = new Map(book.entries.map(entry => [entry.key, entry]));
  const synced = new Map(auto?.entries.map(entry => [entry.key, entry]));
  const domains = new Map(sites.map(site => [site.id, site.domain]));
  const label = (i: number) => {
    const sale = sales[i];
    return [
      sale.day,
      domains.get(sale.websiteId) || '未匹配站点',
      providerName(sale.provider),
      `第${i + 1}笔`,
    ].join(' ');
  };

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const invalid = (name: string, text: string) => {
      setMessage(text);
      form.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
    };
    const entries: Book['entries'] = [];
    for (const [i, sale] of sales.entries()) {
      const fee = cents(String(values.get(`fee${i}`)));
      const tax = cents(String(values.get(`tax${i}`)));
      const badFee = Number.isNaN(fee);
      if (badFee || Number.isNaN(tax)) {
        return invalid(
          (badFee ? 'fee' : 'tax') + i,
          `第${i + 1}笔金额须为非负美元数，最多两位小数。`,
        );
      }
      if (tax > sale.amount) return invalid(`tax${i}`, '税费不能超过该笔 GMV。');
      if (tax !== null || fee !== null) entries.push({ key: sale.key, tax, fee });
    }
    const adjustments = [];
    for (const [i, row] of deductions.entries()) {
      const websiteId = String(values.get(`site${row.id}`));
      const amount = cents(String(values.get(`amount${row.id}`)));
      const note = String(values.get(`note${row.id}`)).trim();
      if (!domains.has(websiteId))
        return invalid(`site${row.id}`, `请选择第${i + 1}笔扣款的网站。`);
      if (!(amount > 0))
        return invalid(`amount${row.id}`, `第${i + 1}笔扣款须为正数，最多两位小数。`);
      if (!note || note.length > 80)
        return invalid(`note${row.id}`, `请填写第${i + 1}笔扣款的简短备注，限 80 字。`);
      adjustments.push({ websiteId, amount, note });
    }
    if (mode === '已提现') {
      const i = fees.indexOf(null);
      if (i !== -1) return invalid(`payout${i}`, '每笔申请金额须大于 $10，最多两位小数。');
    }
    const parsed = bookSchema.safeParse({
      revision: book.revision,
      entries,
      adjustments,
      // Preserve the original empty manual ledger. Automatic payouts are never copied into it.
      payouts:
        mode === '已提现'
          ? amounts
          : mode === '本月未提现' || (hasPayouts && book.payouts?.length === 0)
            ? []
            : null,
    });
    if (!parsed.success) return setMessage('账单未保存，请检查金额范围和笔数。');
    setMessage('');
    onSave(parsed.data);
  }

  return (
    <dialog
      ref={dialog}
      className={s.dialog}
      aria-labelledby="finance-editor-title"
      onCancel={event => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form onSubmit={submit} onChange={() => setMessage('')} autoComplete="off">
        <header>
          <div>
            <h2 id="finance-editor-title">核对账单</h2>
            <p>{periodLabel(month)} · 北京时间 · USD</p>
          </div>
          <button aria-label="关闭" type="button" disabled={saving} onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className={s.body}>
          <fieldset disabled={saving}>
            <legend>订单费用 · {sales.length} 笔</legend>
            <p>
              仅填写需要手动核对的金额。留空沿用同步值，填 0
              表示确认无费用。尚无实际手续费时按银行卡费率预估。
            </p>
            {sales.length > 0 && (
              <div className={s.table}>
                <div className={s.head} aria-hidden="true">
                  <span>站点与日期</span>
                  <span>支付渠道</span>
                  <span>GMV</span>
                  <span>手续费</span>
                  <span>税费</span>
                </div>
                {sales.map((sale, i) => {
                  const saved = recorded.get(sale.key);
                  const actual = synced.get(sale.key);
                  const card = sale.provider === 'waffo' || sale.provider === 'pancake';
                  return (
                    <div className={s.line} key={sale.key}>
                      <div className={s.site}>
                        <strong>{domains.get(sale.websiteId) || '未匹配站点'}</strong>
                        <small>
                          {sale.day} · 第{i + 1}笔
                        </small>
                      </div>
                      <span className={s.provider}>{providerName(sale.provider)}</span>
                      <strong className={s.amount}>{money(sale.amount)}</strong>
                      <label>
                        <span>手续费</span>
                        <input
                          name={`fee${i}`}
                          aria-label={`${label(i)} 手续费`}
                          inputMode="decimal"
                          defaultValue={dollars(saved?.fee)}
                          placeholder={
                            actual?.fee != null
                              ? `同步 ${money(actual.fee)}`
                              : card
                                ? `预估 ${money(cardFee(sale.amount))}`
                                : '待核对'
                          }
                        />
                      </label>
                      <label>
                        <span>税费</span>
                        <input
                          name={`tax${i}`}
                          aria-label={`${label(i)} 税费`}
                          inputMode="decimal"
                          defaultValue={dollars(saved?.tax)}
                          placeholder={actual?.tax != null ? `同步 ${money(actual.tax)}` : '待核对'}
                        />
                      </label>
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>
          <fieldset disabled={saving}>
            <legend>其他扣款</legend>
            <p>
              记录测试订单等额外成本。已在订单、退款或提现中计算的费用请勿重复填写。备注限 80
              字，请勿填写个人或订单信息。
            </p>
            {!!auto?.extraFees?.length && (
              <details className={s.synced}>
                <summary>已计入失败交易及 3DS 费用，查看明细</summary>
                {auto.extraFees.map((row, i) => (
                  <p key={`${row.websiteId}-${i}`}>
                    {domains.get(row.websiteId) || '未匹配站点'} · {money(row.amount)}
                  </p>
                ))}
              </details>
            )}
            {!!auto?.refunds.length && (
              <details className={s.synced} open>
                <summary>自动计入 {auto.refunds.length} 笔退款，请勿重复扣款</summary>
                {auto.refunds.map((row, i) => (
                  <p key={`${row.websiteId}-${i}`}>
                    {domains.get(row.websiteId) || '未匹配站点'} · 退款 {money(row.amount)} · 退款费{' '}
                    {row.fee == null ? '待核对' : money(row.fee)}
                  </p>
                ))}
              </details>
            )}
            {deductions.map((row, i) => (
              <div key={row.id} className={s.deduction}>
                <label>
                  网站
                  <select
                    aria-label={`第${i + 1}笔扣款网站`}
                    name={`site${row.id}`}
                    defaultValue={row.websiteId}
                  >
                    <option value="">选择网站</option>
                    {sites.map(site => (
                      <option key={site.id} value={site.id}>
                        {site.domain}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  扣款金额
                  <input
                    name={`amount${row.id}`}
                    inputMode="decimal"
                    aria-label={`第${i + 1}笔扣款金额`}
                    placeholder="USD"
                    defaultValue={dollars(row.amount)}
                  />
                </label>
                <label>
                  备注
                  <input
                    name={`note${row.id}`}
                    aria-label={`第${i + 1}笔扣款备注`}
                    type="text"
                    maxLength={80}
                    placeholder="填写扣款原因"
                    defaultValue={row.note}
                  />
                </label>
                <button
                  type="button"
                  aria-label={`移除第${i + 1}笔扣款`}
                  onClick={() => setDeductions(deductions.filter(r => r.id !== row.id))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className={s.add}
              disabled={!sites.length}
              onClick={() =>
                setDeductions([
                  ...deductions,
                  { websiteId: '', amount: null, note: '', id: nextDeduction.current++ },
                ])
              }
            >
              <Plus size={15} />
              添加扣款
            </button>
          </fieldset>
          <fieldset disabled={saving}>
            <legend>Waffo 商户提现</legend>
            <p>
              手工填写时请录入整月的每笔申请金额，按每笔 1% 推算提现费，最低
              $10。合并提现只记录一次。
            </p>
            {hasPayouts && (
              <div className={s.synced}>
                <strong>账单已同步 {auto.payouts.length} 笔提现</strong>
                {auto.payouts.map((row, i) => (
                  <p key={`${row.amount}-${i}`}>
                    申请金额 {money(row.amount)} · 提现费 {money(row.fee ?? payoutFee(row.amount))}
                    {row.fee == null && '（推算）'}
                  </p>
                ))}
                {mode === '已提现' && <p>保存后仅采用手填提现记录。</p>}
              </div>
            )}
            <div className={s.modes}>
              {payoutModes
                .filter(m => !hasPayouts || m !== '本月未提现')
                .map(m => (
                  <label key={m}>
                    <input
                      name="payout-mode"
                      type="radio"
                      value={m}
                      checked={mode === m}
                      onChange={() => setMode(m)}
                    />
                    {hasPayouts ? (m === '待核对' ? '采用自动账单' : '手工填写整月提现') : m}
                  </label>
                ))}
            </div>
            {mode === '已提现' && (
              <>
                {rows.map((row, i) => (
                  <div key={row.id} className={s.payout}>
                    <label>
                      第{i + 1}笔申请金额
                      <input
                        name={`payout${i}`}
                        inputMode="decimal"
                        value={row.value}
                        placeholder="USD"
                        onChange={e =>
                          setRows(
                            rows.map(r => (r.id === row.id ? { ...r, value: e.target.value } : r)),
                          )
                        }
                      />
                    </label>
                    <span>提现费 {fees[i] === null ? '—' : money(fees[i])}</span>
                    <button
                      type="button"
                      aria-label={`移除第${i + 1}笔提现`}
                      disabled={rows.length === 1}
                      onClick={() => setRows(rows.filter(r => r.id !== row.id))}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
                <div className={s.total}>
                  <button
                    type="button"
                    onClick={() => setRows([...rows, { id: nextId.current++, value: '' }])}
                  >
                    <Plus size={15} />
                    添加一笔
                  </button>
                  <strong>
                    提现费合计{' '}
                    {fees.includes(null) ? '—' : money(fees.reduce((sum, n) => sum + n, 0))}
                  </strong>
                </div>
              </>
            )}
          </fieldset>
        </div>
        <footer>
          {message || error ? (
            <span role="alert">{message || error}</span>
          ) : (
            <span>仅保存到 Umami，不会发起提现或扣款。</span>
          )}
          <button type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" disabled={saving}>
            {saving ? '保存中…' : '保存账单'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
