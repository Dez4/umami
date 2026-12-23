import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import { isRelationalOnly } from './db';
import type { FinanceData } from './finance';
import prisma from './prisma';
import type { WaffoStatement } from './waffo-reconcile';

const feed = 'https://dodwqfzdvpbftzqsycft.supabase.co/functions/v1/waffo-finance-feed';
const key = 'finance:waffo:statement:v1';
const fromMonth = '2026-12';
const firstDay = `${fromMonth}-11`;
const interval = 60_000;
const expiry = 36 * 60 * 60 * 1000;
const cents = z.int().nonnegative().max(1_000_000_000_000);
const payment = z.strictObject({
  day: z.iso.date().refine(day => day >= firstDay),
  amount: cents.positive(),
  fee: cents.nullable(),
});
const refund = payment.extend({
  domain: z
    .hostname()
    .max(253)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
});
const sale = refund
  .extend({ tax: cents.nullable(), createdDay: z.iso.date().optional() })
  .refine(r => (r.tax ?? 0) <= r.amount && (!r.createdDay || r.createdDay <= r.day));
const debit = refund
  .extend({ gross: cents.positive().optional() })
  .refine(r => !r.gross || r.gross >= r.amount);
const payout = payment.refine(r => r.amount > 1000 && (r.fee ?? 0) <= r.amount);
// With strictNullChecks disabled Zod infers nullable properties as optional.
// The wire contract still requires an explicit number or null for fee and tax.
const statement = z
  .strictObject({
    asOf: z.iso.datetime({ offset: true }),
    fromMonth: z.literal(fromMonth),
    sales: z.array(sale).max(20000),
    refunds: z.array(debit).max(20000),
    extraFees: z
      .array(refund.omit({ fee: true }))
      .max(20000)
      .optional(),
    payouts: z.array(payout).max(1000),
    warnings: z
      .array(z.string().regex(/^(?:20\d{2}-(?:0[1-9]|1[0-2])|ALL):[A-Z_]{1,64}$/))
      .max(1000),
  })
  .refine(s => {
    const time = Date.parse(s.asOf);
    if (!Number.isFinite(time)) return false;
    const lastDay = new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
    let total = 0;
    for (const rows of [s.sales, s.refunds, s.payouts, s.extraFees ?? []]) {
      for (const row of rows) {
        if (row.day > lastDay) return false;
        total += row.amount + ('fee' in row ? (row.fee ?? 0) : 0);
      }
    }
    return lastDay >= firstDay && Number.isSafeInteger(total);
  }) as z.ZodType<WaffoStatement>;
const snapshot = z.strictObject({
  lastAttempt: z.iso.datetime(),
  status: z.enum(['pending', 'ready', 'failed', 'incomplete']),
  source: statement.optional(),
});
type Snapshot = z.infer<typeof snapshot>;

function credentials() {
  const secret = process.env.CRON_SECRET;
  if (
    process.env.VERCEL_ENV !== 'production' ||
    process.env.NODE_ENV !== 'production' ||
    process.env.CLOUD_MODE ||
    !isRelationalOnly() ||
    !secret ||
    secret.trim().length < 32
  )
    return;
  return createHmac('sha256', secret).update('umami:waffo-finance-feed:reader:v1').digest('hex');
}

function settings() {
  const { client } = prisma;
  return ('$primary' in client ? client.$primary() : client).appSetting;
}

async function read() {
  const row = await settings().findUnique({ where: { key } });
  return { value: row?.value, state: row ? snapshot.parse(JSON.parse(row.value)) : undefined };
}

// Claim a short lease before contacting the feed. A delayed worker must compare
// its exact claim again before it can replace either the statement or its status.
async function replace(previous: string | undefined, value: string) {
  const db = settings();
  if (previous === undefined) {
    await db.create({ data: { key, value } });
    return true;
  }
  const result = await db.updateMany({ where: { key, value: previous }, data: { value } });
  return result.count === 1;
}

function stale(source: WaffoStatement) {
  return Date.now() - Date.parse(source.asOf) >= expiry;
}

