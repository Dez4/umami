import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ESC_WEBSITE_ID } from './privacy';

const state = vi.hoisted(() => ({
  emit: null as null | ((event: any) => void),
  stop: vi.fn(),
  record: vi.fn(),
}));
vi.mock('rrweb', () => ({
  addCustomEvent: vi.fn(),
  record: (options: any) => {
    state.record(options);
    state.emit = options.emit;
    return state.stop;
  },
}));

const win = window as any;
let allowed = false;
const originalPushState = window.history.pushState;
const originalReplaceState = window.history.replaceState;
let fetchMock: ReturnType<typeof vi.fn>;
const config = {
  enabled: true,
  replayEnabled: true,
  heatmapEnabled: true,
  sampleRate: 1,
  maskLevel: 'moderate',
  maxDuration: 300000,
};
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  allowed = false;
  window.sessionStorage.clear();
  state.emit = null;
  state.stop.mockClear();
  state.record.mockClear();
  const script = document.createElement('script');
  script.src = 'https://easyseatingchart.com/p/recorder.js';
  script.setAttribute('data-website-id', ESC_WEBSITE_ID);
  script.setAttribute('data-host-url', 'https://easyseatingchart.com');
  script.setAttribute('data-permission-check', 'beforeSeatingReplay');
  Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
  Object.defineProperty(document, 'readyState', { configurable: true, value: 'complete' });
  Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false });
  Object.defineProperty(navigator, 'doNotTrack', { configurable: true, value: null });
  Object.defineProperty(navigator, 'globalPrivacyControl', { configurable: true, value: false });
  win.beforeSeatingReplay = () => allowed;
  win.umami = { getSession: () => ({ cache: 'fictional-session-cache' }) };
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => config }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  win.umamiReplay?.stop({ discard: true });
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete win.umamiReplay;
  delete win.umami;
  delete win.beforeSeatingReplay;
  window.history.pushState = originalPushState;
  window.history.replaceState = originalReplaceState;
});
test.each([{ ...config, sampleRate: 0 }, { enabled: false }])(
  'does not refetch or reroll after unsampled/disabled config',
  async serverConfig => {
    allowed = true;
    fetchMock.mockResolvedValue({ ok: true, json: async () => serverConfig });
    await import('./index.js');
    await tick();
    for (let i = 0; i < 20; i++) {
      win.umamiReplay.refresh();
      await tick();
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(state.record).not.toHaveBeenCalled();
  },
);
test('SPA private navigation discards buffered capture immediately', async () => {
  allowed = true;
  await import('./index.js');
  await tick();
  state.emit!({ type: 3, timestamp: 1, data: { source: 5, id: 1, text: 'FICTIONAL_SECRET' } });
  win.beforeSeatingReplay = () => allowed && !window.location.pathname.includes('/account');
  window.history.pushState({}, '', '/en/account?token=FICTIONAL_SECRET');
  expect(state.stop).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/record'))).toHaveLength(
    0,
  );
  originalReplaceState.call(window.history, {}, '', '/');
});
test('a full reload keeps the same sample decision and remaining time budget', async () => {
  allowed = true;
  const deadline = Date.now() + 10000;
  window.sessionStorage.setItem(
    'umami:esc-replay:visit:v1',
    JSON.stringify({ sampled: true, deadline, lastSeen: Date.now() }),
  );
  await import('./index.js');
  await tick();
  expect(state.record).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10000);
  expect(state.stop).toHaveBeenCalledTimes(1);
  expect(JSON.parse(window.sessionStorage.getItem('umami:esc-replay:visit:v1')!).deadline).toBe(
    deadline,
  );
});
test('a stored unsampled visit does not get sampled again on reload', async () => {
  allowed = true;
  window.sessionStorage.setItem(
    'umami:esc-replay:visit:v1',
    JSON.stringify({ sampled: false, deadline: Date.now() + 10000, lastSeen: Date.now() }),
  );
  await import('./index.js');
  await tick();
  expect(state.record).not.toHaveBeenCalled();
});
test('storage failure fails closed instead of recording an unbounded session', async () => {
  allowed = true;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await import('./index.js');
  await tick();
  expect(state.record).not.toHaveBeenCalled();
});
const tick = async () => {
  await vi.advanceTimersByTimeAsync(1);
};
test('no request, DOM capture or buffered content before consent, including missing callback', async () => {
  delete win.beforeSeatingReplay;
  await import('./index.js');
  await tick();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(state.record).not.toHaveBeenCalled();
});
test('consent enables strict capture; withdrawal discards rather than flushes and reconsent resumes', async () => {
  await import('./index.js');
  allowed = true;
  win.umamiReplay.refresh();
  await tick();
  expect(state.record).toHaveBeenCalledTimes(1);
  expect(state.record.mock.calls[0][0]).toMatchObject({
    maskAllInputs: true,
    maskTextSelector: '*',
    recordCanvas: false,
    recordCrossOriginIframes: false,
  });
  state.emit!({
    type: 3,
    timestamp: 1,
    data: { source: 5, id: 1, text: 'fictional-secret@example.test' },
  });
  allowed = false;
  win.umamiReplay.refresh();
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/record'))).toHaveLength(
    0,
  );
  expect(state.stop).toHaveBeenCalledTimes(1);
  allowed = true;
  win.umamiReplay.refresh();
  await tick();
  expect(state.record).toHaveBeenCalledTimes(2);
  state.emit!({
    type: 3,
    timestamp: 2,
    data: { source: 5, id: 1, text: 'fictional-secret@example.test' },
  });
  await vi.advanceTimersByTimeAsync(2000);
  const posts = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/record'));
  expect(posts).toHaveLength(1);
  expect(posts[0][1].body).not.toContain('fictional-secret');
  expect(JSON.parse(posts[0][1].body).payload.privacyVersion).toBe('esc-v1');
});
test('withdrawal while the config request is pending cannot start capture', async () => {
  let resolve!: (value: any) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise(r => {
        resolve = r;
      }),
  );
  allowed = true;
  await import('./index.js');
  allowed = false;
  win.umamiReplay.refresh();
  resolve({ ok: true, json: async () => config });
  await tick();
  expect(state.record).not.toHaveBeenCalled();
});
test('a changed internal/privacy gate is rechecked at upload time even without a consent event', async () => {
  allowed = true;
  await import('./index.js');
  await tick();
  state.emit!({ type: 3, timestamp: 1, data: { source: 1, positions: [] } });
  allowed = false;
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/record'))).toHaveLength(
    0,
  );
  expect(state.stop).toHaveBeenCalled();
});
test.each(['webdriver', 'doNotTrack', 'globalPrivacyControl'])(
  'excludes %s even if host callback grants consent',
  async key => {
    allowed = true;
    Object.defineProperty(navigator, key, {
      configurable: true,
      value: key === 'doNotTrack' ? '1' : true,
    });
    await import('./index.js');
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  },
);
test('aborts outstanding uploads on withdrawal and ends an idle recording at the duration limit', async () => {
  allowed = true;
  await import('./index.js');
  await tick();
  fetchMock.mockImplementationOnce(() => new Promise(() => {}));
  state.emit!({
    type: 2,
    timestamp: 1,
    data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { top: 0, left: 0 } },
  });
  const post = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/record'));
  allowed = false;
  win.umamiReplay.refresh();
  expect(post![1].signal.aborted).toBe(true);
  allowed = true;
  win.umamiReplay.refresh();
  await tick();
  await vi.advanceTimersByTimeAsync(300000);
  const count = state.record.mock.calls.length;
  win.umamiReplay.refresh();
  await tick();
  expect(state.record).toHaveBeenCalledTimes(count);
});
test('oversized snapshots are sanitized before splitting into upload fragments', async () => {
  allowed = true;
  await import('./index.js');
  await tick();
  const childNodes = Array.from({ length: 12000 }, (_, i) => ({
    type: 2,
    id: i + 2,
    tagName: 'div',
    attributes: { class: 'flex block border', title: 'FICTIONAL_SECRET@example.test' },
    childNodes: [],
  }));
  state.emit!({
    type: 2,
    timestamp: 1,
    data: { node: { type: 0, id: 1, childNodes }, initialOffset: { top: 0, left: 0 } },
  });
  const posts = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/record'));
  expect(posts.length).toBeGreaterThan(1);
  const fragments = posts.flatMap(([, options]) => JSON.parse(options.body).payload.events);
  expect(fragments.every(event => event.type === 'umami:rrweb-event-fragment')).toBe(true);
  const combined = fragments
    .sort((a, b) => a.data.index - b.data.index)
    .map(e => e.data.value)
    .join('');
  expect(combined).not.toContain('FICTIONAL_SECRET');
  expect(JSON.parse(combined).data.node.childNodes).toHaveLength(12000);
});
