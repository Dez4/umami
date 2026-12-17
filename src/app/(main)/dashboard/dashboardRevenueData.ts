export interface RevenueWebsite {
  id: string;
  domain: string;
  name?: string;
}

export interface RevenueTotals {
  sum: number;
  count: number;
  average: number;
}

interface WebsitePage {
  data: RevenueWebsite[];
  count: number;
  pageSize: number;
}

// Use the ordinary account endpoint: the admin list includes sites the account may not own.
export async function loadRevenueWebsites(
  get: (path: string, params: Record<string, unknown>) => Promise<WebsitePage>,
  orderBy: 'domain' | 'createdAt' = 'domain',
): Promise<RevenueWebsite[]> {
  const websites = new Map<string, RevenueWebsite>();
  let page = 1;

  while (true) {
    const result = await get('/websites', {
      includeTeams: 'true',
      page,
      pageSize: 100,
      orderBy,
    });

    if (
      !Array.isArray(result?.data) ||
      !Number.isInteger(result.count) ||
      result.count < 0 ||
      !Number.isInteger(result.pageSize) ||
      result.pageSize <= 0
    ) {
      throw new Error('Invalid website list');
    }

    for (const website of result.data) {
      if (!website?.id || typeof website.domain !== 'string' || !website.domain.trim()) {
        throw new Error('Invalid website');
      }
      websites.set(website.id, website);
    }

    if (
      result.data.length < Math.min(result.pageSize, result.count - (page - 1) * result.pageSize)
    ) {
      throw new Error('Incomplete website list');
    }
    if (page * result.pageSize >= result.count) {
      return [...websites.values()];
    }

    page++;
  }
}

export function hasWebsiteScopedFilters(filters: Record<string, unknown>): boolean {
  return !!(filters.segment || filters.cohort);
}

export function normalizeRevenueTotals(data: { sum?: unknown; count?: unknown }): RevenueTotals {
  const numeric = (value: unknown) =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  const count = numeric(data?.count) ? Number(data.count) : Number.NaN;
  // SQL SUM is null for a valid, empty interval; other malformed responses must not become zero.
  const sum =
    data?.sum === null && count === 0 ? 0 : numeric(data?.sum) ? Number(data.sum) : Number.NaN;

  if (!Number.isFinite(sum) || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('Invalid revenue totals');
  }

  return { sum, count, average: count > 0 ? sum / count : 0 };
}

export function sumRevenueTotals(values: RevenueTotals[]): RevenueTotals {
  const sum = values.reduce((total, value) => total + value.sum, 0);
  const count = values.reduce((total, value) => total + value.count, 0);
  return { sum, count, average: count > 0 ? sum / count : 0 };
}
