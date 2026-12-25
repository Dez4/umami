import { isbot } from 'isbot';
import clickhouse from '@/lib/clickhouse';
import { type CollectionCache, resolveIdentifiedSession } from '@/lib/collection-session';
import { CACHE_TOKEN_TYPE, COLLECTION_TYPE, EVENT_TYPE, FIELD_LENGTH } from '@/lib/constants';
import { hash, secret } from '@/lib/crypto';
import { getClientInfo, hasBlockedIp } from '@/lib/detect';
import { truncateString } from '@/lib/format';
import { createToken, parseToken } from '@/lib/jwt';
import { fetchWebsite } from '@/lib/load';
import {
  isServerCheckoutUserAgent,
  PURCHASE_RECEIPT_HEADER,
  purchaseReceiptIdSchema,
  purchaseReceiptSchema,
} from '@/lib/purchase-receipt';
import { parseRequest } from '@/lib/request';
import { badRequest, forbidden, json, serverError } from '@/lib/response';
import { safeDecodeURI, safeDecodeURIComponent } from '@/lib/url';
import { storeVisit } from '@/lib/visit-buffer';
import { isAutomatedFetch, shouldBufferVisit } from '@/lib/visit-policy';
import {
  createSession,
  saveEvent,
  saveSessionData,
  saveSessionLink,
  tryClaimAnonymousSession,
  updateSession,
} from '@/queries/sql';
import { savePurchaseReceipt } from '@/queries/sql/events/savePurchaseReceipt';
import { collectionSchema } from './request-schema';

