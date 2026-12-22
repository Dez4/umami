// The private recorder deliberately keeps geometry and interactions, not user content.
// Run this before buffering/fragmentation: masking only the rendered text is insufficient.
export const ESC_WEBSITE_ID = '6e28a7a1-7e48-47b7-975e-71cbfa884afb';
export const ESC_REPLAY_PRIVACY_VERSION = 'esc-v1';
export const ITD_WEBSITE_ID = '61483c25-a1d6-49c9-93a3-c183d26a48e3';
export const ITD_REPLAY_PRIVACY_VERSION = 'itd-v1';
const drawingPaths = new Set([
  '/',
  '/pricing',
  '/checkout',
  '/showcase',
  '/blog/best-ai-photo-to-sketch-tools-2026',
  '/h3-image',
  '/pet-photo-to-sketch',
  '/house-photo-to-watercolor',
  '/photo-to-watercolor',
  '/photo-to-line-art',
  '/photo-to-coloring-page',
  '/photo-to-pencil-sketch',
  '/photo-to-cartoon',
  '/photo-to-charcoal-drawing',
  '/photo-to-coloring-book',
  '/photo-to-tattoo-stencil',
  '/christmas-coloring-pages',
  '/christmas-coloring-pages/santa',
  '/christmas-coloring-pages/tree',
  '/christmas-coloring-pages/for-adults',
]);
const MASK = '•••';
const SAFE_NUMERIC_ATTRIBUTE =
  /^(?:width|height|rows|cols|rowspan|colspan|tabindex|rr_width|rr_height|rr_scrollLeft|rr_scrollTop)$/;
const SAFE_ENUM_ATTRIBUTE =
  /^(?:type|role|dir|lang|rel|disabled|checked|selected|multiple|hidden|readonly|aria-hidden|aria-pressed|aria-expanded|aria-selected|aria-disabled)$/;

export function sanitizeReplayUrl(value, baseUrl) {
  try {
    const url = new URL(value, baseUrl);
    const base = new URL(baseUrl);
    // Only the locale and public page name are retained. Unknown/private paths are omitted.
    if (url.origin !== base.origin) return '';
    if (/^https:\/\/(?:www\.)?imagetodrawing\.com$/.test(base.origin)) {
      return drawingPaths.has(url.pathname) ? base.origin + url.pathname : '';
    }
    const match = url.pathname.match(
      /^\/(en|es|fr|de|ja|ko|zh|zh-tw)(?:\/(pricing|checkout|wedding-seating-chart-maker|classroom-seating-chart-maker|random-seating-chart-generator|seating-arrangement-guide|seating-chart-template|wedding-seating-chart-template|classroom-seating-chart-template|free-printable-seating-chart|wedding-seating-chart-ideas|classroom-seating-arrangement-ideas|what-is-a-seating-chart|how-to-use|blog))?\/?$/,
    );
    if (match) return `${base.origin}/${match[1]}${match[2] ? `/${match[2]}` : ''}`;
    if (/^\/(?:(?:en|es|fr|de|ja|ko|zh|zh-tw)\/)?blog(?:\/[a-z0-9-]+)?\/?$/.test(url.pathname)) {
      return `${base.origin}${url.pathname}`;
    }
    return base.origin;
  } catch {
    return '';
  }
}

// No network-loaded images, QR codes, embedded documents, URLs or CSS-generated text.
export function sanitizeReplayCss(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/@import\s+[^;]+;?/gi, '')
    .replace(/(["'])(?:\\.|(?!\1)[^\\])*?\1/g, '""')
    .replace(
      /(?:content|--[\w-]*(?:name|email|token|note|guest)[\w-]*)\s*:[^;}]+/gi,
      'content:none',
    );
}

function sanitizeAttributes(attributes) {
  const next = {};
  for (const [key, value] of Object.entries(attributes || {})) {
    if (value === null) {
      next[key] = null;
    } else if (key === 'style' || key === '_cssText') {
      // rrweb sends inline styles as a string initially and a property diff on drag.
      next[key] =
        key === 'style' && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([property]) => /^[a-z-]+$/i.test(property) && !property.startsWith('--'))
                .map(([property, change]) => [
                  property,
                  change === false
                    ? false
                    : Array.isArray(change)
                      ? [sanitizeReplayCss(change[0]), change[1] === 'important' ? 'important' : '']
                      : sanitizeReplayCss(change),
                ]),
            )
          : sanitizeReplayCss(value);
    } else if (key === 'class') {
      // App CSS classes carry layout; omit arbitrary attribute-based content entirely.
      next[key] =
        typeof value === 'string' && !/[@"'\r\n]|content-|url\(/i.test(value) ? value : '';
    } else if (
      SAFE_NUMERIC_ATTRIBUTE.test(key) &&
      /^-?\d+(?:\.\d+)?(?:px|%)?$/.test(String(value))
    ) {
      next[key] = value;
    } else if (SAFE_ENUM_ATTRIBUTE.test(key) && /^[a-zA-Z0-9 -]{0,40}$/.test(String(value))) {
      next[key] = value;
    }
  }
  return next;
}

