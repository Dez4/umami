# EasySeatingChart and ImageToDrawing private replay operations

The private replay policy and daily cleanup cover exactly two websites.
Existing PostgreSQL replay tables and indexes need no migration.

| Production domain | Website ID | Upload version | Blocked regions |
| --- | --- | --- | --- |
| easyseatingchart.com | `6e28a7a1-7e48-47b7-975e-71cbfa884afb` | `esc-v1` | `[data-esc-replay-block]` |
| imagetodrawing.com | `61483c25-a1d6-49c9-93a3-c183d26a48e3` | `itd-v1` | `.rr-block` |

## Deployment prerequisites

1. Configure a randomly generated `CRON_SECRET` of at least 32 characters in the
   production Vercel environment. Keep it in the secret manager, never in Git,
   browser URLs, logs, screenshots or a report.
2. Deploy Umami with the private recorder and cron route, keeping the website's
   recorder disabled until its frontend consent integration is deployed.
3. Verify Vercel registered `/api/cron/esc-replay-retention` for `17 4 * * *`
   (04:17 UTC daily). This daily schedule fits Vercel Hobby's cron frequency.
4. Trigger an authenticated cleanup and check only the returned counts and
   cutoff. An unauthenticated request must return 401 without deleting anything.
5. Enable the target site with an authenticated `POST /api/websites/<websiteId>`
   using the ID and selector above. The following example enables ImageToDrawing.
   The settings API derives `recorderEnabled` from the supplied settings.

   ```json
   {"replayConfig":{"replayEnabled":true,"heatmapEnabled":false,"maskLevel":"strict","sampleRate":0.2,"maxDuration":300000,"blockSelector":".rr-block"}}
   ```

   To stop collection, send `{"replayConfig":{"replayEnabled":false,"heatmapEnabled":false}}`
   to the same site. Keep the daily cleanup active for existing replays.

The server enforces strict masking, a 20% sampling setting, a five-minute maximum
recording setting, blocked private regions and no heatmaps even if dashboard
settings are weakened. The recorder applies the sampling decision and five-minute
budget to a **browser-tab visit**.
It keeps only the decision, deadline and last-seen time in `sessionStorage`.
Reloading or withdrawing and granting consent again does not reroll the decision
or restart that visit's budget. On a later page load, 30 minutes without recorded
visit activity permits a new browser-tab visit. Unavailable storage disables
recording. Separate tabs and devices have independent visits.
Collection fails closed if the cleanup secret is missing/short, PostgreSQL is
not the configured recording store, or the website recorder is disabled.

## Collection and privacy boundaries

The existing signed cache token must be bound to the target website. The
`payload.privacyVersion` and HTTPS Origin must match the same row above.
Both the bare domain and its `www` host are accepted. Proxies must preserve
the browser Origin, DNT and Sec-GPC headers. The config endpoint disables the
recorder and ingestion rejects uploads when DNT or Sec-GPC is set to 1.
Legacy clients, preview origins, cross-site combinations and heatmap uploads
are rejected. The version marker is public and checks client compatibility.

ImageToDrawing records only allowlisted public pages, including the plain
checkout selection page. The recorder strips query strings and fragments from
replay URLs. Keep private upload, result and account areas blocked and exclude
payment return and authentication flows.

The private recorder sanitizes all events before buffering and upload. Complete
events are sanitized again on the server. Large snapshots are sanitized before
being split. Their partial JSON fragments cannot be independently re-sanitized
server-side, so only a bounded, validated fragment envelope is accepted. Keep
the oversized-snapshot privacy regression test when updating rrweb.

Private replay storage failures return a generic error without logging replay content,
SQL or credentials. Do not enable request-body logging in the hosting platform.

## Retention

The daily cleanup deletes chunks on both sites whose **server-assigned creation time** is
at least seven days old, including chunks associated with saved replays. Null
creation timestamps are also removed. Old/orphaned saved-replay bookmarks are
deleted in the same transaction. Bookmarking never bypasses retention. Other
websites and all aggregate analytics are untouched.

Physical deletion occurs on the daily job after the seven-day threshold. Normal
retention can therefore approach eight days. A missed or failed cron run can
extend that interval, so review Vercel cron failures and rerun after recovery.
Never describe this as a guaranteed exact seven-day deletion deadline.

The cleanup is idempotent. A failed bookmark delete rolls back chunk deletion.
The response contains only combined counts and a UTC cutoff. It must not be cached.

## Isolated verification

Unit tests cover authorization, missing-secret failure, production-origin and
private-recorder gates, strict configuration and sensitive-error suppression.
`scripts/verify-esc-replay-retention.mjs` executes the actual tagged deletion SQL
against an in-memory PGlite PostgreSQL database with fictitious rows. It does
not read `.env` or connect to production. Set `PGLITE_MODULE_URL` to an existing
PGlite installation if necessary. Set `RETENTION_REPORT_PATH` to save its result.

The fixture checks both sites, the UTC boundary, null timestamps, old/recent bookmarks,
orphan deletion across matching visit IDs, a visit with fresh and expired chunks, preservation of other
sites/aggregate rows, idempotency, and transaction rollback.
