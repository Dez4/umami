import { isFinanceAdmin } from '@/lib/finance-access';
import { parseRequest } from '@/lib/request';
import { forbidden, notFound, serviceUnavailable } from '@/lib/response';
import { getVisitStatus } from '@/lib/visit-buffer';
import { isBufferEnabled } from '@/lib/visit-policy';

export async function GET(request: Request) {
  if (!isBufferEnabled()) return notFound();
  const { auth, error } = await parseRequest(request);
  if (error) return error();
  if (!isFinanceAdmin(auth)) return forbidden();
  try {
    return Response.json(await getVisitStatus(), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return serviceUnavailable();
  }
}
