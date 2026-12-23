import { z } from 'zod';

export { fiscalMonth, fiscalPeriod, monthSchema, periodLabel, shiftMonth } from './fiscal-month';

const cents = z.int().nonnegative().max(1_000_000_000_000);
const entry = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  fee: cents.nullable(),
  tax: cents.nullable(),
});

export const bookSchema = z.strictObject({
  revision: z.int().nonnegative(),
  checkedAt: z.iso.datetime().optional(),
  adjustments: z
    .array(
      z.strictObject({
        websiteId: z.string().min(1).max(64),
        amount: cents.positive(),
        note: z.string().trim().min(1).max(80),
      }),
    )
    .max(500)
    .optional(),
  entries: z
    .array(entry)
    .max(20000)
    .refine(rows => new Set(rows.map(r => r.key)).size === rows.length),
  // null = not checked, [] = checked and no payouts. These are merchant-level requests.
  payouts: z.array(cents.gt(1000)).max(1000).nullable(),
});

export type Book = z.infer<typeof bookSchema>;
export type Sale = {
  key: string;
  websiteId: string;
  day: string;
  provider: 'waffo' | 'pancake' | 'paypal' | 'unknown';
  amount: number;
};
export type FinanceData = {
  month: string;
  sites: { id: string; domain: string }[];
  sales: Sale[];
  otherCurrencies: string[];
  book: Book;
  sync?: { fingerprint: string; lastAttempt?: string; error?: string; fromMonth: string };
  auto?: {
    asOf: string;
    matched: number;
    expected: number;
    warnings: string[];
    entries: Book['entries'];
    extraFees?: { websiteId: string; amount: number }[];
    refunds: { websiteId: string; amount: number; fee: number | null }[];
    payouts: { amount: number; fee: number | null }[] | null;
  };
};

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export function money(cents: number) {
  return usd.format(cents / 100);
}
export function providerName(provider: Sale['provider']) {
  if (provider === 'paypal') return 'PayPal';
  if (provider === 'unknown') return '渠道待核';
  return 'Waffo Pancake';
}
function isPancake(provider: Sale['provider']) {
  return provider === 'waffo' || provider === 'pancake';
}

// https://docs.waffo.ai/mor/fees — the gateway charges on gross, including tax.
// Round estimated card fees up to a cent, consistent with observed USD statements.
// Explicit statement values (including a zero fee) always take precedence.
export function cardFee(amount: number) {
  return Math.ceil((amount * 39) / 1000) + 50;
}
export function payoutFee(amount: number) {
  return Math.max(1000, Math.round(amount / 100));
}

type Totals = {
  count: number;
  gross: number;
  fees: number;
  taxes: number;
  payout: number;
  adjustment: number;
  refunds: number;
  refundFees: number;
  pendingRefund: boolean;
  estimatedPayout: boolean;
  unverified: boolean;
  net: number;
  estimated: number;
  pendingTax: number;
  pendingFee: number;
  pendingPayout: boolean;
};
export type SiteSummary = Totals & {
  id: string;
  domain: string;
  providers: Set<string>;
  pancakeNet: number;
};
function empty(): Totals {
  return {
    count: 0,
    gross: 0,
    fees: 0,
    taxes: 0,
    payout: 0,
    adjustment: 0,
    refunds: 0,
    refundFees: 0,
    pendingRefund: false,
    estimatedPayout: false,
    unverified: false,
    net: 0,
    estimated: 0,
    pendingTax: 0,
    pendingFee: 0,
    pendingPayout: false,
  };
}
export function provisional(t: Totals) {
  return Boolean(
    t.estimated ||
      t.pendingFee ||
      t.pendingTax ||
      t.pendingPayout ||
      t.pendingRefund ||
      t.estimatedPayout ||
      t.unverified,
  );
}

// Allocate an actual pooled withdrawal fee only once. The largest remainders
// receive leftover cents, with a stable tie-breaker independent of table order.
function allocate(rows: SiteSummary[], fee: number) {
  if (!fee) return 0;
  const eligible = rows.filter(row => row.pancakeNet > 0);
  const weight = eligible.reduce((sum, row) => sum + BigInt(row.pancakeNet), 0n);
  if (weight === 0n) return fee;
  let rest = fee;
  const fractions = eligible.map(row => {
    const share = BigInt(fee) * BigInt(row.pancakeNet);
    row.payout = Number(share / weight);
    rest -= row.payout;
    return { row, remainder: share % weight };
  });
  fractions.sort((a, b) =>
    a.remainder === b.remainder
      ? a.row.id.localeCompare(b.row.id)
      : a.remainder > b.remainder
        ? -1
        : 1,
  );
  for (const { row } of fractions.slice(0, rest)) row.payout++;
  return 0;
}

