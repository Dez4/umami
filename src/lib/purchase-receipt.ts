import { z } from 'zod';

export const SERVER_CHECKOUT_UA = 'Mozilla/5.0 (compatible; ServerCheckout/1.0)';
export const PURCHASE_RECEIPT_HEADER = 'x-umami-event-id';

// Supabase appends this comment even when fetch sets an explicit User-Agent.
// Keep the exception limited to our production project and the complete UA;
// this is bot-filter compatibility, not authentication of the caller.
// https://github.com/supabase/edge-runtime/pull/732
const SUPABASE_CHECKOUT_SUFFIX =
  /^ \(variant; SupabaseEdgeRuntime\/\d+\.\d+\.\d+; ref=dodwqfzdvpbftzqsycft\)$(?![\s\S])/;

export function isServerCheckoutUserAgent(userAgent: string | null | undefined): boolean {
  if (userAgent === SERVER_CHECKOUT_UA) return true;
  if (!userAgent?.startsWith(SERVER_CHECKOUT_UA)) return false;
  return SUPABASE_CHECKOUT_SUFFIX.test(userAgent.slice(SERVER_CHECKOUT_UA.length));
}

// The receipt is a random outbox UUID, never a gateway order ID or customer ID.
export const purchaseReceiptIdSchema = z.uuid().transform(value => value.toLowerCase());
export const purchaseReceiptSchema = z.strictObject({
  type: z.literal('event'),
  payload: z.strictObject({
    website: z.uuid(),
    hostname: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9.-]+$/),
    url: z.literal('/checkout/success'),
    language: z.literal('en-US').optional(),
    timestamp: z.number().int().min(0).max(2147483647),
    name: z.literal('purchase_success'),
    data: z.strictObject({
      revenue: z.number().positive().max(1e10).multipleOf(0.0001),
      currency: z.string().regex(/^[A-Z]{3}$/),
      provider: z.enum(['waffo', 'pancake', 'paypal']),
    }),
  }),
});

export type PurchaseReceiptPayload = z.infer<typeof purchaseReceiptSchema>['payload'];
