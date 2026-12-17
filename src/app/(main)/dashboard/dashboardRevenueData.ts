export const DASHBOARD_REVENUE_DOMAINS = [
  'foldphoto3d.com',
  'imagetodrawing.com',
  'easyseatingchart.com',
  'lyricstotune.com',
  'nflplayoffchances.com',
  'trendclipai.com',
  'ygobuilder.com',
  'lexihint.com',
  'iqtestbase.com',
  'stateentityguide.com',
  'daylightverse.com',
] as const;

export interface RevenueWebsite {
  id: string;
  domain: string;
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
): Promise<RevenueWebsite[]> {
  const websites = new Map<string, RevenueWebsite>();
  let page = 1;

  while (true) {
    const result = await get('/websites', {
      includeTeams: 'true',
      page,
      pageSize: 100,
      orderBy: 'domain',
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
      websites.set(website.id, website);
    }

    if (page * result.pageSize >= result.count) {
      return [...websites.values()];
    }

    if (result.data.length === 0) {
      throw new Error('Incomplete website list');
    }

    page++;
  }
}

export function selectRevenueWebsites(websites: RevenueWebsite[] = []) {
  const byDomain = new Map<string, RevenueWebsite[]>();
  const ids = new Set<string>();

  for (const website of websites) {
    if (!website.id || ids.has(website.id)) continue;
    ids.add(website.id);
    const domain = website.domain
      ?.trim()
      .toLowerCase()
      .replace(/^www\./, '');
    if (!DASHBOARD_REVENUE_DOMAINS.some(allowed => allowed === domain)) continue;
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), { id: website.id, domain }]);
  }

  return {
    websites: DASHBOARD_REVENUE_DOMAINS.flatMap(domain => byDomain.get(domain) ?? []),
    missing: DASHBOARD_REVENUE_DOMAINS.filter(domain => !byDomain.has(domain)),
    duplicates: DASHBOARD_REVENUE_DOMAINS.filter(domain => (byDomain.get(domain)?.length ?? 0) > 1),
  };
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
