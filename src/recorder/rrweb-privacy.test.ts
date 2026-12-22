import { afterEach, expect, test, vi } from 'vitest';
import { ESC_WEBSITE_ID } from './privacy';

// Exercise the actual rrweb serializer/MutationObserver, with a stubbed transport.
// All identifiers below are fictional and no requests leave this test process.
test('real rrweb snapshots and DOM mutations never transmit fixture names, emails, notes or credentials', async () => {
  vi.resetModules();
  window.sessionStorage.clear();
  const secret = 'FICTITIOUS_Ana_Li_849';
  const email = 'fictitious-849@example.test';
  const credential = 'FICTITIOUS_ACCESS_TOKEN_849';
  document.body.innerHTML = `<main><section data-esc-replay-block>${secret} private relationship notes</section><button title="${secret}" aria-label="${email}" data-guest-id="${credential}">${secret}</button><input type="email" value="${email}"><input type="hidden" value="${credential}"><a href="/en/checkout?token=${credential}#${credential}">Checkout</a><img src="data:image/svg+xml,${credential}"><div id="moving-table" style="width:100px;height:50px;transform:translate(10px,20px)"></div></main>`;
  const script = document.createElement('script');
  script.setAttribute('data-website-id', ESC_WEBSITE_ID);
  script.setAttribute('data-host-url', 'https://easyseatingchart.com');
  script.setAttribute('data-permission-check', 'beforeSeatingReplay');
  Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
  Object.defineProperty(document, 'readyState', { configurable: true, value: 'complete' });
  Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false });
  const win = window as any;
  win.beforeSeatingReplay = () => true;
  win.umami = { getSession: () => ({ cache: 'fictional-cache' }) };
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: any) => {
      if (url.endsWith('/api/record')) requests.push(options.body);
      return {
        ok: true,
        json: async () => ({
          enabled: true,
          replayEnabled: true,
          sampleRate: 1,
          maskLevel: 'moderate',
          maxDuration: 5000,
        }),
      };
    }),
  );
  await import('./index.js');
  await new Promise(resolve => setTimeout(resolve, 50));
  const button = document.querySelector('button')!;
  button.textContent = `${secret}-changed`;
  button.setAttribute('title', `${email}-changed`);
  const input = document.querySelector('input')!;
  input.value = email + '-changed';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector<HTMLElement>('#moving-table')!.style.transform = 'translate(40px,60px)';
  await new Promise(resolve => setTimeout(resolve, 50));
  // Flush only while consent is still granted, then stop the observer.
  win.umamiReplay.stop({ discard: false });
  expect(requests.length).toBeGreaterThan(1);
  const uploaded = requests.join('\n');
  for (const value of [secret, email, credential, 'private relationship notes'])
    expect(uploaded).not.toContain(value);
  const events = requests.flatMap(body => JSON.parse(body).payload.events);
  expect(events.some(event => event.type === 2)).toBe(true);
  expect(events.some(event => event.type === 3 && event.data.source === 0)).toBe(true);
  expect(uploaded).toContain('translate(40px,60px)');
});

afterEach(() => {
  const win = window as any;
  win.umamiReplay?.stop({ discard: true });
  delete win.umamiReplay;
  delete win.beforeSeatingReplay;
  delete win.umami;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
