import { hasReplayCronAuthorization, isReplayRetentionConfigured } from '@/lib/esc-replay-policy';
import { purgeExpiredEscReplays } from '@/queries/prisma/escReplayRetention';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!hasReplayCronAuthorization(request)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers });
  }
  if (!isReplayRetentionConfigured()) {
    return Response.json({ error: 'Cleanup unavailable' }, { status: 503, headers });
  }
  try {
    const result = await purgeExpiredEscReplays();
    // Counts only: never log replay contents, identifiers, credentials or SQL.
    return Response.json({ ok: true, ...result }, { headers });
  } catch {
    return Response.json({ error: 'Cleanup failed' }, { status: 500, headers });
  }
}
