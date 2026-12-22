// Isolated browser acceptance fixture. It never contacts production analytics.
// Start: node scripts/esc-replay-browser-fixture.mjs [port]

import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.argv[2] || 3169);
const reportPath = '/tmp/esc-replay-browser-report.json';
const fixtureName = 'FICTITIOUS_Ana_Li_849';
const fixtureEmail = 'fictitious-849@example.test';
const fixtureToken = 'FICTITIOUS_ACCESS_TOKEN_849';
const markers = [fixtureName, fixtureEmail, fixtureToken, 'FICTITIOUS_PRIVATE_NOTE_849'];
const capturedEvents = [];
const report = {
  isolation: 'loopback-only; no production endpoints',
  configRequests: 0,
  uploads: 0,
  events: 0,
  eventTypes: {},
  leakedFixtureMarkers: [],
  privacyVersions: [],
  tableMoveRecorded: false,
  timestamps: [],
};
async function save() {
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ESC isolated replay acceptance</title><style>
body{font:18px system-ui;margin:32px;color:#25212d;background:#faf8fc}button{font:inherit;margin:5px;padding:10px;border:1px solid #8b78a4;border-radius:8px;background:white;cursor:pointer}.bar{padding:15px;border:1px solid #bbb;border-radius:12px}.canvas{margin-top:20px;position:relative;height:300px;border:1px solid #aaa;background:#fff}.table{position:absolute;left:40px;top:40px;width:160px;height:100px;background:#ddd1ec;border-radius:12px;display:grid;place-items:center}.private{margin-top:12px}#status{font-weight:bold}</style></head><body>
<h1>Isolated session replay test</h1><p>Fictional data only. All requests stay on this local server.</p><div class="bar"><button id="accept">Accept recording</button><button id="reject">Withdraw consent</button><button id="internal">Mark internal test</button><button id="external">Clear internal flag</button><button id="edit">Edit fictional guest</button><button id="move">Move table</button><button id="private">Open private route</button><button id="public">Return to public route</button><button id="flush">Flush permitted events</button><p id="status">Consent: no; internal: no</p><a href="/qa-report">View isolated acceptance report</a> · <a href="/qa-replay">Open masked replay</a></div>
<div id="canvas" class="canvas"><div id="table" class="table"><button title="${fixtureName}" aria-label="${fixtureEmail}" data-guest-id="${fixtureToken}" id="guest">${fixtureName}</button></div></div>
<div class="private"><label>Email <input type="email" value="${fixtureEmail}"></label><input type="hidden" value="${fixtureToken}"><label>Notes <textarea>${markers[3]}</textarea></label><a href="/en/checkout?token=${fixtureToken}#access_token=${fixtureToken}">Fictional checkout link (do not navigate)</a></div>
<section data-esc-replay-block><p>Blocked guest list: ${fixtureName} ${fixtureEmail} ${markers[3]}</p></section><div data-esc-replay-block style="position:absolute;left:-9999px"><img alt="Private printed seating plan" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Ctext%3E${fixtureName}%3C/text%3E%3C/svg%3E"></div>
<script>
let consent=false, internal=false, moved=false;
window.umami={getSession:()=>({cache:'fictional-local-cache-only'})};
window.beforeSeatingReplay=()=>consent&&!internal&&!location.pathname.includes('/account');
const sync=()=>{document.querySelector('#status').textContent='Consent: '+(consent?'yes':'no')+'; internal: '+(internal?'yes':'no')+'; path: '+location.pathname;window.dispatchEvent(new Event('easyseatingchart:replay-permission'));};
document.querySelector('#accept').onclick=()=>{consent=true;sync()};
document.querySelector('#reject').onclick=()=>{consent=false;sync()};
document.querySelector('#internal').onclick=()=>{internal=true;sync()};
document.querySelector('#external').onclick=()=>{internal=false;sync()};
document.querySelector('#edit').onclick=()=>{const g=document.querySelector('#guest');g.textContent='${fixtureName}-changed';g.title='${fixtureEmail}';g.setAttribute('aria-label','${markers[3]}');const t=document.querySelector('textarea');t.value='${markers[3]}-changed';t.dispatchEvent(new Event('input',{bubbles:true}));};
document.querySelector('#move').onclick=()=>{moved=!moved;document.querySelector('#table').style.transform=moved?'translate(180px,80px)':'translate(0px,0px)'};
document.querySelector('#private').onclick=()=>{history.pushState({},'', '/en/account?token=${fixtureToken}');sync()};
document.querySelector('#public').onclick=()=>{history.pushState({},'', '/en');sync()};
document.querySelector('#flush').onclick=()=>{window.umamiReplay?.stop({discard:false});sync()};
</script><script defer src="/recorder.js" data-website-id="6e28a7a1-7e48-47b7-975e-71cbfa884afb" data-host-url="" data-permission-check="beforeSeatingReplay"></script></body></html>`;
createServer(async (req, res) => {
  const path = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/recorder.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(await readFile(new URL('../public/recorder.js', import.meta.url)));
  }
  if (path.includes('/recorder') && path.startsWith('/api/websites/')) {
    report.configRequests++;
    await save();
    res.setHeader('Content-Type', 'application/json');
    return res.end(
      JSON.stringify({
        enabled: true,
        replayEnabled: true,
        heatmapEnabled: false,
        sampleRate: 1,
        maskLevel: 'strict',
        maxDuration: 300000,
        blockSelector: '[data-esc-replay-block]',
      }),
    );
  }
  if (path === '/api/record') {
    let body = '';
    for await (const chunk of req) body += chunk;
    for (const marker of markers)
      if (body.includes(marker) && !report.leakedFixtureMarkers.includes(marker))
        report.leakedFixtureMarkers.push(marker);
    try {
      const parsed = JSON.parse(body);
      report.uploads++;
      report.timestamps.push(new Date().toISOString());
      if (!report.privacyVersions.includes(parsed.payload.privacyVersion))
        report.privacyVersions.push(parsed.payload.privacyVersion);
      for (const event of parsed.payload.events) {
        capturedEvents.push(event);
        report.events++;
        report.eventTypes[event.type] = (report.eventTypes[event.type] || 0) + 1;
      }
      report.tableMoveRecorded ||= /translate\(\s*180px\s*,\s*80px\s*\)/.test(body);
    } catch {
      report.invalidJson = true;
    }
    await save();
    res.setHeader('Content-Type', 'application/json');
    return res.end('{}');
  }
  if (path === '/qa-rrweb.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(
      await readFile(new URL('../node_modules/rrweb/dist/rrweb.umd.cjs', import.meta.url)),
    );
  }
  if (path === '/qa-events') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(capturedEvents));
  }
  if (path === '/qa-replay') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<!doctype html><html><head><title>Masked local replay verification</title><style>body{font:18px system-ui;margin:20px}button{font:inherit;padding:10px}.replayer-wrapper{position:relative}iframe{border:1px solid #bbb}#result{white-space:pre-wrap}</style></head><body><h1>Masked local replay</h1><p>No recorder is installed on this verification page.</p><button id="start">Play captured events</button><button id="end">Show final state</button><a href="/qa-report">Report</a><pre id="result">Loading locally captured events…</pre><div id="viewer"></div><script src="/qa-rrweb.js"></script><script>
fetch('/qa-events').then(r=>r.json()).then(events=>{
 events.sort((a,b)=>a.timestamp-b.timestamp);
 if(events.length<2){document.querySelector('#result').textContent='Capture a session first.';return}
 const replayer=new rrweb.Replayer(events,{root:document.querySelector('#viewer'),showWarning:false,skipInactive:true});
 const duration=events.at(-1).timestamp-events[0].timestamp;
 const inspect=()=>{const doc=document.querySelector('#viewer iframe')?.contentDocument;const table=doc?.querySelector('.table');const guest=table?.querySelector('button');document.querySelector('#result').textContent=JSON.stringify({events:events.length,tablePresent:!!table,tableWidth:table?.getBoundingClientRect().width,tableHeight:table?.getBoundingClientRect().height,tableTransform:table?.style.transform,maskedGuestText:guest?.textContent,guestTitle:guest?.getAttribute('title'),guestAriaLabel:guest?.getAttribute('aria-label'),containsFixtureSecret:/FICTITIOUS_|fictitious-849/.test(doc?.documentElement.outerHTML||'')},null,2)};
 document.querySelector('#start').onclick=()=>{replayer.play(0);setTimeout(inspect,200)};
 document.querySelector('#end').onclick=()=>{replayer.pause(duration);setTimeout(inspect,200)};
 replayer.pause(duration);setTimeout(inspect,200);
});</script></body></html>`);
  }
  if (path === '/qa-report') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(report, null, 2));
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(html);
}).listen(port, '127.0.0.1', async () => {
  await save();
  console.log(`Isolated fixture: http://127.0.0.1:${port}/en\nReport: ${reportPath}`);
});