export async function POST(request: Request) {
  try {
    const { body, error } = await parseRequest(request, collectionSchema, { skipAuth: true });

    if (error) {
      return error();
    }

    const { type, payload } = body;

    const receiptHeader = request.headers.get(PURCHASE_RECEIPT_HEADER);
    let receiptId: string | undefined;
    if (receiptHeader !== null) {
      const receipt = purchaseReceiptIdSchema.safeParse(receiptHeader);
      const purchase = purchaseReceiptSchema.safeParse(body);
      if (
        !receipt.success ||
        !purchase.success ||
        !isServerCheckoutUserAgent(request.headers.get('user-agent'))
      ) {
        return badRequest({
          code: 'invalid-purchase-receipt',
          reason: !receipt.success ? 'receipt-id' : !purchase.success ? 'payload' : 'user-agent',
        });
      }
      if (clickhouse.enabled) {
        return Response.json({ error: { code: 'purchase-receipts-unsupported' } }, { status: 501 });
      }
      receiptId = receipt.data;
    }

    if (type === 'error') {
      const { collectError } = await import('@/lib/errors/collect');
      return collectError(request, payload);
    }

    const {
      website: websiteId,
      pixel: pixelId,
      link: linkId,
      hostname,
      screen,
      language,
      url,
      referrer,
      name,
      data,
      title,
      tag,
      timestamp,
      id,
      salt,
      lcp,
      inp,
      cls,
      fcp,
      ttfb,
    } = payload;

    const sourceId = websiteId || pixelId || linkId;

    // Discard known automated fetches before any website lookup can wake Postgres.
    const { ip, userAgent, device, browser, os, country, region, city } = await getClientInfo(
      request,
      payload,
    );
    if (
      !process.env.DISABLE_BOT_CHECK &&
      !isServerCheckoutUserAgent(userAgent) &&
      (isbot(userAgent) || isAutomatedFetch(userAgent))
    ) {
      return json({ beep: 'boop' });
    }
    if (hasBlockedIp(ip)) return forbidden();

    const buffered = !clickhouse.enabled && shouldBufferVisit(request, type, payload);

    // Cache check
    let cache: CollectionCache | null = null;

    if (websiteId) {
      const cacheHeader = request.headers.get('x-umami-cache');

      if (cacheHeader) {
        const result = await parseToken(cacheHeader, secret());

        if (result?.type === CACHE_TOKEN_TYPE && result.websiteId === websiteId) {
          cache = result;
        }
      }

      // Buffered visits are allowlisted here and rechecked inside the write transaction.
      if (!buffered && (!cache?.websiteId || cache.buffered)) {
        const website = await fetchWebsite(websiteId);

        if (!website) {
          return badRequest({ message: 'Website not found.' });
        }
      }
    }

    // Carried forward in the cache token so repeat identify calls skip identity writes
    let sessionLinkId = cache?.sessionLinkId;

    const createdAt = timestamp !== undefined ? new Date(timestamp * 1000) : new Date();
    const distinctId = truncateString(id, FIELD_LENGTH.distinctId);

    const { sessionId, visitId, iat, sessionDrift } = await resolveIdentifiedSession({
      websiteId,
      sourceId,
      ip,
      userAgent,
      distinctId,
      salt,
      createdAt,
      cache,
      historical: timestamp !== undefined,
      claimSession: tryClaimAnonymousSession,
    });

    const shouldEnsureSession = !clickhouse.enabled && (sessionDrift || cache?.buffered);

    if (receiptId) {
      const status = await savePurchaseReceipt(
        receiptId,
        payload,
        {
          id: sessionId,
          websiteId: sourceId,
          browser: truncateString(browser, FIELD_LENGTH.browser),
          os: truncateString(os, FIELD_LENGTH.os),
          device: truncateString(device, FIELD_LENGTH.device),
          language: truncateString(language, FIELD_LENGTH.language),
          country,
          region: truncateString(region, FIELD_LENGTH.region),
          city: truncateString(city, FIELD_LENGTH.city),
          createdAt,
        },
        visitId,
      );
      if (status === 'conflict') {
        return Response.json({ error: { code: 'purchase-receipt-conflict' } }, { status: 409 });
      }
      return json({ receipt: { id: receiptId, status } });
    }

    // Create a session if not found
    if (!buffered && ((!clickhouse.enabled && !cache?.sessionId) || shouldEnsureSession)) {
      await createSession({
        id: sessionId,
        websiteId: sourceId,
        browser,
        os,
        device,
        screen,
        language,
        country,
        region,
        city,
        distinctId,
        createdAt,
      });
    }

    const persistEvent = buffered ? storeVisit : saveEvent;
    if (type === COLLECTION_TYPE.event) {
      const base = hostname ? `https://${hostname}` : 'https://localhost';
      const currentUrl = new URL(url, base);

      let urlPath =
        currentUrl.pathname === '/undefined' ? '' : currentUrl.pathname + currentUrl.hash;
      const urlQuery = currentUrl.search.substring(1);
      const urlDomain = currentUrl.hostname.replace(/^www\./, '');

      let referrerPath: string;
      let referrerQuery: string;
      let referrerDomain: string;

      // UTM Params
      const utmSource = currentUrl.searchParams.get('utm_source');
      const utmMedium = currentUrl.searchParams.get('utm_medium');
      const utmCampaign = currentUrl.searchParams.get('utm_campaign');
      const utmContent = currentUrl.searchParams.get('utm_content');
      const utmTerm = currentUrl.searchParams.get('utm_term');

      // Click IDs
      const gclid = currentUrl.searchParams.get('gclid');
      const fbclid = currentUrl.searchParams.get('fbclid');
      const msclkid = currentUrl.searchParams.get('msclkid');
      const ttclid = currentUrl.searchParams.get('ttclid');
      const lifatid = currentUrl.searchParams.get('li_fat_id');
      const twclid = currentUrl.searchParams.get('twclid');

      if (process.env.REMOVE_TRAILING_SLASH) {
        // Never strip the root slash, otherwise the home page is saved with an empty path
        urlPath = urlPath.replace(/(?!^)\/(?=(#.*)?$)/, '');
      }

      if (referrer) {
        // Canonicalize the event domain (lowercase, punycode, no port) so it
        // compares correctly against the parsed referrer hostname
        let eventDomain = urlDomain;
        if (hostname) {
          try {
            eventDomain = new URL(`https://${hostname}`).hostname.replace(/^www\./, '');
          } catch {
            eventDomain = hostname.replace(/^www\./, '');
          }
        }
        // Resolve path-only referrers against the event's domain, not the localhost fallback
        const referrerUrl = new URL(referrer, eventDomain ? `https://${eventDomain}` : base);

        referrerPath = referrerUrl.pathname;
        referrerQuery = referrerUrl.search.substring(1);
        referrerDomain = referrerUrl.hostname.replace(/^www\./, '');

        // Never save the referrer domain for self-referrals
        if (referrerDomain === eventDomain) {
          referrerDomain = undefined;
        }
      }

      const eventType = linkId
        ? EVENT_TYPE.linkEvent
        : pixelId
          ? EVENT_TYPE.pixelEvent
          : name
            ? EVENT_TYPE.customEvent
            : EVENT_TYPE.pageView;

      await persistEvent({
        websiteId: sourceId,
        sessionId,
        visitId,
        eventType,
        createdAt,

        // Page
        pageTitle: safeDecodeURIComponent(title),
        hostname: hostname || urlDomain,
        urlPath: safeDecodeURI(urlPath),
        urlQuery,
        referrerPath: safeDecodeURI(referrerPath),
        referrerQuery,
        referrerDomain,

        // Session
        distinctId,
        browser,
        os,
        device,
        screen,
        language,
        country,
        region,
        city,

        // Events
        eventName: name,
        eventData: data,
        tag,

        // UTM
        utmSource,
        utmMedium,
        utmCampaign,
        utmContent,
        utmTerm,

        // Click IDs
        gclid,
        fbclid,
        msclkid,
        ttclid,
        lifatid,
        twclid,
      });
    } else if (type === COLLECTION_TYPE.identify) {
      if (websiteId && distinctId) {
        const newLinkId = hash(sessionId, distinctId);

        if (sessionLinkId !== newLinkId) {
          // Best-effort: identity link failures must not block the session data write below.
          try {
            await Promise.all([
              saveSessionLink({
                websiteId,
                sessionId,
                distinctId,
                createdAt,
              }),
              updateSession({
                websiteId,
                sessionId,
                distinctId,
              }),
            ]);
            sessionLinkId = newLinkId;
          } catch (e) {
            // eslint-disable-next-line no-console
            console.error('Failed to save session link:', e);
          }
        }
      }

      if (data) {
        await saveSessionData({
          websiteId,
          sessionId,
          sessionData: data,
          distinctId,
          createdAt,
        });
      }
    } else if (type === COLLECTION_TYPE.performance) {
      const base = hostname ? `https://${hostname}` : 'https://localhost';
      const currentUrl = new URL(url, base);
      const urlPath = currentUrl.pathname === '/undefined' ? '' : currentUrl.pathname;

      await persistEvent({
        websiteId: sourceId,
        sessionId,
        visitId,
        urlPath,
        pageTitle: safeDecodeURIComponent(title),
        eventType: EVENT_TYPE.performance,
        browser,
        os,
        device,
        screen,
        language,
        country,
        region,
        city,
        lcp,
        inp,
        cls,
        fcp,
        ttfb,
        createdAt,
      });
    }

    const token = createToken(
      {
        websiteId,
        sessionId,
        visitId,
        iat,
        sessionLinkId,
        buffered: buffered || undefined,
        type: CACHE_TOKEN_TYPE,
      },
      secret(),
    );

    return json({ cache: token, sessionId, visitId });
  } catch (e) {
    return serverError(e);
  }
}
