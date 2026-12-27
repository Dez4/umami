import { z } from 'zod';
import prisma from '@/lib/prisma';
import { parseRequest } from '@/lib/request';
import { json, unauthorized } from '@/lib/response';
import { type TrafficRow, trafficQuality, trendclipId } from '@/lib/trendclip-traffic';
import { canViewWebsiteSection } from '@/permissions';

const timestamp = z.coerce.number().int().pipe(z.coerce.date());
const range = z.object({ startAt: timestamp, endAt: timestamp }).refine(q => q.startAt <= q.endAt);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ websiteId: string }> },
) {
  const { auth, query, error } = await parseRequest(request, range);
  if (error) return error();
  const { websiteId } = await params;
  if (
    websiteId !== trendclipId ||
    auth.shareToken ||
    !auth.user ||
    !(await canViewWebsiteSection(auth, websiteId, 'overview'))
  )
    return unauthorized();

  // Include neighbouring visits across midnight. Compute eligibility before
  // trimming to the report dates, so a late interaction also protects the visit.
  const rows: TrafficRow[] = await prisma.rawQuery(
    `with activity as (
       select e.session_id, e.created_at, e.url_path, e.event_type,
              count(*) over (partition by e.session_id) as actions,
              e.referrer_domain is null and nullif(e.referrer_path,'') is null
              and e.utm_source is null and e.utm_medium is null
              and e.utm_content is null and e.utm_term is null and e.li_fat_id is null
              and e.utm_campaign is null and e.gclid is null and e.fbclid is null
              and e.msclkid is null and e.ttclid is null and e.twclid is null
              and e.tag is null as direct
       from website_event e
       where e.website_id = {{websiteId::uuid}} and e.event_type <> 5
         and e.created_at between {{startAt::timestamptz}} - interval '40 minutes'
                              and {{endAt::timestamptz}} + interval '40 minutes'
     )
     select a.session_id as "session", a.created_at as "at", a.url_path as path,
            nullif(s.browser,'') || '|' || nullif(s.os,'') || '|' ||
            nullif(s.device,'') || '|' || nullif(s.language,'') as signature,
            (a.actions = 1 and a.direct and s.distinct_id is null and a.event_type = 1
             and not exists (select 1 from revenue r where r.website_id = s.website_id
                              and r.session_id = s.session_id)) as eligible
     from activity a join session s on s.session_id = a.session_id and s.website_id = {{websiteId::uuid}}
     where a.event_type not in (2,5)
       and a.created_at between {{startAt::timestamptz}} - interval '10 minutes'
                            and {{endAt::timestamptz}} + interval '10 minutes'`,
    { websiteId, startAt: query.startAt, endAt: query.endAt },
    'trendclipTrafficQuality',
  );
  const response = json(trafficQuality(rows, query.startAt, query.endAt));
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
