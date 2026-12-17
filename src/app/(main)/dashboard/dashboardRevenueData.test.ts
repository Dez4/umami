import { describe, expect, test, vi } from 'vitest';
import {
  hasWebsiteScopedFilters,
  loadRevenueWebsites,
  normalizeRevenueTotals,
  sumRevenueTotals,
} from './dashboardRevenueData';

describe('dashboard revenue site selection', () => {
  test('loads every ordinary account page, including team access, and deduplicates IDs', async () => {
    const first = { id: 'a', domain: 'foldphoto3d.com' };
    const second = { id: 'b', domain: 'imagetodrawing.com' };
    const third = { id: 'c', domain: 'ygobuilder.com' };
    const get = vi
      .fn()
      .mockResolvedValueOnce({ data: [first, second], count: 4, pageSize: 2 })
      .mockResolvedValueOnce({ data: [second, third], count: 4, pageSize: 2 });

    expect(await loadRevenueWebsites(get)).toEqual([first, second, third]);
    expect(get).toHaveBeenNthCalledWith(2, '/websites', {
      includeTeams: 'true',
      page: 2,
      pageSize: 100,
      orderBy: 'domain',
    });
  });

  test('fails the whole list if a later page fails instead of using a partial list', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: 'a', domain: 'foldphoto3d.com' }],
        count: 2,
        pageSize: 1,
      })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(loadRevenueWebsites(get)).rejects.toThrow('offline');
  });

  test('rejects an unexpectedly empty page rather than silently excluding sites', async () => {
    const get = vi.fn().mockResolvedValue({ data: [], count: 2, pageSize: 1 });
    await expect(loadRevenueWebsites(get)).rejects.toThrow('Incomplete website list');
  });

  test('includes new sites and distinct team IDs even when domains match', async () => {
    const sites = [
      { id: 'new', domain: 'new.example' },
      { id: 'team', domain: 'new.example' },
    ];
    const get = vi.fn().mockResolvedValue({ data: sites, count: 2, pageSize: 100 });
    expect(await loadRevenueWebsites(get, 'createdAt')).toEqual(sites);
    expect(get).toHaveBeenCalledWith('/websites', {
      includeTeams: 'true',
      orderBy: 'createdAt',
      pageSize: 100,
      page: 1,
    });
  });

  test('rejects missing metadata or a short final page', async () => {
    const site = { id: 'one', domain: 'site.example' };
    const get = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ domain: site.domain }], count: 1, pageSize: 100 })
      .mockResolvedValueOnce({ data: [site], count: 2, pageSize: 100 });
    await expect(loadRevenueWebsites(get)).rejects.toThrow('Invalid website');
    await expect(loadRevenueWebsites(get)).rejects.toThrow('Incomplete website list');
  });

  test('only segment/cohort require blocking cross-site aggregation', () => {
    expect(hasWebsiteScopedFilters({ segment: 'site-specific-id' })).toBe(true);
    expect(hasWebsiteScopedFilters({ cohort: 'site-specific-id' })).toBe(true);
    expect(hasWebsiteScopedFilters({ country: 'US', path: '/', segment: undefined })).toBe(false);
  });
});

describe('dashboard revenue math', () => {
  test('handles SQL decimal strings and legitimate empty intervals', () => {
    expect(normalizeRevenueTotals({ sum: '3.9000', count: '1' })).toEqual({
      sum: 3.9,
      count: 1,
      average: 3.9,
    });
    expect(normalizeRevenueTotals({ sum: null, count: 0 })).toEqual({
      sum: 0,
      count: 0,
      average: 0,
    });
  });

  test.each([
    {},
    { sum: null, count: 1 },
    { sum: 'broken', count: 0 },
    { sum: '', count: 0 },
    { sum: Infinity, count: 1 },
    { sum: 3.9, count: -1 },
    { sum: 3.9, count: 1.5 },
    { sum: 0, count: null },
  ])('rejects malformed totals %j', value => {
    expect(() => normalizeRevenueTotals(value)).toThrow('Invalid revenue totals');
  });

  test('divides combined revenue by combined orders; does not sum site averages', () => {
    expect(
      sumRevenueTotals([
        { sum: 10, count: 2, average: 5 },
        { sum: 90, count: 1, average: 90 },
        { sum: 0, count: 0, average: 0 },
      ]),
    ).toEqual({ sum: 100, count: 3, average: 100 / 3 });
  });
});
