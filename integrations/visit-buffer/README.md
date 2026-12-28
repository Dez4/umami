# Umami visit delivery

Only the production deployment and the anonymous website IDs and domains in
`src/lib/visit-policy.ts` participate. A new site uses direct ingestion until
its public pair is added. Keep the dedicated checkout UA, purchase receipts,
revenue, explicit timestamps, identify, error and recording traffic direct.
Filtering explicit automated fetches happens before the website lookup.

The collector computes the original event time, visit and session on receipt.
It sends a sealed event with a random event ID to a single SQLite Durable
Object. No raw IP, request UA, cookies, bearer token or cache JWT is included in
the stored envelope. The queue is opaque to Cloudflare's storage layer.
Worker request logging is off. The database rechecks reset and deletion times.

## Deployment

1. From this folder run `wrangler deploy --keep-vars` on the existing account.
   Keep the namespace, class and object name stable. Verify the deployed
   endpoint matches the server-side URL in `src/lib/visit-buffer.ts`.
   No D1, separate Cron schedule or paid queue is needed.
2. Deploy Umami with its existing application and cron secrets. Until pairing,
   queue writes fail closed and the collector falls back to direct commits.
3. Supply the public writer verifier to the Worker, from the production origin only.
   The verifier cannot authorize a request. The writer credential stays server-side.

   ```sh
   set -euo pipefail
   digest=$(curl -fsS https://umami-psi-sepia.vercel.app/api/ingest/batch |
     node -pe "const v=JSON.parse(require('node:fs').readFileSync(0,'utf8')).writerSha256; if(!/^[a-f0-9]{64}$/.test(v))process.exit(1); v")
   printf '%s' "$digest" | wrangler secret put WRITER_SHA256
   ```

4. Check the admin Dashboard snapshot and authorized `GET /api/ingest/status`.
   An accepted visit increments `accepted` before `acked`. Confirm `pending`
   falls and `lastAckAt` advances after a scheduled batch. Check that only one
   event with original properties appears in the database after replay.
   Avoid synthetic production visits or payments. Local tests use
   `node --test worker.test.mjs` on Node 22.13+ and the Umami Vitest suites.

## Recovery

The next normal delivery is at minute 00, 20 or 40. Only a matching committed
ID removes pending ciphertext. The 24-hour cleanup applies only to duplicate
receipts. Missing acknowledgments, transient failures and timeouts keep rows
scheduled. Failed rows retry individually with backoff. No empty batch wakes
Postgres. `failures` counts unconfirmed deliveries, including recovered ones.
If the oldest pending item exceeds 25 minutes, check Vercel and Neon availability
and verify the Worker binding, production callback and pairing.

Set `VISIT_BUFFER_DISABLED=1` on the production deployment and redeploy to
resume direct inserts while accepting the backlog. Keep the Worker and batch
endpoint online until pending reaches zero. Drain **before** rotating
`APP_SECRET`, replacing the deployment with one without the receiver, or
deleting a namespace. Re-pair after rotating `CRON_SECRET`. The two secrets
serve separate roles. Never log their values, queue ciphertext or credentials.
If both stores fail before durable acknowledgment the collector returns an
error. Client delivery and simultaneous outages cannot be guaranteed.

## DaylightVerse delivery counters

The v2 migration adds a separate SQLite class. The existing VisitBuffer class,
global queue, writer and callback are unchanged. Keep both migrations on future
deployments. Bind only the DaylightCounts namespace as DAYLIGHT_COUNTS to the
production environment of the Git-connected daylightverse-git Pages project.
Never bind BUFFER to a website. Deploy the Worker before publishing the Pages
revision. The namespace contains hourly counts for seven days with alarm cleanup.
The direct binding accepts only a fixed category per call. No public write route,
event IDs, visit details or client request headers are needed.

The collector's existing authenticated server connection can read
`GET /v1/daylight`. The private DaylightVerse overview queries
`GET /api/websites/{websiteId}/delivery` with a signed-in administrator session.
It reads 24 hour buckets including the current hour independently of website filters.
The browser never receives the Worker credential. PostgreSQL is queried for the
site, hostname and event types 1 and 2, with actions on /reader-action/ only.
Counts reflect the event hour. The first observed hour can be partial. Recently
ended hours have a 25 minute grace period. A timeout or hour boundary can yield
a mismatch even if nothing was lost. The monitor is best effort. It cannot see
requests blocked before the edge, requests to Google, or determine a visitor's identity.

For discrepancies check for timeouts, refusals and unknown replies first. Check
the dashboard queue status before investigating failed database writes.
If proxy totals are unavailable, verify the binding, Worker pairing and reader
access. Do not treat missing counts as zero. The public overview and other sites
have no access. To disable proxy monitoring, unbind DAYLIGHT_COUNTS from Pages
and redeploy through Git. Keep the queue and old migration in place.
