import { expect, test } from 'vitest';
import { sanitizeEscReplayUpload } from './esc-replay-ingestion';

const baseUrl = 'https://easyseatingchart.com';
const fragment = (data = {}) => ({
  type: 'umami:rrweb-event-fragment',
  timestamp: 1700000000000,
  data: { id: 'm123abc-123abc', index: 0, total: 2, value: '{"type":2,', ...data },
});

test('preserves bounded fragments of already masked events without accepting arbitrary envelope fields', () => {
  const input = { ...fragment(), secret: 'FICTITIOUS_SECRET' };
  expect(sanitizeEscReplayUpload([input], baseUrl)).toEqual([fragment()]);
});
test('drops malformed or unbounded fragments', () => {
  const input = [
    fragment({ id: 'fake@example.test' }),
    fragment({ total: 100000 }),
    fragment({ index: -1 }),
    fragment({ value: 'x'.repeat(500001) }),
    { ...fragment(), timestamp: 'SECRET' },
  ];
  expect(sanitizeEscReplayUpload(input, baseUrl)).toEqual([]);
});
test('whole rrweb events are scrubbed again, while custom text events are dropped', () => {
  const events = [
    {
      type: 3,
      timestamp: 1700000000000,
      data: { source: 5, id: 5, text: 'Fake Alice <alice@example.test>', isChecked: false },
    },
    {
      type: 5,
      timestamp: 1700000000000,
      data: { tag: 'unknown', payload: { token: 'FAKE_TOKEN' } },
    },
  ];
  const result = sanitizeEscReplayUpload(events, baseUrl);
  expect(result).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/Alice|example.test|FAKE_TOKEN/);
});
