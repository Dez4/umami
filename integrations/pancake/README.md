# Waffo Pancake financial reconciliation

The merchant's Supabase project runs the read-only Edge Function. Only that
project holds the Waffo signing key. The function queries payments, executed
refunds, stores, and payout requests through the merchant SDK. Do not add buyer,
invoice, payout account or order identifiers to its output.

## Operation

1. Deploy `waffo-finance-feed` from this directory in the existing merchant
   project. It requires production Waffo bindings. The function checks its own
   service credential before making requests. A Supabase user JWT is insufficient.
2. For another deployment, set the server-side feed URL and owner website ID
   to that deployment's resources. Use a strong Vercel `CRON_SECRET`. In the
   owner's finance screen, copy the pairing fingerprint to the Supabase secret
   `UMAMI_FEED_READER_SHA256`. Never paste either service credential into a
   browser or the source tree. Rotate the fingerprint if the cron secret changes.
3. Use **立即同步** once and verify the match count and timestamp. Vercel also
   runs the same service daily at 23:15 UTC. A stale or rejected statement keeps
   the last successful data. Check credentials, API availability, paging and
   count changes before retrying. Leave the manual ledger intact.

## Accounting

Automatic coverage begins with the December 2026 fiscal period, starting on
December 11 in Shanghai. Earlier closed periods use the original book. Gross
sales remain Umami USD purchase events. Site, local day, payment channel,
amount and multiplicity must agree. An ambiguous group gets a warning.
The manual ledger wins where populated. A prior confirmation of no payouts
does not suppress subsequent successful requests.

Payments use actual USD settlement fees, including any distinct extra fees,
and the matching tax snapshot. Refunds use the refund date and deduct the
refunded principal and processing cost once. A reconciled tax credit reduces
the debit. Original payment fees remain in the sale month. Payout requests
use their application date once successful. The API does not expose a separate
bank debit fee. The report labels the published tariff calculation accordingly.
Foreign currencies, disputes and unresolved discrepancies require review.

See [merchant GraphQL](https://docs.waffo.ai/api-reference/endpoints/graphql/overview),
[refunds](https://docs.waffo.ai/api-reference/endpoints/graphql/orders-and-payments)
and [fees](https://docs.waffo.ai/mor/fees).
