export const daylightId = '3a8f7498-1558-4763-a993-085c03de01f2';
export const hourMs = 3_600_000;
export const outcomes = [
  'page',
  'action',
  'bot',
  'invalid',
  'refused',
  'timeout',
  'error',
  'unknown',
  'script_error',
  'script_timeout',
] as const;

export type Outcome = (typeof outcomes)[number];
export type CountRow = { hour: number; kind: Outcome; n: number };
export type StoredRow = { hour: number; pages: number; actions: number };

export function deliveryReport(now: number, counts: CountRow[] | null, stored: StoredRow[]) {
  const current = Math.floor(now / hourMs) * hourMs;
  const first = counts?.length ? Math.min(...counts.map(row => row.hour)) : null;
  const rows = Array.from({ length: 24 }, (_, i) => {
    const hour = current - i * hourMs;
    const proxy = Object.fromEntries(outcomes.map(key => [key, 0])) as Record<Outcome, number>;
    for (const row of counts ?? []) if (row.hour === hour) proxy[row.kind] += row.n;
    const db = stored.find(item => item.hour === hour);
    const pages = db?.pages ?? 0;
    const actions = db?.actions ?? 0;
    // The first observed hour may contain pre-deployment data. A timeout can
    // still commit, and a queue receipt can precede its PostgreSQL row.
    const covered = first !== null && hour >= first;
    const pending = hour + hourMs + 25 * 60_000 > now;
    const mismatch =
      covered && hour > first && !pending && (proxy.page !== pages || proxy.action !== actions);
    return {
      hour,
      proxy: covered ? proxy : null,
      pages,
      actions,
      pending,
      mismatch,
      partial: hour === first,
    };
  });
  return { current, available: counts !== null, rows };
}
export type DeliveryReport = ReturnType<typeof deliveryReport>;
