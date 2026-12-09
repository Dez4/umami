/** Run only against an isolated local database after `prisma db push`.
 * PURCHASE_RECEIPT_TEST_DATABASE_URL=postgres://...@127.0.0.1:.../... tsx tests/purchase-receipts-postgres.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const testUrl = process.env.PURCHASE_RECEIPT_TEST_DATABASE_URL;
assert(testUrl, 'An explicit isolated test database is required');
assert(['127.0.0.1', 'localhost'].includes(new URL(testUrl).hostname), 'Local database only');
assert(
  new URL(testUrl).pathname.endsWith('/umami_receipts_test'),
  'Isolated database name required',
);
process.env.DATABASE_URL = testUrl;
delete process.env.DATABASE_REPLICA_URL;
process.env.APP_SECRET = 'isolated-receipt-test';

const { default: prisma } = await import('../src/lib/prisma');
const { savePurchaseReceipt } = await import('../src/queries/sql/events/savePurchaseReceipt');
const website = randomUUID();
const id = randomUUID();
const session = {
  id: randomUUID(),
  websiteId: website,
  createdAt: new Date('2026-12-08T19:03:06Z'),
};
const visitId = randomUUID();
const payload = {
  website,
  hostname: 'example.com',
  url: '/checkout/success' as const,
  language: 'en-US' as const,
  timestamp: 1796756586,
  name: 'purchase_success' as const,
  data: { revenue: 9.9, currency: 'USD', provider: 'pancake' as const },
};

try {
  const outcomes = await Promise.all(
    Array.from({ length: 8 }, () => savePurchaseReceipt(id, payload, session, visitId)),
  );
  assert.equal(outcomes.filter(x => x === 'created').length, 1);
  assert.equal(outcomes.filter(x => x === 'duplicate').length, 7);
  assert.equal(await prisma.client.websiteEvent.count({ where: { id } }), 1);
  assert.equal(await prisma.client.eventData.count({ where: { websiteEventId: id } }), 3);
  assert.equal(await prisma.client.revenue.count({ where: { eventId: id } }), 1);
  assert.equal(
    Number((await prisma.client.revenue.findFirst({ where: { eventId: id } }))?.revenue),
    9.9,
  );
  assert.equal(
    await savePurchaseReceipt(
      id,
      { ...payload, data: { ...payload.data, revenue: 19.9 } },
      session,
      visitId,
    ),
    'conflict',
  );
  assert.equal(
    await savePurchaseReceipt(
      id,
      { ...payload, timestamp: payload.timestamp + 1 },
      session,
      visitId,
    ),
    'conflict',
  );
  assert.equal(
    await savePurchaseReceipt(id, { ...payload, website: randomUUID() }, session, visitId),
    'conflict',
  );
  assert.equal(await prisma.client.revenue.count({ where: { eventId: id } }), 1);

  const failedId = randomUUID();
  const failedSession = { ...session, id: randomUUID() };
  const failedPayload = { ...payload, data: { ...payload.data, revenue: 9.91 } };
  await prisma.client.$executeRawUnsafe(
    'alter table revenue add constraint receipt_failure_probe check (revenue <> 9.91)',
  );
  await assert.rejects(savePurchaseReceipt(failedId, failedPayload, failedSession, visitId));
  assert.equal(await prisma.client.websiteEvent.count({ where: { id: failedId } }), 0);
  assert.equal(await prisma.client.eventData.count({ where: { websiteEventId: failedId } }), 0);
  assert.equal(await prisma.client.revenue.count({ where: { eventId: failedId } }), 0);
  assert.equal(await prisma.client.session.count({ where: { id: failedSession.id } }), 0);
  await prisma.client.$executeRawUnsafe(
    'alter table revenue drop constraint receipt_failure_probe',
  );
  assert.equal(
    await savePurchaseReceipt(failedId, failedPayload, failedSession, visitId),
    'created',
  );
  assert.equal(
    await savePurchaseReceipt(failedId, failedPayload, failedSession, visitId),
    'duplicate',
  );
  assert.equal(await prisma.client.revenue.count({ where: { eventId: failedId } }), 1);
  console.log(
    'PASS: concurrent deduplication, payload conflict, atomic rollback, and safe retry after database failure',
  );
} finally {
  await prisma.client.$disconnect();
}
