import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker, { DaylightCounts, VisitBuffer } from './worker.mjs';

const START = Date.parse('2026-12-24T12:00:00Z');
const SLOT = 1_200_000;
const DAY = 86_400_000;
const item = () => ({ id: randomUUID(), box: randomBytes(80).toString('base64url') });
const sha = value => createHash('sha256').update(value).digest('hex');

function harness(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let alarm = null;
  const storage = {
    sql: {
      exec(sql, ...args) {
        const rows = db.prepare(sql).all(...args);
        return Object.assign(rows, { one: () => rows[0], toArray: () => rows });
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        fn();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async sync() {},
    async getAlarm() {
      return alarm;
    },
    async setAlarm(time) {
      alarm = time;
    },
    async deleteAlarm() {
      alarm = null;
    },
  };
  let queue = new VisitBuffer({ storage });
  const writer = randomBytes(32).toString('hex');
  const inspector = randomBytes(32).toString('hex');
  const env = {
    WRITER_SHA256: sha(writer),
    INSPECT_SHA256: sha(inspector),
    BUFFER: {
      getByName(name) {
        assert.equal(name, 'global');
        return {
          fetch: (url, init) => {
            const request = new Request(url, init);
            assert.equal(request.headers.has('authorization'), false);
            return queue.fetch(request);
          },
        };
      },
    },
  };
  const request = (path, body, key = writer) =>
    worker.fetch(
      new Request(`https://example.test/v1/${path}`, {
        method: path === 'status' || path === 'daylight' ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
  const status = async () => (await request('status', undefined, inspector)).json();
  const push = async data => {
    const response = await request('push', data);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: data.id });
  };

  const calls = [];
  const responses = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://umami-psi-sepia.vercel.app/api/ingest/batch');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.deepEqual(init.headers, { 'content-type': 'application/json' });
    assert.ok(init.signal instanceof AbortSignal);
    assert.ok(init.body.length <= 512 * 1024);
    const { items } = JSON.parse(init.body);
    assert.ok(items.length <= 40);
    calls.push(items);
    const fn = responses.shift();
    return fn ? fn(items) : Response.json({ acked: items.map(({ id }) => id) });
  });
  return {
    request,
    status,
    push,
    calls,
    responses,
    env,
    inspector,
    storage,
    db,
    restart() {
      queue = new VisitBuffer({ storage });
    },
    async wake(now = alarm) {
      assert.ok(now && now >= Date.now());
      t.mock.timers.setTime(now);
      alarm = null;
      await queue.alarm();
    },
  };
}

test('fail closed, restrict inspector, reject malformed envelopes without queueing', async t => {
  const h = harness(t);
  const data = item();
  for (const body of [
    null,
    {},
    { ...data, id: 'oops' },
    { ...data, box: 'x'.repeat(39) },
    { ...data, box: `${data.box}=` },
    { ...data, extra: 'not allowed' },
  ]) {
    assert.equal((await h.request('push', body)).status, 400);
  }
  assert.equal((await h.request('push', data, h.inspector)).status, 401);
  assert.equal((await h.request('flush', undefined, h.inspector)).status, 401);
  assert.equal((await h.request('status', undefined, 'incorrect')).status, 401);
  assert.equal((await h.status()).pending, 0);
  delete h.env.WRITER_SHA256;
  assert.equal((await h.request('push', data)).status, 401);
  assert.equal((await h.request('flush')).status, 401);
  assert.equal(h.calls.length, 0);
});

test('duplicates across restarts and acknowledged tombstones do not duplicate visits', async t => {
  const h = harness(t);
  const first = item();
  await h.push(first);
  h.restart();
  await h.push(first);
  assert.equal((await h.request('push', { ...first, box: item().box })).status, 409);
  assert.deepEqual(await h.status(), {
    accepted: 1,
    acked: 0,
    failures: 0,
    lastAckAt: null,
    pending: 1,
    oldest: START,
    alarm: START + SLOT,
  });
  t.mock.timers.setTime(START + SLOT - 1);
  const second = item();
  await h.push(second);
  assert.equal((await h.status()).alarm, START + SLOT);
  await h.wake();
  assert.deepEqual(h.calls, [[first, second]]);
  h.restart();
  await h.push(first);
  assert.equal((await h.request('push', { ...first, box: item().box })).status, 409);
  assert.deepEqual(await h.status(), {
    accepted: 2,
    acked: 2,
    failures: 0,
    lastAckAt: START + SLOT,
    pending: 0,
    oldest: null,
    alarm: START + SLOT + DAY,
  });
  assert.equal(h.db.prepare('SELECT count(*) n FROM pending').get().n, 0);
  await h.push(item());
  assert.equal((await h.status()).alarm, START + 2 * SLOT);
  await h.wake();
  await h.wake();
  await h.wake();
  assert.equal(h.db.prepare('SELECT count(*) n FROM receipts').get().n, 0);
  assert.equal((await h.status()).alarm, null);
  assert.equal(h.calls.length, 2);
});

test('storage errors cannot return successful acceptance, safe replay after ambiguous persistence', async t => {
  const h = harness(t);
  const row = item();
  const sync = h.storage.sync;
  h.storage.sync = () => {
    throw new Error('unavailable');
  };
  assert.equal((await h.request('push', row)).status, 503);
  h.storage.sync = sync;
  await h.push(row);
  await h.wake();
  assert.deepEqual(h.calls, [[row]]);
});

test('only 200 + valid matching acknowledgements clear pending records', async t => {
  const h = harness(t);
  const first = item();
  const other = item();
  await h.push(first);
  h.responses.push(
    () => Response.json({ acked: [first.id] }, { status: 202 }),
    () => Response.redirect('https://example.test/elsewhere', 307),
    () => Response.json({ acked: [first.id] }, { status: 500 }),
    () => {
      throw new Error('timeout');
    },
    () => new Response('<html>error</html>'),
    () => Response.json({ acked: [other.id] }),
    () => Response.json({ acked: [first.id, null] }),
  );
  for (let i = 0; i < 7; i++) {
    const alarm = (await h.status()).alarm;
    await h.wake();
    h.restart();
    const state = await h.status();
    assert.equal(state.pending, 1);
    assert.equal(state.failures, i + 1);
    assert.equal(state.alarm, alarm + SLOT * 2 ** Math.min(i, 3));
  }
  await h.wake();
  assert.equal((await h.status()).acked, 1);
  assert.ok(h.calls.every(entries => entries[0].id === first.id));
});

test('partial receipt, concurrent arrival, poison isolation and no out-of-batch deletion', async t => {
  const h = harness(t);
  const [a, b, c] = [item(), item(), item()];
  await h.push(a);
  await h.push(b);
  h.responses.push(async () => {
    await h.push(c);
    return Response.json({ acked: [a.id, a.id, c.id] });
  });
  await h.wake();
  assert.equal((await h.status()).pending, 2);
  h.responses.push(undefined, () => Response.json({ acked: [] }));
  await h.wake();
  assert.deepEqual(h.calls.slice(1), [[c], [b]]);
  assert.equal((await h.status()).pending, 1);
  assert.equal((await h.status()).failures, 2);
  await h.wake();
  assert.equal((await h.status()).acked, 3);
});

test('bound payload size and number per invocation and reschedule backlog', async t => {
  const h = harness(t);
  for (let i = 0; i < 41; i++) await h.push(item());
  await h.wake();
  assert.equal(h.calls[0].length, 40);
  assert.equal((await h.status()).alarm, START + SLOT + 60_000);
  await h.wake();
  assert.equal((await h.status()).pending, 0);
  for (let i = 0; i < 10; i++) await h.push({ id: randomUUID(), box: 'x'.repeat(60000) });
  await h.wake();
  assert.equal(h.calls[2].length, 8);
  await h.wake();
  assert.equal((await h.status()).acked, 51);
});

test('authenticated flush can verify delivery without waiting for a slot', async t => {
  const h = harness(t);
  const first = item();
  await h.push(first);
  const response = await h.request('flush');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).pending, 0);
  assert.deepEqual(h.calls, [[first]]);
});