function issue(state: Snapshot) {
  const outdated = state.source && stale(state.source);
  if (state.status === 'incomplete') {
    return outdated
      ? '账单不完整，已保留旧账单。数据超过 36 小时未更新。'
      : '账单不完整，已保留上次成功同步的数据。';
  }
  if (outdated) return '账单已超过 36 小时未更新，请核对。';
  if (
    state.status === 'failed' ||
    (state.status === 'pending' && Date.now() - Date.parse(state.lastAttempt) >= interval)
  ) {
    return '账单同步失败，请稍后重试。';
  }
}

export async function getWaffoSync(): Promise<{
  sync?: FinanceData['sync'];
  source?: WaffoStatement;
}> {
  const reader = credentials();
  if (!reader) return {};
  const fingerprint = createHash('sha256').update(reader).digest('hex');
  const sync = { fingerprint, fromMonth };
  try {
    const { state } = await read();
    if (!state) return { sync };
    return {
      sync: { ...sync, lastAttempt: state.lastAttempt, error: issue(state) },
      source: state.source,
    };
  } catch {
    return { sync: { ...sync, error: '无法读取账单，请稍后重试。' } };
  }
}

// No order identifiers cross the boundary. Compare multisets so that duplicate
// sales and known zero fees count, regardless of the order of the feed.
function counts(source: WaffoStatement) {
  const groups = new Map<string, { rows: number; fees: number; taxes: number }>();
  for (const kind of ['sales', 'refunds', 'payouts', 'extraFees'] as const) {
    for (const row of source[kind] ?? []) {
      const domain = 'domain' in row ? row.domain : '';
      // Clearing can reveal a payment completed after midnight or a tax
      // reversal on a refund. Preserve the original comparison bucket.
      const day = 'createdDay' in row ? (row.createdDay ?? row.day) : row.day;
      const gross = 'gross' in row ? (row.gross ?? row.amount) : row.amount;
      const id = `${kind}:${domain}:${day}:${gross}`;
      const group = groups.get(id) ?? { rows: 0, fees: 0, taxes: 0 };
      group.rows++;
      if ('fee' in row && row.fee !== null) group.fees++;
      if ('tax' in row && row.tax !== null) group.taxes++;
      groups.set(id, group);
    }
  }
  return groups;
}

function complete(next: WaffoStatement, previous?: WaffoStatement) {
  const asOf = Date.parse(next.asOf);
  if (stale(next) || asOf > Date.now() + interval) return false;
  if (!previous) return true;
  if (asOf < Date.parse(previous.asOf)) return false;
  const current = counts(next);
  for (const [id, old] of counts(previous)) {
    const group = current.get(id);
    if (!group || group.rows < old.rows || group.fees < old.fees || group.taxes < old.taxes) {
      return false;
    }
  }
  return true;
}

async function fetchStatement(reader: string) {
  const response = await fetch(feed, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-finance-reader': reader },
    body: '{}',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(25_000),
  });
  if (response.status !== 200 || !response.body) return;
  const stream = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await stream.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 8 * 1024 * 1024) {
      await stream.cancel();
      return;
    }
    chunks.push(value);
  }
  return statement.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

export async function syncWaffo(): Promise<boolean> {
  const reader = credentials();
  if (!reader) return false;
  try {
    const { value, state } = await read();
    if (state && Date.now() - Date.parse(state.lastAttempt) < interval) {
      return state.status === 'ready' && !issue(state);
    }
    const lastAttempt = new Date().toISOString();
    const pending: Snapshot = { lastAttempt, status: 'pending', source: state?.source };
    const claim = JSON.stringify(pending);
    if (!(await replace(value, claim))) return false;
    const next = await fetchStatement(reader).catch(() => undefined);
    const result: Snapshot = { ...pending, status: 'failed' };
    if (next) {
      if (complete(next, pending.source)) {
        result.status = 'ready';
        result.source = next;
      } else {
        result.status = 'incomplete';
      }
    }
    return (await replace(claim, JSON.stringify(result))) && result.status === 'ready';
  } catch {
    // A lost first-insert race, DB failure or exception must not expose request data.
    return false;
  }
}
