import { Prisma, type PrismaClient } from '@/generated/prisma/client';
import { EVENT_TYPE } from '@/lib/constants';
import { isRelationalOnly } from '@/lib/db';
import prisma, { getSchema } from '@/lib/prisma';
import { normalizeSession } from '../sessions/createSession';
import { getWebsiteEventRow, type SaveEventArgs } from './saveEvent';
import { getEventDataRows } from './saveEventData';

export type VisitItem = { id: string; args: SaveEventArgs };

const visitTypes = new Set<number>([
  EVENT_TYPE.pageView,
  EVENT_TYPE.customEvent,
  EVENT_TYPE.performance,
]);

function sessionRow(args: SaveEventArgs) {
  const {
    sessionId,
    websiteId,
    browser,
    os,
    device,
    screen,
    language,
    country,
    region,
    city,
    createdAt,
  } = args;
  return normalizeSession({
    id: sessionId,
    websiteId,
    browser,
    os,
    device,
    screen,
    language,
    country,
    region,
    city,
    createdAt,
  });
}

async function saveSessions(tx: Prisma.TransactionClient, items: VisitItem[]) {
  // A batch can contain many events for one session, in any order.
  const first = new Map<string, SaveEventArgs>();
  for (const { args } of items) {
    const previous = first.get(args.sessionId);
    if (!previous || previous.createdAt > args.createdAt) first.set(args.sessionId, args);
  }
  const sessions = Array.from(first.values(), sessionRow);

  // A newer event may already have arrived via the direct fallback. Only move
  // the start time back, never replace an existing visitor's identity.
  await tx.$executeRaw`
    INSERT INTO session (session_id, website_id, browser, os, device, screen, language, country, region, city, created_at)
    SELECT id, "websiteId", browser, os, device, screen, language, country, region, city, "createdAt"
    FROM jsonb_to_recordset(${JSON.stringify(sessions)}::jsonb)
      AS s(id uuid, "websiteId" uuid, browser text, os text, device text, screen text,
           language text, country text, region text, city text, "createdAt" timestamptz)
    ORDER BY id
    ON CONFLICT (session_id) DO UPDATE SET created_at = excluded.created_at
      WHERE session.website_id = excluded.website_id
        AND (session.created_at IS NULL OR session.created_at > excluded.created_at)
  `;
}

/** Acknowledge the original IDs only after the whole Postgres transaction commits. */
export async function saveVisitBatch(items: VisitItem[]): Promise<string[]> {
  if (!items.length) return [];
  if (!isRelationalOnly()) throw new Error('Visit batches require PostgreSQL.');

  const unique = new Map<string, VisitItem>();
  for (const item of items) {
    const { args } = item;
    if (
      !visitTypes.has(args.eventType) ||
      args.distinctId ||
      args.eventName === 'purchase_success' ||
      Object.hasOwn(args.eventData ?? {}, 'revenue') ||
      !(args.createdAt instanceof Date) ||
      !Number.isFinite(args.createdAt.getTime())
    ) {
      throw new Error('Invalid queued visit.');
    }
    unique.set(item.id.toLowerCase(), item);
  }
  const visits = [...unique.values()];
  const websiteIds = new Set(visits.map(({ args }) => args.websiteId));
  const schema = getSchema();
  await (prisma.client as PrismaClient).$transaction(async tx => {
    // Prisma's bound timestamps are UTC wall times. Match the ISO timestamps
    // used by the raw session upsert even on a non-UTC Postgres instance.
    await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
    if (schema) {
      await tx.$executeRaw`SELECT set_config('search_path', quote_ident(${schema}::text), true)`;
    }

    // Pairs with deleteWebsiteDependentData's FOR UPDATE. Missing, deleted and
    // pre-reset events are terminal, while query errors abort the entire batch.
    const websites = await tx.$queryRaw<{ id: string; resetAt: Date | null }[]>`
      SELECT website_id AS id, reset_at AS "resetAt" FROM website
      WHERE website_id IN (${Prisma.join(Array.from(websiteIds, id => Prisma.sql`${id}::uuid`))})
        AND deleted_at IS NULL
      ORDER BY website_id FOR SHARE
    `;
    const resets = new Map(websites.map(site => [site.id, site.resetAt]));
    const valid = visits.filter(({ args }) => {
      const reset = resets.get(args.websiteId.toLowerCase());
      return reset !== undefined && (reset === null || args.createdAt > reset);
    });
    if (!valid.length) return;

    await saveSessions(tx, valid);
    // Lock overlapping events in a consistent order. Only the transaction that
    // inserts an event may append its properties, even after a lost response.
    valid.sort((a, b) => a.id.localeCompare(b.id));
    const inserted = await tx.websiteEvent.createManyAndReturn({
      data: valid.map(({ id, args }) => getWebsiteEventRow(id, args)),
      skipDuplicates: true,
      select: { id: true },
    });
    const properties = inserted.flatMap(({ id }) => {
      const { websiteId, eventData, createdAt } = unique.get(id).args;
      return eventData ? getEventDataRows({ websiteId, eventId: id, eventData, createdAt }) : [];
    });
    if (properties.length) await tx.eventData.createMany({ data: properties });
  });
  return visits.map(item => item.id);
}
