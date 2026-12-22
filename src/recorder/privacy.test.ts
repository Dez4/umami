import { describe, expect, test } from 'vitest';
import { sanitizeReplayCss, sanitizeReplayEvent, sanitizeReplayUrl } from './privacy';

const origin = 'https://easyseatingchart.com/en?token=secret#access_token=secret';
const secret = 'FICTIONAL_Ana_QA_91@example.test';
describe('ESC replay content minimization', () => {
  test('removes queries, fragments, credentials, private paths and off-site URLs', () => {
    expect(sanitizeReplayUrl(origin, origin)).toBe('https://easyseatingchart.com/en');
    expect(
      sanitizeReplayUrl(
        'https://name:password@easyseatingchart.com/en/checkout?order=secret',
        origin,
      ),
    ).toBe('https://easyseatingchart.com/en/checkout');
    expect(sanitizeReplayUrl('/en/account/secret', origin)).toBe('https://easyseatingchart.com');
    expect(sanitizeReplayUrl('mailto:test@example.test', origin)).toBe('');
    expect(sanitizeReplayUrl('https://other.example/path#secret', origin)).toBe('');
  });
  test('scrubs full snapshot text and attribute values, including hidden input and link credentials', () => {
    const event = {
      type: 2,
      timestamp: 42,
      data: {
        initialOffset: { top: 0, left: 0 },
        node: {
          type: 0,
          id: 1,
          childNodes: [
            {
              type: 2,
              id: 2,
              tagName: 'input',
              attributes: {
                type: 'hidden',
                value: secret,
                'data-token': secret,
                name: secret,
                autocomplete: secret,
              },
            },
            {
              type: 2,
              id: 3,
              tagName: 'button',
              attributes: {
                title: secret,
                'aria-label': secret,
                id: secret,
                class: 'flex rounded-lg',
                style: 'width:20px;transform:translate(1px,2px)',
              },
              childNodes: [{ type: 3, id: 4, textContent: secret }],
            },
            {
              type: 2,
              id: 5,
              tagName: 'a',
              attributes: { href: `/en?token=${secret}`, ping: secret },
            },
            {
              type: 2,
              id: 6,
              tagName: 'img',
              attributes: { src: `data:image/svg+xml,${secret}`, srcset: secret, alt: secret },
            },
          ],
        },
      },
    };
    const result = sanitizeReplayEvent(event, origin);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.data.node.childNodes[1].attributes.class).toBe('flex rounded-lg');
    expect(result.data.node.childNodes[1].attributes.style).toContain('width:20px');
    expect(sanitizeReplayEvent(result, origin)).toEqual(result);
  });
  test('scrubs dynamically inserted text, attributes and input events', () => {
    const events = [
      {
        type: 3,
        data: {
          source: 0,
          texts: [{ id: 2, value: secret }],
          attributes: [
            {
              id: 2,
              attributes: {
                value: secret,
                title: secret,
                'aria-label': secret,
                'data-secret': secret,
              },
            },
          ],
          adds: [{ parentId: 2, nextId: null, node: { type: 3, id: 4, textContent: secret } }],
        },
      },
      { type: 3, data: { source: 5, id: 3, text: secret, isChecked: true } },
      { type: 5, data: { tag: 'custom-user', payload: { email: secret } } },
      { type: 6, data: { plugin: 'console', payload: { value: secret } } },
      { type: 3, data: { source: 9, commands: [secret] } },
    ];
    expect(JSON.stringify(events.map(e => sanitizeReplayEvent(e, origin)))).not.toContain(secret);
    expect(sanitizeReplayEvent(events[2], origin)).toBeNull();
  });
  test('keeps mouse and seat geometry while excluding unknown strings', () => {
    const result = sanitizeReplayEvent(
      {
        type: 3,
        timestamp: 44,
        data: { source: 1, positions: [{ id: 12, x: 50, y: 90, timeOffset: -20, debug: secret }] },
      },
      origin,
    );
    expect(result.data.positions).toEqual([{ id: 12, x: 50, y: 90, timeOffset: -20 }]);
  });
  test('keeps rrweb inline-style drag diffs, including removed properties', () => {
    const result = sanitizeReplayEvent(
      {
        type: 3,
        timestamp: 44,
        data: {
          source: 0,
          attributes: [
            {
              id: 1,
              attributes: {
                style: {
                  transform: 'translate(20px,30px)',
                  width: ['100px', 'important'],
                  left: false,
                  '--guest-name': secret,
                },
              },
            },
          ],
        },
      },
      origin,
    );
    expect(result.data.attributes[0].attributes.style).toEqual({
      transform: 'translate(20px,30px)',
      width: ['100px', 'important'],
      left: false,
    });
  });
  test('removes CSS generated content, comments, URLs, imported remote sheets and QR images', () => {
    const css = `/* ${secret} */ .x { content:"${secret}"; background:url('https://x.test/${secret}'); width:10px; } @import "https://x.test/${secret}";`;
    expect(sanitizeReplayCss(css)).not.toContain(secret);
    expect(sanitizeReplayCss(css)).toContain('width:10px');
  });
});
