export { DaylightCounts } from './daylight.mjs';
const CALLBACK = 'https://umami-psi-sepia.vercel.app/api/ingest/batch';
const SLOT = 20 * 60_000;
const RECEIPT_TTL = 24 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/;
const BOX = /^[A-Za-z0-9_-]{40,60000}$/;
const nextSlot = now => (Math.floor(now / SLOT) + 1) * SLOT;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

function matches(actual, expected) {
  if (typeof expected !== 'string' || !HEX.test(expected)) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// Only this Worker can access the singleton. Never pass caller headers or URLs to the object.
export default {
  async fetch(request, env) {
    try {
      const { pathname } = new URL(request.url);
      const daylight = pathname === '/v1/daylight' && request.method === 'GET';
      const inspect = pathname === '/v1/status' && request.method === 'GET';
      const push = pathname === '/v1/push' && request.method === 'POST';
      const flush = pathname === '/v1/flush' && request.method === 'POST';
      if (!daylight && !inspect && !push && !flush) return json({ error: 'not_found' }, 404);

      const token = request.headers.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
      if (!token) return json({ error: 'unauthorized' }, 401);
      const digest = await hash(token);
      if (
        !matches(digest, env.WRITER_SHA256) &&
        !(inspect && matches(digest, env.INSPECT_SHA256))
      ) {
        return json({ error: 'unauthorized' }, 401);
      }

      if (daylight) {
        return await env.DAYLIGHT_COUNTS.getByName('daylight').fetch('https://counts/summary');
      }
      let body;
      if (push) {
        if (Number(request.headers.get('content-length')) > 60256)
          return json({ error: 'size' }, 413);
        const data = await request.json().catch(() => null);
        if (
          typeof data?.id !== 'string' ||
          !UUID.test(data.id) ||
          typeof data.box !== 'string' ||
          !BOX.test(data.box) ||
          Object.keys(data).length !== 2
        )
          return json({ error: 'invalid' }, 400);
        body = JSON.stringify({ id: data.id, box: data.box });
      }

      return await env.BUFFER.getByName('global').fetch(`https://buffer${pathname}`, {
        method: request.method,
        body,
      });
    } catch {
      return json({ error: 'unavailable' }, 503);
    }
  },
};

async function deliver(items) {
  try {
    const response = await fetch(CALLBACK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items }),
      // workerd supports manual/follow only. Never forward encrypted visits to a redirect.
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 200) {
      const { acked } = await response.json();
      if (Array.isArray(acked) && acked.every(id => typeof id === 'string' && UUID.test(id))) {
        return new Set(acked);
      }
    } else {
      await response.body?.cancel();
    }
  } catch {
    // An ambiguous receipt must be retried using the original IDs.
  }
  return new Set();
}

