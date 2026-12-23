import { z } from 'zod';
import { type FinanceData, type Sale, shiftMonth } from './finance';

// Amounts are USD cents. All dates have already been converted to Beijing days.
type Payment = { day: string; amount: number; fee: number | null };
type Refund = Payment & { domain: string; gross?: number };
type StatementSale = Payment & { domain: string; tax: number | null; createdDay?: string };
export type WaffoStatement = {
  asOf: string;
  fromMonth: string;
  sales: StatementSale[];
  refunds: Refund[];
  extraFees?: { day: string; domain: string; amount: number }[];
  payouts: Payment[];
  warnings: string[];
};

const date = z.iso.date();
const domainKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
const cents = (value: number) => Number.isSafeInteger(value) && value >= 0;
const optionalCents = (value: number | null) => value === null || cents(value);
const messages = new Map([
  ['FEE', '账单手续费异常，待核对。'],
  ['TAX', '含税金额与实收金额不符，待核对。'],
  ['REFUND', '退款税款或费用待核对。'],
  ['PAYOUT', '有提现在途或待核对。'],
  ['DISPUTE', '有拒付待核对。'],
  ['CURRENCY', '非美元交易未计入美元报表。'],
  ['UNMATCHED', '部分交易无法识别所属店铺。'],
]);

// The statement only augments a read. Never save inferred matches to the manual ledger.
export function reconcile(data: FinanceData, source: WaffoStatement): FinanceData {
  if (data.month < source.fromMonth) return data;
  const start = `${data.month}-11`;
  const end = `${shiftMonth(data.month, 1)}-11`;
  const warnings = new Set<string>();
  for (const warning of source.warnings) {
    const separator = warning.indexOf(':');
    const scope = warning.slice(0, separator);
    if (separator < 0 || (scope !== data.month && scope !== 'ALL')) continue;
    warnings.add(messages.get(warning.slice(separator + 1)) ?? '账单存在异常，请核对。');
  }
  const auto: NonNullable<FinanceData['auto']> = {
    asOf: source.asOf,
    expected: 0,
    matched: 0,
    warnings: [],
    entries: [],
    refunds: [],
    payouts: null,
  };
  function inPeriod({ day, amount }: Pick<Payment, 'day' | 'amount'>) {
    const validDay = date.safeParse(day).success;
    if (validDay && (day < start || day >= end)) return false;
    if (!validDay || !cents(amount) || amount === 0) {
      warnings.add('存在日期或金额异常的记录，已跳过，请核对账单。');
      return false;
    }
    return true;
  }

  // Never pick an arbitrary website if two visible sites share a domain.
  const domains = new Map<string, string | null>();
  const sites = new Map(data.sites.map(site => [site.id, site.domain]));
  for (const site of data.sites) {
    const key = domainKey(site.domain);
    if (key) domains.set(key, domains.has(key) ? null : site.id);
  }
  function findSite(domain: string) {
    const id = domains.get(domainKey(domain));
    if (!id) warnings.add('部分账单无法唯一匹配到可见网站，已跳过。');
    return id;
  }

  const groups = new Map<string, { local: Sale[]; remote: StatementSale[] }>();
  function group(id: string, { day, amount }: Pick<Payment, 'day' | 'amount'>) {
    const key = JSON.stringify([id, day, amount]);
    if (!groups.has(key)) groups.set(key, { local: [], remote: [] });
    return groups.get(key);
  }
  for (const sale of data.sales) {
    if (sale.provider !== 'waffo' && sale.provider !== 'pancake') continue;
    if (!inPeriod(sale)) continue;
    auto.expected++;
    const domain = sites.get(sale.websiteId);
    if (findSite(domain ?? '') === sale.websiteId) group(sale.websiteId, sale).local.push(sale);
  }
  for (const sale of source.sales) {
    if (!inPeriod(sale)) continue;
    const id = findSite(sale.domain);
    if (id) group(id, sale).remote.push(sale);
  }

  const manual = new Map(data.book.entries.map(entry => [entry.key, entry]));
  for (const { local, remote } of groups.values()) {
    // Neither order nor position in a statement identifies a sale.
    if (local.length !== remote.length) {
      warnings.add('部分同站、同日、同金额的付款笔数不一致，未自动匹配。');
      continue;
    }
    const { fee, tax, amount } = remote[0];
    if (!optionalCents(fee) || !optionalCents(tax) || (tax ?? 0) > amount) {
      warnings.add('部分交易费税异常，未自动匹配。');
      continue;
    }
    if (remote.some(row => row.fee !== fee || row.tax !== tax)) {
      warnings.add('同日同价的多笔付款费税不同，无法逐笔对应，已跳过整组。');
      continue;
    }
    for (const { key } of local) {
      const entry = manual.get(key);
      if (
        (entry?.fee != null && fee != null && entry.fee !== fee) ||
        (entry?.tax != null && tax != null && entry.tax !== tax)
      ) {
        warnings.add('账单费税与人工记录不符，已保留人工值。');
      }
      const row = { key, fee: entry?.fee ?? fee, tax: entry?.tax ?? tax };
      if (row.fee === null || row.tax === null) warnings.add('部分付款的手续费或税费仍待核对。');
      auto.entries.push(row);
      auto.matched++;
    }
  }

  // Refunds belong to the refund month, even if the original sale is no longer visible.
  for (const refund of source.refunds) {
    if (!inPeriod(refund)) continue;
    const { domain, amount, fee } = refund;
    const websiteId = findSite(domain);
    if (!websiteId) continue;
    if (!optionalCents(fee)) {
      warnings.add('部分退款手续费异常，已跳过对应退款。');
      continue;
    }
    const conflict = data.book.adjustments?.some(
      item =>
        item.websiteId === websiteId &&
        (item.amount === amount ||
          item.amount === amount + (fee ?? 0) ||
          /退款|退单|refund/i.test(item.note)),
    );
    if (conflict) {
      warnings.add('退款可能与该站人工扣款重复，已跳过自动扣款，请核对。');
      continue;
    }
    if (fee === null) warnings.add('部分退款的手续费仍待核对。');
    auto.refunds.push({ websiteId, amount, fee });
  }

  if (source.extraFees) {
    // Failed attempts may all cost the same. Only explicit manual notes indicate overlap.
    const recorded = new Set(
      (data.book.adjustments ?? [])
        .filter(item => /失败|3[\s-]*d[\s-]*s|failed|failure|declined/i.test(item.note))
        .map(item => item.websiteId),
    );
    auto.extraFees = [];
    for (const charge of source.extraFees) {
      if (!inPeriod(charge)) continue;
      const websiteId = findSite(charge.domain);
      if (!websiteId) continue;
      if (recorded.has(websiteId)) {
        warnings.add('失败交易或 3DS 手续费可能与人工扣款重复，已跳过该站自动扣款，请核对。');
        continue;
      }
      auto.extraFees.push({ websiteId, amount: charge.amount });
    }
  }

  if (data.book.payouts?.length) {
    warnings.add('本财月已人工录入提现，已优先采用人工记录，请核对是否有新增提现。');
  } else {
    auto.payouts = [];
    for (const payout of source.payouts) {
      if (!inPeriod(payout)) continue;
      const { amount, fee } = payout;
      if (amount <= 1000 || !optionalCents(fee) || (fee ?? 0) > amount) {
        warnings.add('部分提现金额或手续费异常，已跳过。');
        continue;
      }
      if (fee === null) warnings.add('部分提现的手续费仍待核对。');
      auto.payouts.push({ amount, fee });
    }
  }
  auto.warnings = [...warnings];
  return { ...data, auto };
}
