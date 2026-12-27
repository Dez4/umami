export const trendclipId = '8bcc071a-3f79-49bf-b137-bd3762296886';

export type TrafficRow = {
  session: string;
  at: Date;
  path: string;
  signature: string | null;
  eligible: boolean;
};

const windowMs = 600_000;

// Only direct, anonymous, single-page sessions without any other action qualify.
// Never use a screen size, IP, country, or browser alone as an exclusion rule.
function suspected(rows: TrafficRow[]) {
  const groups = new Map<string, TrafficRow[]>();
  const excluded = new Set<TrafficRow>();
  for (const row of rows) {
    if (!row.eligible || !row.signature) continue;
    const group = groups.get(row.signature) ?? [];
    group.push(row);
    groups.set(row.signature, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => +a.at - +b.at);
    const paths = new Map<string, number>();
    let start = 0;
    let quick = 0;
    let marked = -1;
    const close = (i: number) => +group[i].at - +group[i - 1].at <= 2000;
    for (const [end, row] of group.entries()) {
      paths.set(row.path, (paths.get(row.path) ?? 0) + 1);
      if (end && close(end)) quick++;
      while (+row.at - +group[start].at > windowMs) {
        const path = group[start++].path;
        if (close(start)) quick--;
        const left = (paths.get(path) ?? 1) - 1;
        if (left) paths.set(path, left);
        else paths.delete(path);
      }
      if (end - start + 1 >= 8 && paths.size >= 6 && quick >= 2) {
        for (let i = Math.max(start, marked + 1); i <= end; i++) excluded.add(group[i]);
        marked = end;
      }
    }
  }
  return excluded;
}

export function trafficQuality(rows: TrafficRow[], from: Date, to: Date) {
  const excluded = suspected(rows);
  const totals = () => ({ visitors: 0, views: 0, guides: 0, tools: 0, pricing: 0 });
  const raw = totals();
  const filtered = totals();
  const visitors = new Set<string>();
  const retained = new Set<string>();
  const batches: { start: number; end: number; count: number }[] = [];
  for (const r of rows.slice().sort((a, b) => +a.at - +b.at)) {
    if (r.at < from || r.at > to) continue;
    visitors.add(r.session);
    const add = (t: typeof raw) => {
      t.views++;
      if (r.path.startsWith('/blog/')) t.guides++;
      if (r.path === '/pricing') t.pricing++;
      if (r.path.startsWith('/template/') || /^\/[a-z0-9-]+-video-generator$/.test(r.path))
        t.tools++;
    };
    add(raw);
    if (!excluded.has(r)) {
      retained.add(r.session);
      add(filtered);
    } else {
      const last = batches.at(-1);
      if (last && +r.at - last.end <= windowMs) {
        last.end = +r.at;
        last.count++;
      } else batches.push({ start: +r.at, end: +r.at, count: 1 });
    }
  }
  raw.visitors = visitors.size;
  filtered.visitors = retained.size;
  return { raw, filtered, batches: batches.reverse() };
}
