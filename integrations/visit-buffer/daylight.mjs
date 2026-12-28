// Only the production Pages namespace binding can increment counters.
// The public Worker has a separate, authenticated read-only route.
const HOUR = 3600000;
const RETENTION = 7 * 24 * HOUR;
const labels = new Set([
  'page', 'action', 'bot', 'invalid', 'refused', 'timeout', 'error', 'unknown',
  'script_error', 'script_timeout',
]);

export class DaylightCounts {
  constructor(ctx) {
    this.storage = ctx.storage;
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS counts (
      hour INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL,
      PRIMARY KEY(hour,kind))`);
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const hour = Math.floor(Date.now() / HOUR) * HOUR;
    const sql = this.storage.sql;
    if (request.method === 'GET' && pathname === '/summary') {
      const rows = sql.exec(
        'SELECT hour,kind,n FROM counts WHERE hour > ? AND hour <= ? ORDER BY hour,kind',
        hour - RETENTION, hour,
      ).toArray();
      return Response.json({ rows }, { headers: { 'cache-control': 'no-store' } });
    }
    const kind = pathname.slice(1);
    if (request.method !== 'POST' || request.body || !labels.has(kind)) {
      return new Response(null, { status: 400 });
    }
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(hour + RETENTION);
    sql.exec(`INSERT INTO counts(hour,kind,n) VALUES(?,?,1)
      ON CONFLICT(hour,kind) DO UPDATE SET n=n+1`, hour, kind);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const sql = this.storage.sql;
    sql.exec('DELETE FROM counts WHERE hour <= ?', Date.now() - RETENTION);
    const { oldest } = sql.exec('SELECT MIN(hour) AS oldest FROM counts').one();
    if (oldest !== null) await this.storage.setAlarm(oldest + RETENTION);
  }
}
