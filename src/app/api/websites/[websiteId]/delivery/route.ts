import { daylightId, deliveryReport, hourMs, type StoredRow } from '@/lib/daylight-delivery';
import { isFinanceAdmin } from '@/lib/finance-access';
import prisma from '@/lib/prisma';
import { parseRequest } from '@/lib/request';
import { forbidden, serviceUnavailable } from '@/lib/response';
import { getDaylightCounts } from '@/lib/visit-buffer';
import { canViewWebsiteSection } from '@/permissions';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ websiteId: string }> },
) {
  const { auth, error } = await parseRequest(request);
  if (error) return error();
  const { websiteId } = await params;
  if (
    websiteId !== daylightId ||
    !isFinanceAdmin(auth) ||
    !(await canViewWebsiteSection(auth, websiteId, 'overview'))
  )
    return forbidden();
  const now = Date.now();
  // Milliseconds stay absolute when Postgres and the app use different local time zones.
  const startAt = Math.floor(now / hourMs) * hourMs - 23 * hourMs;
  try {
    // Query committed event rows by event hour. Do not derive these numbers from
    // a collector 200, an accepted envelope, or even a batch acknowledgement.
    const [counts, stored] = await Promise.all([
      getDaylightCounts().catch(() => null),
      prisma.rawQuery(
        `select floor(extract(epoch from created_at)/3600)::float8 * 3600000 as hour,
          count(*) filter (where event_type=1)::int as pages,
          count(*) filter (where event_type=2)::int as actions
         from website_event
         where website_id={{websiteId::uuid}} and hostname='daylightverse.com'
         and created_at >= to_timestamp({{startAt::float8}} / 1000) and created_at <= to_timestamp({{endAt::float8}} / 1000)
         and (event_type=1 or (event_type=2 and url_path='/reader-action/'))
         group by 1`,
        { websiteId, startAt, endAt: now },
        'daylightDelivery',
      ) as Promise<StoredRow[]>,
    ]);
    return Response.json(deliveryReport(now, counts, stored), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return serviceUnavailable();
  }
}
