import { addCustomEvent, record } from 'rrweb';
import {
  ESC_REPLAY_PRIVACY_VERSION,
  ESC_WEBSITE_ID,
  ITD_REPLAY_PRIVACY_VERSION,
  ITD_WEBSITE_ID,
  sanitizeReplayEvent,
  sanitizeReplayUrl,
} from './privacy.js';

(window => {
  const { document } = window;
  const { currentScript } = document;

  const globalConfig = window.umamiConfig || {};
  if (!currentScript && !globalConfig.websiteId) return;

  const _data = 'data-';
  const attr = currentScript ? currentScript.getAttribute.bind(currentScript) : () => null;
  const toCamelCase = str => str.replace(/-([a-z])/g, g => g[1].toUpperCase());
  const config = value => {
    const fromAttr = attr(`${_data}${value}`);
    if (fromAttr != null) return fromAttr;

    const fromGlobal = globalConfig[toCamelCase(value)];
    if (fromGlobal == null || typeof fromGlobal === 'function') return null;
    return Array.isArray(fromGlobal) ? fromGlobal.join(',') : String(fromGlobal);
  };

  const website = config('website-id');
  const hostUrl = config('host-url');

  if (!website) return;

  const drawingReplay = website === ITD_WEBSITE_ID;
  const privateReplay = drawingReplay || website === ESC_WEBSITE_ID;
  const privacyVersion = drawingReplay ? ITD_REPLAY_PRIVACY_VERSION : ESC_REPLAY_PRIVACY_VERSION;
  const permissionCheck = config('permission-check');
  const permitted = () => {
    if (!privateReplay) return true;
    try {
      return (
        !!permissionCheck &&
        typeof window[permissionCheck] === 'function' &&
        window[permissionCheck]() === true &&
        !window.navigator.webdriver &&
        window.navigator.doNotTrack !== '1' &&
        window.doNotTrack !== '1' &&
        window.navigator.globalPrivacyControl !== true
      );
    } catch {
      return false;
    }
  };

  const host =
    hostUrl ||
    '__COLLECT_API_HOST__' ||
    (currentScript ? currentScript.src.split('/').slice(0, -1).join('/') : '');

  if (!currentScript && !host) return;

  const hostBase = host.replace(/\/$/, '');
  const endpoint = `${hostBase}/api/record`;
  const configEndpoint = `${hostBase}/api/websites/${website}/recorder`;

  const REPLAY_FLUSH_EVENT_COUNT = 100;
  const REPLAY_FLUSH_INTERVAL = 2000;
  const REPLAY_MAX_PAYLOAD_SIZE = 500000;
  const REPLAY_FRAGMENT_TYPE = 'umami:rrweb-event-fragment';
  const REPLAY_FRAGMENT_TOTAL_PLACEHOLDER = 999999999;
  const RRWEB_EVENT_TYPE = {
    FullSnapshot: 2,
  };
  const HEATMAP_FLUSH_EVENT_COUNT = 20;
  const HEATMAP_FLUSH_INTERVAL = 5000;

  let replayEnabled = false;
  let heatmapEnabled = false;
  let sampleRate = 0.15;
  let heatmapSampleRate = 0.15;
  let maskLevel = 'moderate';
  let maxDuration = 300000;
  let blockSelector = '';

  let replayBuffer = [];
  let heatmapBuffer = [];
  let replayStopFn = null;
  let replayFlushTimer = null;
  let heatmapFlushTimer = null;
  let replayStartTime = null;
  let replayLastChunkIndex = 0;
  let replayStopped = false;
  let heatmapStarted = false;
  let bootstrapGeneration = 0;
  let bootstrapPending = false;
  let recorderConfigLoaded = false;
  let replaySelection;
  let privateVisit = null;
  let visitLastWritten = 0;
  let durationTimer = null;
  let replayDeadline = null;
  let listenersInstalled = false;
  const pendingRequests = new Set();

  const getSessionCache = () => window.umami?.getSession?.()?.cache;

  const getPayloadBody = (type, payload) =>
    JSON.stringify({
      type,
      payload: {
        website,
        ...(privateReplay && { privacyVersion }),
        ...payload,
      },
    });

  const getPayloadSize = body => {
    try {
      return new Blob([body]).size;
    } catch {
      return body.length;
    }
  };

  const getReplayPayloadSize = (events, timestamp) =>
    getPayloadSize(getPayloadBody('record', { events, timestamp }));

  const isReplayPayloadTooLarge = (events, timestamp) =>
    getReplayPayloadSize(events, timestamp) > REPLAY_MAX_PAYLOAD_SIZE;

  const getReplayChunkIndex = () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const chunkIndex = Math.max(timestamp, replayLastChunkIndex + 1);

    replayLastChunkIndex = chunkIndex;

    return chunkIndex;
  };

  const createReplayFragment = (id, index, total, timestamp, value) => ({
    type: REPLAY_FRAGMENT_TYPE,
    timestamp,
    data: {
      id,
      index,
      total,
      value,
    },
  });

  const getReplayEventTimestamp = event => {
    const timestamp = Number(event?.timestamp);

    return Number.isFinite(timestamp) ? timestamp : Date.now();
  };

  const getReplayFragmentId = () =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  const isReplayFullSnapshot = event => event?.type === RRWEB_EVENT_TYPE.FullSnapshot;

  const sendPayload = (type, payload, useKeepalive = false) => {
    if (!permitted()) {
      stopReplay(true);
      return;
    }
    const cache = getSessionCache();

    if (!cache) return;

    const body = getPayloadBody(type, payload);

    const keepalive = useKeepalive && getPayloadSize(body) < 60000;

    const controller = privateReplay ? new AbortController() : null;
    if (controller) pendingRequests.add(controller);
    return fetch(endpoint, {
      ...(controller && { signal: controller.signal }),
      keepalive,
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'x-umami-cache': cache,
      },
      credentials: 'omit',
      ...(drawingReplay && { referrerPolicy: 'no-referrer' }),
    })
      .catch(() => {})
      .finally(() => {
        if (controller) pendingRequests.delete(controller);
      });
  };

  const sendReplayChunk = (events, timestamp, useKeepalive = false) => {
    replayLastChunkIndex = Math.max(replayLastChunkIndex, timestamp);

    sendPayload(
      'record',
      {
        events,
        timestamp,
      },
      useKeepalive,
    );
  };

  const getReplayEventFragments = (event, chunkTimestamp) => {
    const value = JSON.stringify(event);
    const id = getReplayFragmentId();
    const eventTimestamp = getReplayEventTimestamp(event);
    const fragments = [];
    let start = 0;

    while (start < value.length) {
      let low = start + 1;
      let high = value.length;
      let end = start;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const fragmentChunkTimestamp = chunkTimestamp + fragments.length;
        const fragment = createReplayFragment(
          id,
          fragments.length,
          REPLAY_FRAGMENT_TOTAL_PLACEHOLDER,
          eventTimestamp,
          value.slice(start, mid),
        );

        if (isReplayPayloadTooLarge([fragment], fragmentChunkTimestamp)) {
          high = mid - 1;
        } else {
          end = mid;
          low = mid + 1;
        }
      }

      if (end === start) {
        end = start + 1;
      }

      fragments.push(value.slice(start, end));
      start = end;
    }

    return fragments.map((fragment, index) =>
      createReplayFragment(id, index, fragments.length, eventTimestamp, fragment),
    );
  };

  const sendReplayEventFragments = (event, timestamp, useKeepalive = false) => {
    const fragments = getReplayEventFragments(event, timestamp);

    fragments.forEach((fragment, index) => {
      sendReplayChunk([fragment], timestamp + index, useKeepalive);
    });

    return fragments.length;
  };

  const sendReplayEvents = (events, timestamp, useKeepalive = false) => {
    let chunk = [];
    let chunkOffset = 0;

    for (const event of events) {
      const chunkTimestamp = timestamp + chunkOffset;

      if (isReplayFullSnapshot(event)) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }

        const snapshotTimestamp = timestamp + chunkOffset;

        if (isReplayPayloadTooLarge([event], snapshotTimestamp)) {
          chunkOffset += sendReplayEventFragments(event, snapshotTimestamp, useKeepalive);
        } else {
          sendReplayChunk([event], snapshotTimestamp, useKeepalive);
          chunkOffset += 1;
        }

        continue;
      }

      if (isReplayPayloadTooLarge([event], chunkTimestamp)) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }

        chunkOffset += sendReplayEventFragments(event, timestamp + chunkOffset, useKeepalive);
        continue;
      }

      const candidate = [...chunk, event];

      if (isReplayPayloadTooLarge(candidate, chunkTimestamp)) {
        if (chunk.length) {
          sendReplayChunk(chunk, chunkTimestamp, useKeepalive);
          chunk = [];
          chunkOffset += 1;
        }
      }

      chunk.push(event);
    }

    if (chunk.length) {
      sendReplayChunk(chunk, timestamp + chunkOffset, useKeepalive);
    }
  };

  const flushReplay = (useKeepalive = false) => {
    if (!replayBuffer.length) return;

    const events = replayBuffer;
    replayBuffer = [];

    sendReplayEvents(events, getReplayChunkIndex(), useKeepalive);
  };

  const flushHeatmap = (useKeepalive = false) => {
    if (!heatmapBuffer.length) return;

    const events = heatmapBuffer;
    heatmapBuffer = [];

    sendPayload(
      'heatmap',
      {
        events,
        timestamp: Math.floor(Date.now() / 1000),
      },
      useKeepalive,
    );
  };

  const scheduleHeatmapFlush = () => {
    if (heatmapFlushTimer) clearTimeout(heatmapFlushTimer);
    heatmapFlushTimer = setTimeout(() => flushHeatmap(), HEATMAP_FLUSH_INTERVAL);
  };

  const queueHeatmapEvent = event => {
    heatmapBuffer.push({
      ...event,
      timestamp: Date.now(),
    });

    if (heatmapBuffer.length >= HEATMAP_FLUSH_EVENT_COUNT) {
      flushHeatmap();
      return;
    }

    scheduleHeatmapFlush();
  };

  const stopReplay = (discard = false) => {
    replayStopped = true;
    if (replayFlushTimer) clearInterval(replayFlushTimer);
    replayFlushTimer = null;
    if (durationTimer) clearTimeout(durationTimer);
    durationTimer = null;
    if (discard) {
      replayBuffer = [];
      heatmapBuffer = [];
      bootstrapGeneration += 1;
      bootstrapPending = false;
      for (const controller of pendingRequests) controller.abort();
      pendingRequests.clear();
    } else {
      flushReplay();
    }

    if (replayStopFn) {
      replayStopFn();
      replayStopFn = null;
    }
  };

  const getMaskConfig = level => {
    switch (level) {
      case 'strict':
        return {
          maskAllInputs: true,
          maskTextSelector: '*',
        };
      default:
        return {
          maskAllInputs: true,
        };
    }
  };

  const shouldSample = value => {
    if (value >= 1) return true;
    if (value <= 0) return false;

    return Math.random() <= value;
  };

  // Keep only a sampling decision and timing budget, never an analytics identifier.
  // A reload or consent toggle must not reroll the sample or restart five minutes.
  const privateVisitKey = drawingReplay ? 'umami:itd-replay:visit:v1' : 'umami:esc-replay:visit:v1';
  const preparePrivateVisit = () => {
    if (!privateReplay) return true;
    try {
      const now = Date.now();
      if (!privateVisit) {
        let stored = null;
        const serialized = window.sessionStorage.getItem(privateVisitKey);
        try {
          stored = JSON.parse(serialized);
        } catch {
          /* invalid local value */
        }
        if (
          stored &&
          typeof stored.sampled === 'boolean' &&
          Number.isFinite(stored.deadline) &&
          Number.isFinite(stored.lastSeen) &&
          stored.lastSeen <= now &&
          now - stored.lastSeen < 1800000 &&
          stored.deadline <= now + 300000
        ) {
          privateVisit = stored;
        } else {
          privateVisit = {
            sampled: shouldSample(sampleRate),
            deadline: now + maxDuration,
            lastSeen: now,
          };
        }
        replaySelection = privateVisit.sampled;
        replayDeadline = privateVisit.deadline;
      }
      if (!visitLastWritten || now - visitLastWritten >= 5000) {
        privateVisit.lastSeen = now;
        window.sessionStorage.setItem(privateVisitKey, JSON.stringify(privateVisit));
        visitLastWritten = now;
      }
      return true;
    } catch {
      stopReplay(true);
      return false;
    }
  };

  const measureElementWidth = element => {
    if (!element) return 0;

    const rect = element.getBoundingClientRect?.();

    return Math.max(
      element.scrollWidth || 0,
      element.offsetWidth || 0,
      element.clientWidth || 0,
      rect?.width || 0,
    );
  };

  const measureElementHeight = element => {
    if (!element) return 0;

    const rect = element.getBoundingClientRect?.();

    return Math.max(
      element.scrollHeight || 0,
      element.offsetHeight || 0,
      element.clientHeight || 0,
      rect?.height || 0,
    );
  };

  const measureDocumentBounds = doc => {
    const body = doc?.body;

    if (!body) {
      return { width: 0, height: 0 };
    }

    let maxRight = 0;
    let maxBottom = 0;
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;

    while (node) {
      const rect = node.getBoundingClientRect?.();

      if (rect && (rect.width > 0 || rect.height > 0)) {
        maxRight = Math.max(maxRight, rect.right);
        maxBottom = Math.max(maxBottom, rect.bottom);
      }

      node = walker.nextNode();
    }

    return {
      width: Math.max(0, Math.round(maxRight)),
      height: Math.max(0, Math.round(maxBottom)),
    };
  };

  const createPageMetrics = () => {
    const computePageMetrics = ({ includeBounds = false } = {}) => {
      const scrollingElement = document.scrollingElement || document.documentElement;
      const firstChild = document.body?.firstElementChild;
      const bounds = includeBounds ? measureDocumentBounds(document) : null;
      const pageW = Math.max(
        bounds?.width || 0,
        measureElementWidth(scrollingElement),
        measureElementWidth(document.documentElement),
        measureElementWidth(document.body),
        measureElementWidth(firstChild),
      );
      const pageH = Math.max(
        bounds?.height || 0,
        measureElementHeight(scrollingElement),
        measureElementHeight(document.documentElement),
        measureElementHeight(document.body),
        measureElementHeight(firstChild),
      );
      const scrollLeft = scrollingElement?.scrollLeft || window.scrollX || 0;
      const scrollTop = scrollingElement?.scrollTop || window.scrollY || 0;

      return {
        pageW,
        pageH,
        scrollLeft,
        scrollTop,
      };
    };

    const computeScrollPct = () => {
      const { pageH, scrollTop } = computePageMetrics();
      const visible = scrollTop + window.innerHeight;

      return {
        pct: Math.max(0, Math.min(100, Math.round((visible / Math.max(1, pageH)) * 100))),
        pageH,
      };
    };

    return {
      computePageMetrics,
      computeScrollPct,
    };
  };

  const beginReplayCapture = () => {
    if (!permitted() || replayStopFn || (replayDeadline && Date.now() >= replayDeadline)) return;
    replayStopped = false;
    replayStartTime = Date.now();
    if (!replayDeadline) replayDeadline = replayStartTime + maxDuration;
    durationTimer = setTimeout(() => stopReplay(), Math.max(0, replayDeadline - Date.now()));

    replayFlushTimer = setInterval(() => flushReplay(), REPLAY_FLUSH_INTERVAL);

    replayStopFn = record({
      emit(rawEvent) {
        if (!permitted()) {
          stopReplay(true);
          return;
        }
        if (replayStopped) return;
        if (!preparePrivateVisit()) return;
        const event = privateReplay
          ? sanitizeReplayEvent(rawEvent, window.location.href)
          : rawEvent;
        if (!event) return;

        if (Date.now() - replayStartTime > maxDuration) {
          stopReplay();
          return;
        }

        if (isReplayFullSnapshot(event)) {
          flushReplay();
          sendReplayEvents([event], getReplayChunkIndex());
          return;
        }

        const timestamp = Math.floor(Date.now() / 1000);

        if (isReplayPayloadTooLarge([event], timestamp)) {
          if (replayBuffer.length) {
            const events = replayBuffer;
            replayBuffer = [];

            sendReplayEvents(events, getReplayChunkIndex());
          }

          sendReplayEvents([event], getReplayChunkIndex());
          return;
        }

        if (replayBuffer.length && isReplayPayloadTooLarge([...replayBuffer, event], timestamp)) {
          flushReplay();
        }

        replayBuffer.push(event);

        if (
          replayBuffer.length >= REPLAY_FLUSH_EVENT_COUNT ||
          isReplayPayloadTooLarge(replayBuffer, Math.floor(Date.now() / 1000))
        ) {
          flushReplay();
        }
      },
      ...getMaskConfig(privateReplay ? 'strict' : maskLevel),
      inlineStylesheet: true,
      slimDOMOptions: {
        script: true,
        comment: true,
        headMetaDescKeywords: true,
        headMetaSocial: true,
        headMetaRobots: true,
        headMetaHttpEquiv: true,
        headMetaAuthorship: true,
        headMetaVerification: true,
      },
      recordCanvas: false,
      recordCrossOriginIframes: false,
      checkoutEveryNms: 30000,
      ...((privateReplay || blockSelector) && {
        blockSelector: privateReplay
          ? drawingReplay
            ? '.rr-block, iframe, canvas, img:not(button img), video, audio, object, embed, input, textarea, [contenteditable]'
            : '[data-esc-replay-block], iframe, canvas, img, video, audio, object, embed, input[type=hidden]'
          : blockSelector,
      }),
    });

    if (replayStopped && replayStopFn) {
      replayStopFn();
      replayStopFn = null;
    }
  };

  const beginHeatmapCapture = () => {
    if (heatmapStarted) return;

    heatmapStarted = true;

    const { computePageMetrics, computeScrollPct } = createPageMetrics();
    let scrollUrl = location.href;
    let maxScrollPct = 0;
    let lastFlushedScrollPct = 0;
    let scrollTimer = null;

    const flushScroll = () => {
      if (maxScrollPct <= 0 || maxScrollPct <= lastFlushedScrollPct) return;

      const { pageW, pageH } = computePageMetrics({ includeBounds: true });

      queueHeatmapEvent({
        type: 'scroll',
        url: scrollUrl,
        scrollPct: maxScrollPct,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        pageW,
        pageH,
      });

      lastFlushedScrollPct = maxScrollPct;
      maxScrollPct = 0;
    };

    const onClick = event => {
      if (!event.isTrusted || event.button !== 0) return;

      const {
        pageW: rawPageW,
        pageH: rawPageH,
        scrollLeft,
        scrollTop,
      } = computePageMetrics({
        includeBounds: true,
      });
      const pageX = Number.isFinite(event.pageX) ? event.pageX : event.clientX + scrollLeft;
      const pageY = Number.isFinite(event.pageY) ? event.pageY : event.clientY + scrollTop;
      const target = event.target;
      const targetRect =
        target && typeof target.getBoundingClientRect === 'function'
          ? target.getBoundingClientRect()
          : null;
      const targetRight = targetRect ? targetRect.right + scrollLeft : 0;
      const targetBottom = targetRect ? targetRect.bottom + scrollTop : 0;
      const pageW = Math.max(rawPageW, Math.ceil(pageX), Math.ceil(targetRight));
      const pageH = Math.max(rawPageH, Math.ceil(pageY), Math.ceil(targetBottom));

      queueHeatmapEvent({
        type: 'click',
        url: location.href,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        pageX: Math.round(pageX),
        pageY: Math.round(pageY),
        pageW,
        pageH,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
      });
    };

    const onScroll = () => {
      if (scrollTimer) return;

      scrollTimer = setTimeout(() => {
        const { pct } = computeScrollPct();

        if (pct > maxScrollPct) {
          maxScrollPct = pct;
        }

        flushScroll();
        scrollTimer = null;
      }, 400);
    };

    const onUrlChange = () => {
      if (location.href === scrollUrl) return;

      flushScroll();
      scrollUrl = location.href;
      lastFlushedScrollPct = 0;

      if (replayStopFn && !replayStopped) {
        addCustomEvent('url-change', { url: scrollUrl });
      }
    };

    const hookHistory = method => {
      const original = history[method];

      history[method] = function (...args) {
        const result = original.apply(this, args);
        onUrlChange();
        return result;
      };
    };

    hookHistory('pushState');
    hookHistory('replaceState');
    window.addEventListener('popstate', onUrlChange);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('click', onClick, { capture: true, passive: true });

    {
      const { pct } = computeScrollPct();

      if (pct > maxScrollPct) {
        maxScrollPct = pct;
      }

      flushScroll();
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushScroll();
        flushHeatmap(true);
      }
    });

    window.addEventListener('beforeunload', () => {
      flushScroll();
      flushHeatmap(true);
    });
  };

  const waitForSession = (callback, attempts = 0) => {
    if (attempts > 50 || !permitted()) return;

    if (getSessionCache()) {
      callback();
      return;
    }

    setTimeout(() => waitForSession(callback, attempts + 1), 100);
  };

  const startCaptures = () => {
    if (!permitted()) return;
    if (!preparePrivateVisit()) return;
    const shouldRecordReplay =
      replayEnabled && (privateReplay ? replaySelection : shouldSample(sampleRate));
    const shouldRecordHeatmap = !privateReplay && heatmapEnabled && shouldSample(heatmapSampleRate);

    if (shouldRecordHeatmap) {
      beginHeatmapCapture();
    }

    if (shouldRecordReplay) {
      beginReplayCapture();
    }

    if (!shouldRecordHeatmap && !shouldRecordReplay) {
      return;
    }

    if (listenersInstalled) return;
    listenersInstalled = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushReplay(true);
      }
    });

    window.addEventListener('pagehide', () => {
      flushReplay(true);
    });

    window.addEventListener('beforeunload', () => {
      flushReplay(true);
    });
  };

  const bootstrap = async () => {
    if (
      !permitted() ||
      bootstrapPending ||
      replayStopFn ||
      (replayDeadline && Date.now() >= replayDeadline)
    )
      return;
    const generation = bootstrapGeneration;
    const ready = () => {
      if (generation !== bootstrapGeneration || !permitted()) return;
      waitForSession(() => {
        if (generation === bootstrapGeneration && permitted()) startCaptures();
      });
    };
    const whenReady = () => {
      if (!replayEnabled && !heatmapEnabled) return;
      if (document.readyState === 'complete') ready();
      else
        document.addEventListener('readystatechange', () => {
          if (document.readyState === 'complete') ready();
        });
    };
    if (privateReplay && recorderConfigLoaded) {
      whenReady();
      return;
    }
    bootstrapPending = true;
    const controller = privateReplay ? new AbortController() : null;
    if (controller) pendingRequests.add(controller);
    try {
      const response = await fetch(configEndpoint, {
        credentials: 'omit',
        ...(drawingReplay && { referrerPolicy: 'no-referrer' }),
        ...(controller && { signal: controller.signal }),
      });
      if (!response.ok || generation !== bootstrapGeneration || !permitted()) return;
      const data = await response.json();
      if (generation !== bootstrapGeneration || !permitted()) return;
      recorderConfigLoaded = true;
      if (!data?.enabled) return;
      replayEnabled = data.replayEnabled === true;
      heatmapEnabled = !privateReplay && data.heatmapEnabled === true;
      if (typeof data.sampleRate === 'number') sampleRate = data.sampleRate;
      if (typeof data.heatmapSampleRate === 'number') heatmapSampleRate = data.heatmapSampleRate;
      if (typeof data.maskLevel === 'string') maskLevel = data.maskLevel;
      if (typeof data.maxDuration === 'number') maxDuration = data.maxDuration;
      if (typeof data.blockSelector === 'string') blockSelector = data.blockSelector;
      if (drawingReplay) sampleRate = Math.min(0.2, sampleRate);
      if (privateReplay) maxDuration = Math.min(300000, Math.max(1000, maxDuration));
      whenReady();
    } catch {
      // Fail closed on config/network errors.
    } finally {
      if (controller) pendingRequests.delete(controller);
      if (generation === bootstrapGeneration) bootstrapPending = false;
    }
  };

  if (privateReplay) {
    const refresh = () => {
      if (!permitted()) stopReplay(true);
      else void bootstrap();
    };
    window.umamiReplay = {
      refresh,
      stop: ({ discard = true } = {}) => stopReplay(discard),
    };
    window.addEventListener(
      drawingReplay ? 'itd:replay-permission' : 'easyseatingchart:replay-permission',
      refresh,
    );
    if (drawingReplay) window.addEventListener('hashchange', refresh);
    window.addEventListener('storage', refresh);
    document.addEventListener('visibilitychange', refresh);
    // Heatmaps are disabled for private sites, so their navigation hook is intentionally unused.
    // Observe SPA transitions separately and stop before capturing a private destination.
    let previousUrl = sanitizeReplayUrl(window.location.href, window.location.href);
    const onNavigation = () => {
      refresh();
      if (!permitted() || replayStopped || !replayStopFn) return;
      const url = sanitizeReplayUrl(window.location.href, window.location.href);
      if (url !== previousUrl) {
        previousUrl = url;
        addCustomEvent('url-change', { url });
      }
    };
    for (const method of ['pushState', 'replaceState']) {
      const original = window.history[method];
      window.history[method] = function (...args) {
        const result = original.apply(this, args);
        onNavigation();
        return result;
      };
    }
    window.addEventListener('popstate', onNavigation);
  }
  bootstrap();
})(window);
