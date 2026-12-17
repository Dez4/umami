import { describe, expect, test } from 'vitest';
import { getComponentEntity } from '@/lib/boards';
import type { BoardColumn, BoardRow } from '@/lib/types';
import { syncTrafficRows } from './dashboardTraffic';

function site(id: string) {
  return { id, domain: `${id}.example` };
}
function metric(id: string): BoardColumn {
  return { id: `column-${id}`, component: { type: 'WebsiteMetricsBar', websiteId: id } };
}
function trafficIds(rows: BoardRow[]) {
  return rows.flatMap(row =>
    row.columns.flatMap(({ component }) => {
      const { entityType, entityId } = getComponentEntity(component);
      return component?.type === 'WebsiteMetricsBar' && entityType === 'website' ? [entityId] : [];
    }),
  );
}
const trend = {
  id: 'trend',
  columns: [{ id: 'chart', component: { type: 'WebsiteChart', websiteId: 'a' } }],
};
const events = {
  id: 'events',
  columns: [{ id: 'event', component: { type: 'EventsChart', websiteId: 'b' } }],
};

describe('dashboard traffic rows', () => {
  test('builds a blank dashboard, including sites beyond the first page, without empty slots', () => {
    const websites = Array.from({ length: 105 }, (_, index) => site(String(index)));
    const blank = [{ id: 'default', columns: [{ id: 'blank', component: null }] }];
    const rows = syncTrafficRows(blank, websites);
    expect(trafficIds(rows)).toEqual(websites.map(s => s.id));
    expect(rows.every(row => row.columns.length > 0 && row.columns.length <= 4)).toBe(true);
    expect(syncTrafficRows(rows, websites)).toEqual(rows);
    expect(syncTrafficRows(blank, [])).toEqual([]);
  });

  test('adds site 12 between the 11 existing cards and custom reports, leaving saved layout untouched', () => {
    const ids = [...'abcdefghijk'];
    const rows = [
      ['a', 'b', 'c', 'd'],
      ['e', 'f', 'g'],
      ['h', 'i', 'j', 'k'],
    ].map(group => ({
      id: group[0],
      columns: group.map(metric),
    }));
    const saved = [...rows, trend, events];
    const next = syncTrafficRows(saved, [...ids, 'new'].map(site));
    expect(trafficIds(next)).toEqual([...ids, 'new']);
    expect(next.slice(0, 3)).toEqual(rows);
    expect(next.slice(-2)).toEqual([trend, events]);
    expect(saved).toHaveLength(5);
    expect(syncTrafficRows(next, ids.map(site))).toEqual(saved);
  });

  test('preserves custom titles, mixed widgets, pixels and links and discards unavailable or repeated site cards', () => {
    const original: BoardColumn = {
      id: 'original',
      size: 0.5,
      component: {
        type: 'WebsiteMetricsBar',
        entityType: 'website',
        entityId: 'a',
        title: 'My site',
      },
    };
    const mixed: BoardColumn[] = [
      { id: 'p', component: { type: 'WebsiteMetricsBar', entityType: 'pixel', entityId: 'b' } },
      { id: 'l', component: { type: 'WebsiteMetricsBar', entityType: 'link', entityId: 'c' } },
    ];
    const saved = [
      { id: 'mixed', columns: mixed },
      { id: 'first', columns: [original, metric('a'), metric('gone')] },
      trend,
    ];
    const before = structuredClone(saved);
    const rows = syncTrafficRows(saved, ['a', 'b', 'c', 'c'].map(site));
    expect(trafficIds(rows)).toEqual(['a', 'b', 'c']);
    expect(rows[0].columns).toEqual(mixed);
    expect(rows[1].columns[0]).toEqual(original);
    expect(rows[2]).toEqual(trend);
    expect(saved).toEqual(before);
  });

  test('inserts a missing traffic section before existing non-traffic rows and reacts to removal', () => {
    const rows = syncTrafficRows([trend, events], [site('a'), site('b')]);
    expect(rows.slice(1)).toEqual([trend, events]);
    expect(syncTrafficRows(rows, [])).toEqual([trend, events]);
  });
});
