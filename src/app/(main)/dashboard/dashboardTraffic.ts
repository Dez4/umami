import { MAX_COLUMNS } from '@/app/(main)/boards/[boardId]/boardConstants';
import { getComponentEntity } from '@/lib/boards';
import type { BoardColumn, BoardRow } from '@/lib/types';
import type { RevenueWebsite } from './dashboardRevenueData';

function trafficId({ component }: BoardColumn) {
  if (component?.type !== 'WebsiteMetricsBar') return;
  const { entityType, entityId } = getComponentEntity(component);
  return entityType === 'website' ? entityId : undefined;
}

// Derive the homepage only. Never write generated rows into the saved board or editor.
export function syncTrafficRows(rows: BoardRow[], websites: RevenueWebsite[]): BoardRow[] {
  const remaining = new Set(websites.map(site => site.id));
  const result: BoardRow[] = [];
  let insertAt = 0;

  for (const row of rows) {
    const columns = row.columns.filter(column => {
      const id = trafficId(column);
      return !id || remaining.delete(id);
    });
    if (columns.some(column => column.component)) {
      result.push({ ...row, columns });
    }
    if (row.columns.some(trafficId)) insertAt = result.length;
  }

  const additions: BoardColumn[] = Array.from(remaining, id => ({
    id: `auto-site-${id}`,
    component: { type: 'WebsiteMetricsBar', entityType: 'website', entityId: id },
  }));
  const last = result[insertAt - 1];
  if (last?.columns.every(trafficId) && last.columns.length < MAX_COLUMNS) {
    last.columns.push(...additions.splice(0, MAX_COLUMNS - last.columns.length));
  }

  for (let i = 0; i < additions.length; i += MAX_COLUMNS) {
    const columns = additions.slice(i, i + MAX_COLUMNS);
    result.splice(insertAt++, 0, { id: `row-${columns[0].id}`, columns });
  }
  return result;
}
