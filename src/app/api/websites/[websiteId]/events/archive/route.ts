import { z } from 'zod';
import { lexihintId } from '@/lib/lexihint';
import prisma from '@/lib/prisma';
import { parseRequest } from '@/lib/request';
import { json, unauthorized } from '@/lib/response';
import { timezoneParam } from '@/lib/schema';
import { canViewWebsiteSection } from '@/permissions';

const timestamp = z.coerce.number().int().pipe(z.coerce.date());
const range = z.object({ startAt: timestamp, endAt: timestamp, timezone: timezoneParam });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ websiteId: string }> },
) {
  const { auth, query, error } = await parseRequest(request, range);
  if (error) return error();
  const { websiteId } = await params;
  if (
    websiteId !== lexihintId ||
    auth.shareToken ||
    !auth.user ||
    !(await canViewWebsiteSection(auth, websiteId, 'events'))
  )
    return unauthorized();

  // Historical clicks have no view denominator. Include only the new tagged events.
  // Each ordered conversion must refer to the same visitor, board and calendar day.
  const rows = await prisma.rawQuery(
    `with bounds as (
       select greatest({{startAt::timestamptz}}, timestamptz '2026-12-21 00:00:00+00') as lo,
              least({{endAt::timestamptz}}, now()) as hi, {{timezone::text}} as tz
     ), boards as (
       select (created_at at time zone tz)::date as day, session_id, url_path,
              min(created_at) filter (where event_name = 'archive_answer_expand') as opened,
              max(created_at) filter (where event_name = 'archive_to_solver') as entered
       from website_event cross join bounds
       where website_id = {{websiteId::uuid}} and created_at between lo and hi
         and tag = 'bee_archive' and url_path ~ '^/spelling-bee-answers/[0-9]{4}-[0-9]{2}-[0-9]{2}/?$'
       group by 1, 2, 3 having bool_or(event_type = 1)
     ), days as (
       select generate_series((lo at time zone tz)::date::timestamp,
                              (hi at time zone tz)::date::timestamp, interval '1 day')::date as day
       from bounds where lo <= hi
     )
     select to_char(days.day, 'YYYY-MM-DD') as day,
            count(distinct session_id)::int as readers,
            (count(distinct session_id) filter (where opened is not null))::int as expanded,
            (count(distinct session_id) filter (where entered is not null))::int as arrived,
            (count(distinct session_id) filter (where entered >= opened))::int as "afterExpand"
     from days left join boards using (day) group by days.day order by days.day desc`,
    { websiteId, ...query },
    'lexihintArchive',
  );
  const response = json(rows);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
