import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type Book, bookSchema, fiscalPeriod, monthSchema, type Sale } from '@/lib/finance';
import { hasMerchantSite, isFinanceAdmin, ownsMerchant } from '@/lib/finance-access';
import prisma from '@/lib/prisma';
import { parseRequest } from '@/lib/request';
import { badRequest, forbidden, json, notFound, serviceUnavailable } from '@/lib/response';
import { reconcile } from '@/lib/waffo-reconcile';
import { getWaffoSync } from '@/lib/waffo-sync';

const readSchema = z.object({ month: monthSchema });
const writeSchema = readSchema.extend({ book: bookSchema });
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

function conflict() {
  return Response.json(
    { error: { message: 'Finance book changed', code: 'revision-conflict', status: 409 } },
    { status: 409 },
  );
}

function primary() {
  const { client } = prisma;
  return '$primary' in client ? client.$primary() : client;
}

async function readSales(db: ReturnType<typeof primary>, userId: string, month: string) {
  const { start, end } = fiscalPeriod(month);
  // Use the same personal + team scope as the dashboard, including zero-order sites.
  const rows = await db.website.findMany({
    where: {
      deletedAt: null,
      OR: [{ userId }, { team: { deletedAt: null, members: { some: { userId } } } }],
    },
    orderBy: [{ domain: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      domain: true,
      name: true,
      revenue: {
        where: {
          eventName: 'purchase_success',
          revenue: { gt: 0 },
          createdAt: { gte: start, lt: end },
        },
        select: { id: true, eventId: true, createdAt: true, currency: true, revenue: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
  });

  const sites = rows.map(({ id, domain, name }) => ({ id, domain: domain?.trim() || name }));
  const other = new Set<string>();
  const purchases = rows.flatMap(({ id: websiteId, revenue }) =>
    revenue.flatMap(row => {
      const currency = row.currency.trim().toUpperCase();
      if (currency !== 'USD') {
        other.add(/^[A-Z]{3}$/.test(currency) ? currency : '未知');
        return [];
      }
      // PostgreSQL stores decimal(19,4). Round in decimal before converting to a JS number.
      const amount = row.revenue.mul(100).toDecimalPlaces(0, 4).toNumber();
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid USD purchase');
      return [
        {
          key: createHash('sha256').update(websiteId).update(row.id).digest('hex'),
          websiteId,
          day: day.format(row.createdAt),
          amount,
          eventId: row.eventId,
        },
      ];
    }),
  );

  // Scope by both keys. Duplicate property rows must never multiply the purchase.
  const providers = new Map<string, Sale['provider']>();
  const ids = [...new Set(purchases.map(p => p.eventId))];
  for (let i = 0; i < ids.length; i += 1000) {
    const properties = await db.eventData.findMany({
      where: {
        dataKey: 'provider',
        websiteId: { in: sites.map(site => site.id) },
        websiteEventId: { in: ids.slice(i, i + 1000) },
      },
      select: { websiteId: true, websiteEventId: true, stringValue: true },
    });
    for (const { websiteId, websiteEventId, stringValue } of properties) {
      const key = `${websiteId}:${websiteEventId}`;
      const value = stringValue?.trim().toLowerCase();
      const known = value === 'pancake' || value === 'waffo' || value === 'paypal';
      providers.set(
        key,
        known && (!providers.has(key) || providers.get(key) === value) ? value : 'unknown',
      );
    }
  }
  const sales: Sale[] = purchases.map(({ eventId, ...sale }) => ({
    ...sale,
    provider: providers.get(`${sale.websiteId}:${eventId}`) ?? 'unknown',
  }));
  return { month, sites, sales, otherCurrencies: [...other].sort() };
}

async function finance(request: Request, save: boolean) {
  if (process.env.CLOUD_MODE) return notFound();
  const { auth, query, body, error } = await parseRequest(request, save ? writeSchema : readSchema);
  if (error) return error();
  if (!isFinanceAdmin(auth)) {
    return forbidden();
  }

  // On ClickHouse instances the PostgreSQL revenue table does not reflect current sales.
  if (process.env.CLICKHOUSE_URL) return serviceUnavailable();

  const userId = auth.user.id;
  const month = save ? body.month : query.month;
  const key = `finance:${userId}:${month}`;
  const db = primary();
  const [data, row] = await Promise.all([
    readSales(db, userId, month),
    db.appSetting.findUnique({ where: { key } }),
  ]);
  const current: Book = row
    ? bookSchema.parse(JSON.parse(row.value))
    : { revision: 0, entries: [], payouts: null };
  const allowed = new Map(data.sales.map(s => [s.key, s.amount]));
  const siteIds = new Set(data.sites.map(s => s.id));
  const includeSync = hasMerchantSite(data.sites) && (await ownsMerchant(userId));
  const { sync, source } = includeSync ? await getWaffoSync() : {};
  function report(book: Book) {
    const view = { ...data, book };
    const result = source ? reconcile(view, source) : view;
    return json({ ...result, sync });
  }
  if (!save) {
    return report({
      ...current,
      entries: current.entries.filter(e => allowed.has(e.key)),
      adjustments: current.adjustments?.filter(a => siteIds.has(a.websiteId)),
    });
  }

  const incoming: Book = body.book;
  if (incoming.revision !== current.revision) return conflict();
  if (
    incoming.entries.some(e => !allowed.has(e.key) || (e.tax ?? 0) > allowed.get(e.key)) ||
    incoming.adjustments?.some(a => !siteIds.has(a.websiteId))
  ) {
    return badRequest();
  }

  const book = { ...incoming, revision: current.revision + 1, checkedAt: new Date().toISOString() };
  // Don't erase notes for a website temporarily outside this administrator's scope.
  const hidden = current.entries.filter(e => !allowed.has(e.key));
  const hiddenAdjustments = current.adjustments?.filter(a => !siteIds.has(a.websiteId)) ?? [];
  const saved = bookSchema.safeParse({
    ...book,
    entries: [...book.entries, ...hidden],
    adjustments: hiddenAdjustments.length
      ? [...(book.adjustments ?? []), ...hiddenAdjustments]
      : book.adjustments,
  });
  if (!saved.success) return badRequest();
  const value = JSON.stringify(saved.data);
  if (row) {
    const result = await db.appSetting.updateMany({
      where: { key, value: row.value },
      data: { value },
    });
    if (!result.count) return conflict();
  } else {
    try {
      await db.appSetting.create({ data: { key, value } });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        return conflict();
      }
      throw error;
    }
  }
  return report(book);
}

async function handle(request: Request, save: boolean) {
  const response = await finance(request, save).catch(() => serviceUnavailable());
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(request: Request) {
  return handle(request, false);
}

export async function POST(request: Request) {
  return handle(request, true);
}