test('anonymous hourly counts are private, isolated, atomic and expire even when idle', async t => {
  const h = harness(t);
  const counter = new DaylightCounts({ storage: h.storage });
  const post = (key, body) => counter.fetch(new Request('https://counts/' + key, {method:'POST', body}));
  h.env.DAYLIGHT_COUNTS = { getByName(name) {
    assert.equal(name, 'daylight');
    return { fetch(url) {return counter.fetch(new Request(url))} };
  }};
  assert.equal((await h.request('daylight', undefined, h.inspector)).status, 401);
  assert.equal((await h.request('daylight', undefined, 'bad')).status, 401);
  assert.equal((await h.request('page')).status, 404);
  for (const [key,value] of [['unexpected'], ['bot','raw'], ['page','id=secret']]) {
    assert.equal((await post(key,value)).status, 400);
  }
  const inspect = async () => (await (await h.request('daylight')).json()).rows;
  assert.deepEqual(await inspect(), []);
  await Promise.all(Array.from({length: 16}, () => post('page')));
  await post('bot');
  t.mock.timers.setTime(START + 3600000);
  await post('action');
  assert.deepEqual(await inspect(), [
    {hour:START,kind:'bot',n:1},{hour:START,kind:'page',n:16},
    {hour:START+3600000,kind:'action',n:1},
  ]);
  assert.equal((await h.status()).accepted,0);
  t.mock.timers.setTime(START + 7 * DAY);
  await counter.alarm();
  assert.equal((await inspect()).length,1);
  t.mock.timers.setTime(START + 7 * DAY + 3600000);
  await counter.alarm();
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM counts').get().n,0);
});