function sanitizeNode(node) {
  if (!node || typeof node !== 'object') return node;
  const { type, id } = node;
  const next = { type, id };
  if (node.tagName) next.tagName = node.tagName;
  if (node.isSVG) next.isSVG = true;
  if (node.isShadowHost) next.isShadowHost = true;
  if (node.isShadow) next.isShadow = true;
  if (node.rootId != null) next.rootId = node.rootId;
  if (node.compatMode) next.compatMode = node.compatMode;
  if (type === 1) Object.assign(next, { name: 'html', publicId: '', systemId: '' });
  if (node.attributes) next.attributes = sanitizeAttributes(node.attributes);
  if (node.childNodes) next.childNodes = node.childNodes.map(sanitizeNode);
  if ('textContent' in node) {
    next.textContent = node.isStyle ? sanitizeReplayCss(node.textContent) : MASK;
    if (node.isStyle) next.isStyle = true;
  }
  return next;
}

// Numeric/boolean rrweb geometry only; unknown text-bearing plugin/font/log events are dropped.
function geometry(value) {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map(geometry).filter(v => v !== undefined);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, val]) => [key, geometry(val)])
        .filter(([, val]) => val !== undefined),
    );
  }
}

export function sanitizeReplayEvent(event, baseUrl) {
  if (!event || typeof event !== 'object') return null;
  const next = { type: event.type, timestamp: event.timestamp };
  const data = event.data || {};
  if (event.type === 0 || event.type === 1) return { ...next, data: {} };
  if (event.type === 4)
    return {
      ...next,
      data: { href: sanitizeReplayUrl(data.href, baseUrl), width: data.width, height: data.height },
    };
  if (event.type === 2)
    return {
      ...next,
      data: { node: sanitizeNode(data.node), initialOffset: geometry(data.initialOffset) },
    };
  if (event.type === 5 && data.tag === 'url-change')
    return {
      ...next,
      data: { tag: 'url-change', payload: { url: sanitizeReplayUrl(data.payload?.url, baseUrl) } },
    };
  if (event.type !== 3) return null;
  if (data.source === 0) {
    return {
      ...next,
      data: {
        source: 0,
        texts: (data.texts || []).map(item => ({ id: item.id, value: MASK })),
        attributes: (data.attributes || []).map(item => ({
          id: item.id,
          attributes: sanitizeAttributes(item.attributes),
        })),
        removes: geometry(data.removes || []),
        adds: (data.adds || []).map(item => ({
          parentId: item.parentId,
          nextId: item.nextId,
          node: sanitizeNode(item.node),
        })),
      },
    };
  }
  if (data.source === 5)
    return {
      ...next,
      data: { source: 5, id: data.id, text: MASK, isChecked: Boolean(data.isChecked) },
    };
  if ([1, 2, 3, 4, 6, 7, 12, 14].includes(data.source)) return { ...next, data: geometry(data) };
  if (data.source === 8)
    return {
      ...next,
      data: {
        ...geometry(data),
        adds: (data.adds || []).map(item => ({
          index: item.index,
          rule: sanitizeReplayCss(item.rule),
        })),
      },
    };
  if (data.source === 13)
    return {
      ...next,
      data: {
        ...geometry(data),
        ...(data.set && {
          set: {
            property: /^[a-z-]+$/i.test(data.set.property) ? data.set.property : '',
            value: sanitizeReplayCss(data.set.value),
            priority: data.set.priority === 'important' ? 'important' : '',
          },
        }),
        ...(data.remove && {
          remove: { property: /^[a-z-]+$/i.test(data.remove.property) ? data.remove.property : '' },
        }),
      },
    };
  // No canvas/font/console/plugin/custom payloads or adopted stylesheet contents.
  return null;
}
