import { isFinanceAdmin, ownsMerchant } from '@/lib/finance-access';
import { parseRequest } from '@/lib/request';
import { forbidden, notFound, serviceUnavailable } from '@/lib/response';
import { syncWaffo } from '@/lib/waffo-sync';

export const maxDuration = 45;
async function run(request: Request) {
  if (process.env.CLOUD_MODE) return notFound();
  const { auth, error } = await parseRequest(request);
  if (error) return error();
  if (!isFinanceAdmin(auth) || !(await ownsMerchant(auth.user.id))) return forbidden();
  if (!(await syncWaffo())) return serviceUnavailable();
  return Response.json({ ok: true });
}
export async function POST(request: Request) {
  const response = await run(request).catch(() => serviceUnavailable());
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
