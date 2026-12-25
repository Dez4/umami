import { isRelationalOnly } from './db';
import { isServerCheckoutUserAgent, PURCHASE_RECEIPT_HEADER } from './purchase-receipt';

// Only this deployment's anonymous website traffic may leave the direct path.
// Other forks, preview deployments and newly added sites keep the stock collector.
const sites = new Map([
  ['3a8f7498-1558-4763-a993-085c03de01f2', 'daylightverse.com'],
  ['6e28a7a1-7e48-47b7-975e-71cbfa884afb', 'easyseatingchart.com'],
  ['26ca6ab1-e09a-4cd2-809c-9000b88555c8', 'foldphoto3d.com'],
  ['61483c25-a1d6-49c9-93a3-c183d26a48e3', 'imagetodrawing.com'],
  ['67991914-fd34-461a-a950-48979bd3a633', 'iqtestbase.com'],
  ['42e9bffc-1be4-450b-a96a-8931acda080d', 'lexihint.com'],
  ['820a232e-5ab3-45cd-92d0-c9fd5d3c0f8e', 'lyricstotune.com'],
  ['5b14054d-39f5-49fd-9114-48cdbf93d39f', 'nflplayoffchances.com'],
  ['c4d6b26f-7596-4508-beef-03878ca213cc', 'stateentityguide.com'],
  ['8bcc071a-3f79-49bf-b137-bd3762296886', 'trendclipai.com'],
  ['5175c6f8-f09a-4a9c-b4c5-3f11b9c2a149', 'ygobuilder.com'],
]);

export function canDrainVisits() {
  return (
    process.env.NODE_ENV === 'production' &&
    process.env.VERCEL_ENV === 'production' &&
    (process.env.VERCEL_PROJECT_PRODUCTION_URL === 'umami-psi-sepia.vercel.app' ||
      (process.env.VERCEL_GIT_REPO_OWNER?.toLowerCase() === 'dez4' &&
        process.env.VERCEL_GIT_REPO_SLUG === 'umami')) &&
    !process.env.CLOUD_MODE &&
    !!process.env.APP_SECRET &&
    isRelationalOnly()
  );
}

export function isBufferEnabled() {
  return (
    canDrainVisits() &&
    process.env.VISIT_BUFFER_DISABLED !== '1' &&
    (process.env.CRON_SECRET?.length ?? 0) >= 32
  );
}

// Recognize explicit automated fetchers missed by isbot inside Chrome-compatible UAs.
// Geography, browser, OS and request frequency alone never justify dropping a visit.
export function isAutomatedFetch(ua: string) {
  return /(?:^|[\s(;])(?:facebookexternalhit|meta-externalfetcher|ChatGPT-User|Claude-User|Perplexity-User)\/\d/i.test(
    ua,
  );
}

export function shouldBufferVisit(request: Request, type: string, payload: Record<string, any>) {
  if (!isBufferEnabled() || (type !== 'event' && type !== 'performance')) return false;
  const { website, hostname, name, data, id, timestamp, userAgent } = payload;
  const domain = sites.get(website);
  return (
    !!domain &&
    (hostname === domain || hostname === `www.${domain}`) &&
    !id &&
    timestamp === undefined &&
    name !== 'purchase_success' &&
    data?.revenue === undefined &&
    !request.headers.has(PURCHASE_RECEIPT_HEADER) &&
    !isServerCheckoutUserAgent(request.headers.get('user-agent')) &&
    !isServerCheckoutUserAgent(userAgent)
  );
}
