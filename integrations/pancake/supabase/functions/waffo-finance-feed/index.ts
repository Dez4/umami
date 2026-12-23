import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';
import { WaffoPancake } from 'npm:@waffo/pancake-ts@0.28.0';
import { collect } from './report.mjs';

function isReader(request) {
  const expected = Deno.env.get('UMAMI_FEED_READER_SHA256');
  const actual = request.headers.get('x-finance-reader') ?? '';
  if (!/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(expected ?? '')) return false;
  return timingSafeEqual(
    createHash('sha256').update(actual).digest(),
    Buffer.from(expected, 'hex'),
  );
}

Deno.serve(async request => {
  const respond = (body, status) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (request.method !== 'POST' || !isReader(request))
    return respond({ error: 'unauthorized' }, 401);
  if (Deno.env.get('WAFFO_ENVIRONMENT') !== 'prod') return respond({ error: 'configuration' }, 503);
  try {
    const client = new WaffoPancake({
      merchantId: Deno.env.get('WAFFO_MERCHANT_ID'),
      privateKey: Deno.env.get('WAFFO_PRIVATE_KEY'),
      environment: 'prod',
      fetch: (input, init) =>
        fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(12500) }),
    });
    const read = async (query, variables = {}) => {
      const { data, errors } = await client.graphql.query({ query, variables });
      if (!data || errors?.length) throw new Error('query');
      return data;
    };
    return respond(await collect(read), 200);
  } catch {
    return respond({ error: 'incomplete_statement' }, 502);
  }
});
