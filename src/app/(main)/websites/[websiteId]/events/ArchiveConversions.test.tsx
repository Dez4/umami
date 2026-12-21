import { expect, test, vi } from 'vitest';
import { render, screen } from '@/test/render';
import { ArchiveConversions } from './ArchiveConversions';

vi.mock('@/components/hooks', async importOriginal => ({
  ...(await importOriginal<typeof import('@/components/hooks')>()),
  useDateParameters: () => ({ timezone: 'Asia/Shanghai', startAt: 1, endAt: 2 }),
  useApi: () => ({
    useQuery: () => ({
      data: [
        { day: '2026-12-23', readers: 10, expanded: 4, arrived: 3, afterExpand: 1 },
        { day: '2026-12-22', readers: 1, expanded: 0, arrived: 1, afterExpand: 0 },
        { day: '2026-12-21', readers: 0, expanded: 0, arrived: 0, afterExpand: 0 },
      ],
    }),
  }),
}));

test('uses readers for overall rates and only ordered arrivals for the expansion rate', () => {
  render(<ArchiveConversions />);
  const rows = screen
    .getAllByRole('row')
    .slice(1)
    .map(row => Array.from(row.querySelectorAll('td'), cell => cell.textContent));
  expect(rows).toEqual([
    ['10', '4', '40.0%', '3', '30.0%', '1', '25.0%', '2'],
    ['1', '0', '0.0%', '1', '100.0%', '0', '—', '1'],
    ['0', '0', '—', '0', '—', '0', '—', '0'],
  ]);
});