export class VisitBuffer {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pending (
      id TEXT PRIMARY KEY, box TEXT NOT NULL, fingerprint TEXT NOT NULL,
      added INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS due_idx ON pending(due)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, expires INTEGER NOT NULL
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS expiry_idx ON receipts(expires)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS totals (
      key INTEGER PRIMARY KEY, accepted INTEGER DEFAULT 0, acked INTEGER DEFAULT 0,
      failures INTEGER DEFAULT 0, lastAckAt INTEGER
    )`);
    this.sql.exec('INSERT OR IGNORE INTO totals(key) VALUES (1)');
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/v1/push') return this.push(await request.json());
    if (path === '/v1/flush') {
      if (this.busy) return json({ error: 'busy' }, 409);
      await this.drain(true);
    }
    return json(await this.status());
  }

  async status() {
    const alarm = await this.storage.getAlarm();
    const totals = this.sql.exec('SELECT accepted, acked, failures, lastAckAt FROM totals').one();
    const { oldest } = this.sql.exec('SELECT min(added) AS oldest FROM pending').one();
    return { ...totals, pending: totals.accepted - totals.acked, oldest, alarm };
  }

  async push({ id, box }) {
    const fingerprint = await hash(box);
    const alarm = await this.storage.getAlarm();
    const now = Date.now();
    const due = nextSlot(now);
    const existing = this.sql
      .exec(
        `SELECT fingerprint, due FROM pending WHERE id = ?
       UNION ALL SELECT fingerprint, NULL FROM receipts WHERE id = ? AND expires > ?`,
        id,
        id,
        now,
      )
      .toArray()[0];
    if (existing && existing.fingerprint !== fingerprint) return json({ error: 'conflict' }, 409);

    // No external I/O between reading and writing. Earlier events always keep their deadline.
    if (!existing) {
      this.storage.transactionSync(() => {
        this.sql.exec(
          'INSERT INTO pending(id, box, fingerprint, added, due) VALUES (?,?,?,?,?)',
          id,
          box,
          fingerprint,
          now,
          due,
        );
        this.sql.exec('UPDATE totals SET accepted = accepted + 1');
      });
    }
    const target = existing ? existing.due : due;
    if (target !== null && (alarm === null || target < alarm)) await this.storage.setAlarm(target);
    await this.storage.sync();
    return json({ accepted: id });
  }

  async alarm() {
    if (!this.busy) await this.drain(false);
  }

  async drain(force) {
    this.busy = true;
    try {
      const now = Date.now();
      // Arrange recovery before making any network call, even if this invocation is interrupted.
      await this.storage.setAlarm(nextSlot(now));
      this.sql.exec('DELETE FROM receipts WHERE expires <= ?', now);
      const cutoff = force ? Number.MAX_SAFE_INTEGER : now;
      const fresh = this.select(cutoff, false);
      const retries = this.select(cutoff, true);
      if (fresh.length) await this.send(fresh);
      // Failed messages are isolated from new arrivals and from each other.
      for (const row of retries) await this.send([row]);

      const { due } = this.sql.exec('SELECT min(due) AS due FROM pending').one();
      const { expiry } = this.sql.exec('SELECT min(expires) AS expiry FROM receipts').one();
      const next = Math.min(due ?? Infinity, expiry ?? Infinity);
      if (next === Infinity) await this.storage.deleteAlarm();
      else await this.storage.setAlarm(next <= Date.now() ? Date.now() + 60_000 : next);
    } finally {
      this.busy = false;
    }
  }

  select(cutoff, retry) {
    const result = [];
    // Both fields are ASCII. Include the JSON envelope, object delimiters and commas.
    let bytes = 12;
    for (const row of this.sql.exec(
      `SELECT id, box, attempts FROM pending WHERE due <= ? AND ${retry ? 'attempts > 0' : 'attempts = 0'}
       ORDER BY due, added, id LIMIT ?`,
      cutoff,
      retry ? 3 : 40,
    )) {
      bytes += row.box.length + 64;
      if (bytes > 512 * 1024) break;
      result.push(row);
    }
    return result;
  }

  async send(rows) {
    const acked = await deliver(rows.map(({ id, box }) => ({ id, box })));
    const now = Date.now();
    let successes = 0;
    this.storage.transactionSync(() => {
      for (const { id, attempts } of rows) {
        // Never act on IDs not in this specific batch, even if the receiver returned them.
        if (acked.has(id)) {
          this.sql.exec(
            `INSERT OR REPLACE INTO receipts(id, fingerprint, expires)
            SELECT id, fingerprint, ? FROM pending WHERE id = ?`,
            now + RECEIPT_TTL,
            id,
          );
          this.sql.exec('DELETE FROM pending WHERE id = ?', id);
          successes++;
        } else {
          const due = nextSlot(now) + (2 ** Math.min(3, attempts) - 1) * SLOT;
          this.sql.exec(
            'UPDATE pending SET due = ?, attempts = attempts + 1 WHERE id = ?',
            due,
            id,
          );
        }
      }
      this.sql.exec(
        `UPDATE totals SET acked = acked + ?, failures = failures + ?,
        lastAckAt = CASE WHEN ? > 0 THEN ? ELSE lastAckAt END`,
        successes,
        rows.length - successes,
        successes,
        now,
      );
    });
    await this.storage.sync();
  }
}
