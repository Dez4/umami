import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { DATA_TYPE, EVENT_TYPE } from '@/lib/constants';
import { uuid } from '@/lib/crypto';
import prisma from '@/lib/prisma';
import type { PurchaseReceiptPayload } from '@/lib/purchase-receipt';

type ReceiptResult = 'created' | 'duplicate' | 'conflict';

/** PostgreSQL receipt, event, properties and revenue share one commit. */
export async function savePurchaseReceipt(
  receiptId: string,
  payload: PurchaseReceiptPayload,
  session: Prisma.SessionCreateInput,
  visitId: string,
): Promise<ReceiptResult> {
  const { website: websiteId, hostname, url, timestamp, name, data } = payload;
  const createdAt = new Date(timestamp * 1000);

  // The optional read-replica extension narrows the exported client's overloads;
  // interactive transactions always execute on its primary Prisma client.
  return (prisma.client as PrismaClient).$transaction<ReceiptResult>(
    async (tx: Prisma.TransactionClient): Promise<ReceiptResult> => {
      // Transaction-scoped locking also covers concurrent requests before a row exists.
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${`umami:purchase:${receiptId}`}, 0))`;
      const existing = await tx.websiteEvent.findUnique({
        where: { id: receiptId },
        select: {
          websiteId: true,
          hostname: true,
          urlPath: true,
          eventType: true,
          eventName: true,
          createdAt: true,
          eventData: {
            select: { dataKey: true, numberValue: true, stringValue: true, dataType: true },
          },
        },
      });

      if (existing) {
        const revenues = await tx.revenue.findMany({
          where: { eventId: receiptId },
          select: {
            websiteId: true,
            eventName: true,
            currency: true,
            revenue: true,
            createdAt: true,
          },
        });
        const properties = existing.eventData;
        const revenue = revenues[0];
        const matches =
          existing.websiteId === websiteId &&
          existing.hostname === hostname &&
          existing.urlPath === url &&
          existing.eventName === name &&
          existing.eventType === EVENT_TYPE.customEvent &&
          existing.createdAt?.getTime() === createdAt.getTime() &&
          revenues.length === 1 &&
          revenue.websiteId === websiteId &&
          revenue.eventName === name &&
          revenue.currency === data.currency &&
          Number(revenue.revenue) === data.revenue &&
          revenue.createdAt?.getTime() === createdAt.getTime() &&
          properties.length === 3 &&
          properties.some(
            p =>
              p.dataKey === 'revenue' &&
              p.dataType === DATA_TYPE.number &&
              Number(p.numberValue) === data.revenue,
          ) &&
          properties.some(
            p =>
              p.dataKey === 'currency' &&
              p.dataType === DATA_TYPE.string &&
              p.stringValue === data.currency,
          ) &&
          properties.some(
            p =>
              p.dataKey === 'provider' &&
              p.dataType === DATA_TYPE.string &&
              p.stringValue === data.provider,
          );
        return matches ? 'duplicate' : 'conflict';
      }

      // No customer identifier is introduced by receipt delivery. Preserve the
      // collector's ordinary anonymous session identity and original payment time.
      await tx.session.upsert({ where: { id: session.id }, create: session, update: {} });
      await tx.websiteEvent.create({
        data: {
          id: receiptId,
          websiteId,
          sessionId: session.id,
          visitId,
          hostname,
          urlPath: url,
          eventType: EVENT_TYPE.customEvent,
          eventName: name,
          createdAt,
        },
      });
      await tx.eventData.createMany({
        data: [
          {
            dataKey: 'revenue',
            dataType: DATA_TYPE.number,
            numberValue: data.revenue,
            stringValue: null,
          },
          {
            dataKey: 'currency',
            dataType: DATA_TYPE.string,
            stringValue: data.currency,
            numberValue: null,
          },
          {
            dataKey: 'provider',
            dataType: DATA_TYPE.string,
            stringValue: data.provider,
            numberValue: null,
          },
        ].map(property => ({
          ...property,
          id: uuid(),
          websiteId,
          websiteEventId: receiptId,
          createdAt,
        })),
      });
      await tx.revenue.create({
        data: {
          id: uuid(),
          websiteId,
          sessionId: session.id,
          eventId: receiptId,
          eventName: name,
          currency: data.currency,
          revenue: data.revenue,
          createdAt,
        },
      });
      return 'created';
    },
    { maxWait: 2000, timeout: 5000 },
  );
}
