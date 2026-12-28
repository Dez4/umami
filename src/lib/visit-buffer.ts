import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { z } from 'zod';
import type { SaveEventArgs } from '@/queries/sql/events/saveEvent';
import { saveVisitBatch, type VisitItem } from '@/queries/sql/events/saveVisitBatch';
import { secret } from './crypto';
import { hourMs, outcomes } from './daylight-delivery';
import { canDrainVisits } from './visit-policy';

const endpoint = 'https://umami-visit-buffer.psychonnj.workers.dev/v1';
const envelope = z.strictObject({
  id: z.uuid(),
  box: z
    .string()
    .min(40)
    .max(60000)
    .regex(/^[\w-]+$/),
});
export const visitBatch = z.strictObject({ items: z.array(envelope).min(1).max(40) });
type Envelope = z.infer<typeof envelope>;

// Pair the Worker by its verifier only. It never receives either application secret.
function writer() {
  return createHmac('sha256', process.env.CRON_SECRET)
    .update('umami:visit-buffer:writer:v1')
    .digest('hex');
}

export function writerFingerprint() {
  return createHash('sha256').update(writer()).digest('hex');
}

export async function getVisitStatus() {
  const response = await fetch(`${endpoint}/status`, {
    headers: { Authorization: `Bearer ${writer()}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Queue unavailable');
  const { pending, oldest, lastAckAt, accepted, acked, failures } = z
    .object({
      pending: z.int().nonnegative(),
      oldest: z.int().nullable(),
      lastAckAt: z.int().nullable(),
      accepted: z.int().nonnegative(),
      acked: z.int().nonnegative(),
      failures: z.int().nonnegative(),
    })
    .parse(await response.json());
  return {
    pending,
    lastAckAt,
    accepted,
    acked,
    failures,
    late: oldest !== null && Date.now() - oldest > 25 * 60_000,
  };
}

// Encrypt on the collector. The Worker is a blind relay and cannot manufacture
// a valid row or change its ID. Keep this key independent of writer rotation.
function storageKey() {
  return createHmac('sha256', secret()).update('umami:visit-buffer:storage:v1').digest();
}

function seal({ id, args }: VisitItem): Envelope {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', storageKey(), nonce);
  cipher.setAAD(Buffer.from(id));
  const bytes = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(args), 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { id, box: bytes.toString('base64url') };
}

function open({ id, box }: Envelope): VisitItem {
  const bytes = Buffer.from(box, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', storageKey(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(-16));
  const args = JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8'),
  );
  return { id, args: { ...args, createdAt: new Date(args.createdAt) } };
}

async function push(item: Envelope, timeout: number) {
  try {
    const response = await fetch(`${endpoint}/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${writer()}` },
      body: JSON.stringify(item),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    return response.status === 200 && (await response.json())?.accepted === item.id;
  } catch {
    return false;
  }
}

export async function storeVisit(args: SaveEventArgs) {
  const item = { id: randomUUID(), args };
  let message: Envelope | undefined;
  try {
    const value = seal(item);
    if (value.box.length <= 60000) message = value;
  } catch {
    // An unavailable queue must not disable direct ingestion.
  }
  if (message && (await push(message, 1800))) return;

  // A timeout can happen *after* the durable commit. Reuse the same event
  // primary key and atomic property insert on both paths.
  console.warn('visit-buffer: using direct write');
  try {
    const ids = await saveVisitBatch([item]);
    if (ids.includes(item.id)) return;
  } catch {
    // Retry the original ciphertext once if the primary is also unavailable.
  }
  if (message && (await push(message, 3000))) return;
  throw new Error('Visit was not acknowledged by either store');
}

export async function receiveVisits(items: Envelope[]) {
  const valid: VisitItem[] = [];
  for (const item of items) {
    try {
      valid.push(open(item));
    } catch {
      // No storage calls for untrusted envelopes. Unacknowledged rows stay queued.
    }
  }
  if (!valid.length) return null;
  try {
    return await saveVisitBatch(valid);
  } catch {
    // The Worker reschedules unacknowledged rows. Isolate a bad row without
    // amplifying a database outage into one connection attempt per event.
    if (valid.length === 1) return [];
    const middle = Math.ceil(valid.length / 2);
    const groups = [valid.slice(0, middle), valid.slice(middle)];
    return (await Promise.all(groups.map(group => saveVisitBatch(group).catch(() => [])))).flat();
  }
}

// Fetch only fixed hourly counters. The Pages binding has no access to the delivery queue.
export async function getDaylightCounts() {
  if (!canDrainVisits() || (process.env.CRON_SECRET?.length ?? 0) < 32) {
    throw new Error('Counter reader not configured');
  }
  const response = await fetch(`${endpoint}/daylight`, {
    headers: { Authorization: `Bearer ${writer()}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Counters unavailable');
  const data = z
    .strictObject({
      rows: z
        .array(
          z.strictObject({
            hour: z.int().nonnegative().multipleOf(hourMs),
            kind: z.enum(outcomes),
            n: z.int().positive(),
          }),
        )
        .max(168 * outcomes.length),
    })
    .parse(await response.json());
  return data.rows;
}
