import { parseRequest } from '@/lib/request';
import { serviceUnavailable } from '@/lib/response';
import { getUsdCnyExchangeRate } from '@/lib/revenue-exchange-rate';

export async function GET(request: Request) {
  const { error } = await parseRequest(request);
  if (error) {
    const response = error();
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }

  try {
    return Response.json(await getUsdCnyExchangeRate(), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    const response = serviceUnavailable({ code: 'exchange-rate-unavailable' });
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
}