export function summarize(data: FinanceData) {
  const rows: SiteSummary[] = data.sites.map(site => ({
    ...site,
    ...empty(),
    providers: new Set<string>(),
    pancakeNet: 0,
  }));
  const bySite = new Map(rows.map(r => [r.id, r]));
  const entries = new Map(data.book.entries.map(e => [e.key, e]));
  const automatic = new Map(data.auto?.entries.map(e => [e.key, e]));
  const manual = data.book.payouts?.map(amount => ({ amount, fee: null }));
  const payouts = manual?.length ? manual : (data.auto?.payouts ?? manual ?? null);
  for (const sale of data.sales) {
    const row = bySite.get(sale.websiteId);
    if (!row) throw new Error('Unmatched finance website');
    const saved = entries.get(sale.key);
    const synced = automatic.get(sale.key);
    const entry = { fee: saved?.fee ?? synced?.fee, tax: saved?.tax ?? synced?.tax };
    const pancake = isPancake(sale.provider);
    const fee = entry?.fee ?? (pancake ? cardFee(sale.amount) : 0);
    const tax = entry?.tax ?? 0;
    row.providers.add(providerName(sale.provider));
    row.count++;
    row.gross += sale.amount;
    row.fees += fee;
    row.taxes += tax;
    if (entry?.fee == null) {
      if (pancake) row.estimated++;
      else row.pendingFee++;
    }
    if (entry?.tax == null) row.pendingTax++;
    if (pancake) {
      row.pancakeNet += sale.amount - fee - tax;
      row.pendingPayout = payouts === null;
    }
  }
  for (const fee of data.auto?.extraFees ?? []) {
    const row = bySite.get(fee.websiteId);
    if (!row) throw new Error('Unmatched fee website');
    row.fees += fee.amount;
    row.pancakeNet -= fee.amount;
  }
  for (const refund of data.auto?.refunds ?? []) {
    const row = bySite.get(refund.websiteId);
    if (!row) throw new Error('Unmatched refund website');
    row.refunds += refund.amount;
    row.refundFees += refund.fee ?? 0;
    row.pendingRefund ||= refund.fee == null;
    row.pancakeNet -= refund.amount + (refund.fee ?? 0);
  }
  for (const adjustment of data.book.adjustments ?? []) {
    const row = bySite.get(adjustment.websiteId);
    if (!row) throw new Error('Unmatched finance website');
    row.adjustment += adjustment.amount;
  }
  const total = empty();
  total.payout = payouts?.reduce((s, n) => s + (n.fee ?? payoutFee(n.amount)), 0) ?? 0;
  total.estimatedPayout = payouts?.some(p => p.fee == null) ?? false;
  total.unverified = Boolean(
    data.auto?.warnings.length || (data.sync?.error && data.month >= data.sync.fromMonth),
  );
  const unallocated = allocate(rows, total.payout);
  for (const row of rows) {
    row.estimatedPayout = row.payout > 0 && total.estimatedPayout;
    row.net =
      row.gross - row.fees - row.taxes - row.payout - row.adjustment - row.refunds - row.refundFees;
    for (const field of [
      'count',
      'gross',
      'fees',
      'taxes',
      'adjustment',
      'refunds',
      'refundFees',
      'estimated',
      'pendingFee',
      'pendingTax',
    ] as const) {
      total[field] += row[field];
      if (!Number.isSafeInteger(total[field])) throw new Error('Finance amount overflow');
    }
    total.pendingPayout ||= row.pendingPayout;
    total.pendingRefund ||= row.pendingRefund;
  }
  total.net =
    total.gross -
    total.fees -
    total.taxes -
    total.payout -
    total.adjustment -
    total.refunds -
    total.refundFees;
  rows.sort((a, b) => b.gross - a.gross || a.domain.localeCompare(b.domain));
  return { rows, total, unallocated };
}
