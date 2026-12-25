import { receiveVisits, visitBatch, writerFingerprint } from '@/lib/visit-buffer';
import { canDrainVisits, isBufferEnabled } from '@/lib/visit-policy';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const headers = { 'Cache-Control': 'no-store' };

// Public enrollment fingerprint, never the credential used to send visits.
export function GET() {
  if (!isBufferEnabled()) return new Response(null, { status: 404 });
  return Response.json({ writerSha256: writerFingerprint() }, { headers });
}

export async function POST(request: Request) {
  if (!canDrainVisits()) return new Response(null, { status: 404 });
  if (Number(request.headers.get('content-length')) > 600_000)
    return new Response(null, { status: 413 });
  const result = visitBatch.safeParse(await request.json().catch(() => null));
  if (!result.success) return new Response(null, { status: 400 });
  const acked = await receiveVisits(result.data.items);
  if (acked === null) return new Response(null, { status: 401 });
  return Response.json({ acked }, { status: acked.length ? 200 : 503, headers });
}
