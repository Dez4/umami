import { hasReplayCronAuthorization as authorized } from '@/lib/esc-replay-policy';
import { syncWaffo } from '@/lib/waffo-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 45;

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!authorized(request)) return Response.json({ ok: false }, { status: 401, headers });
  const ok = await syncWaffo().catch(() => false);
  return Response.json({ ok }, { status: ok ? 200 : 503, headers });
}
