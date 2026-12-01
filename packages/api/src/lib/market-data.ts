/**
 * Public market data the agents read: US Treasury par yields and CPI inflation.
 * Both sources are keyless. Each value is cached in process for a day. When a
 * refetch fails the last good value is served with `stale: true`, and when
 * nothing was ever fetched the result is `unavailable`. Nothing here throws.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** After a failed fetch, wait this long before trying the source again. */
const RETRY_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 8000;

type Fetcher = typeof fetch;
let injected: Fetcher | null = null;

/** Tests inject a fetcher. Under vitest with none injected, nothing touches the network. */
export function setMarketFetcher(f: Fetcher | null) {
  injected = f;
}

function doFetch(url: string): Promise<Response> {
  if (injected) return injected(url);
  if (process.env.VITEST) return Promise.reject(new Error('network is off in tests'));
  return fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
}

async function fetchText(url: string): Promise<string> {
  const res = await doFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

interface Fresh {
  asOf: string;
  source: string;
}
export type MarketResult<T> = (T & Fresh & { stale: boolean; note?: string }) | { unavailable: true; source: string; message: string };

interface Entry<T> {
  value?: T & Fresh;
  fetchedAt?: number;
  failedAt?: number;
  inflight?: Promise<MarketResult<T>>;
}
const cache = new Map<string, Entry<any>>();

export function resetMarketCache() {
  cache.clear();
}

async function cached<T>(key: string, source: string, what: string, load: () => Promise<T & Fresh>): Promise<MarketResult<T>> {
  const e: Entry<T> = cache.get(key) ?? {};
  cache.set(key, e);
  const now = Date.now();
  const serveOld = (): MarketResult<T> =>
    e.value
      ? { ...e.value, stale: true, note: `Could not refresh ${what}. This is the last value fetched, as of ${e.value.asOf}.` }
      : { unavailable: true, source, message: `Could not reach ${source} for ${what}. Say the live figure is unavailable right now. Do not guess one.` };

  if (e.value && e.fetchedAt !== undefined && now - e.fetchedAt < DAY_MS) return { ...e.value, stale: false };
  if (e.failedAt !== undefined && now - e.failedAt < RETRY_MS) return serveOld();
  if (e.inflight) return e.inflight;

  e.inflight = load()
    .then((value): MarketResult<T> => {
      e.value = value;
      e.fetchedAt = Date.now();
      e.failedAt = undefined;
      return { ...value, stale: false };
    })
    .catch((err) => {
      console.warn(`[market-data] ${key} fetch failed:`, err instanceof Error ? err.message : err);
      e.failedAt = Date.now();
      return serveOld();
    })
    .finally(() => {
      e.inflight = undefined;
    });
  return e.inflight;
}

// ---------------------------------------------------------------------------
// Treasury par yield curve (home.treasury.gov, daily, keyless)

const TREASURY_PAGE = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve';
const treasuryCsv = (year: number) =>
  `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;

/** CSV column → the label the model sees. */
const TENORS: Record<string, string> = {
  '1 Mo': '1 month',
  '3 Mo': '3 month',
  '6 Mo': '6 month',
  '1 Yr': '1 year',
  '2 Yr': '2 year',
  '5 Yr': '5 year',
  '10 Yr': '10 year',
  '30 Yr': '30 year',
};

export interface InterestRates {
  yieldsPercent: Record<string, number>;
}

function parseYieldCsv(csv: string): { date: string; yields: Record<string, number> } | null {
  const lines = csv.trim().split(/\r?\n/);
  const header = lines[0]!.split(',').map((h) => h.replace(/"/g, '').trim());
  let best: { date: string; yields: Record<string, number> } | null = null;
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[0]?.trim() ?? '');
    if (!m) continue;
    const date = `${m[3]}-${m[1]}-${m[2]}`;
    if (best && best.date >= date) continue;
    const yields: Record<string, number> = {};
    header.forEach((h, i) => {
      const n = Number(cells[i]);
      if (TENORS[h] && cells[i]?.trim() && Number.isFinite(n)) yields[TENORS[h]] = n;
    });
    best = { date, yields };
  }
  return best;
}

export function getInterestRates(): Promise<MarketResult<InterestRates>> {
  return cached<InterestRates>('treasury', TREASURY_PAGE, 'Treasury yields', async () => {
    const year = new Date().getUTCFullYear();
    // Early in January the current year has no rows yet.
    for (const y of [year, year - 1]) {
      const url = treasuryCsv(y);
      const latest = parseYieldCsv(await fetchText(url));
      if (latest && Object.keys(latest.yields).length > 0) return { yieldsPercent: latest.yields, asOf: latest.date, source: url };
    }
    throw new Error('no yield curve rows');
  });
}

// ---------------------------------------------------------------------------
// CPI-U inflation (BLS, keyless v1; v2 with BLS_API_KEY; FRED fallback with FRED_API_KEY)

const CPI_SERIES = 'CUUR0000SA0';
const BLS_V1 = `https://api.bls.gov/publicAPI/v1/timeseries/data/${CPI_SERIES}`;
const BLS_V2 = `https://api.bls.gov/publicAPI/v2/timeseries/data/${CPI_SERIES}`;
const FRED = 'https://api.stlouisfed.org/fred/series/observations?series_id=CPIAUCNS&file_type=json&sort_order=desc&limit=40';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface Inflation {
  /** e.g. "September 2026", the month the year-over-year figure is for. */
  month: string;
  cpiYoYPercent: number;
  index: number;
  yearAgoIndex: number;
  series: string;
}

/** `points` maps "YYYY-MM" to the index level. Picks the latest month that also has a year-ago level. */
function yoy(points: Map<string, number>, source: string): Inflation & Fresh {
  const months = [...points.keys()].sort().reverse();
  for (const ym of months) {
    const [y, m] = ym.split('-');
    const prior = points.get(`${Number(y) - 1}-${m}`);
    if (prior === undefined) continue;
    const index = points.get(ym)!;
    const note = ym !== months[0] ? { note: `${months[0]} has no year-ago value, so this uses ${ym}.` } : {};
    return {
      month: `${MONTHS[Number(m) - 1]} ${y}`,
      cpiYoYPercent: Math.round((index / prior - 1) * 1000) / 10,
      index,
      yearAgoIndex: prior,
      series: 'CPI-U, all items, US city average, not seasonally adjusted',
      asOf: ym,
      source,
      ...note,
    };
  }
  throw new Error('no month with a year-ago CPI value');
}

async function fromBls(): Promise<Inflation & Fresh> {
  const key = process.env.BLS_API_KEY;
  const source = key ? BLS_V2 : BLS_V1;
  const body = JSON.parse(await fetchText(key ? `${BLS_V2}?registrationkey=${encodeURIComponent(key)}` : BLS_V1)) as {
    status?: string;
    message?: string[];
    Results?: { series?: Array<{ data?: Array<{ year: string; period: string; value: string }> }> };
  };
  if (body.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${body.status} ${body.message?.join(' ') ?? ''}`);
  const points = new Map<string, number>();
  for (const d of body.Results?.series?.[0]?.data ?? []) {
    const n = Number(d.value);
    if (/^M(0[1-9]|1[0-2])$/.test(d.period) && d.value.trim() && Number.isFinite(n)) points.set(`${d.year}-${d.period.slice(1)}`, n);
  }
  return yoy(points, source);
}

async function fromFred(key: string): Promise<Inflation & Fresh> {
  const body = JSON.parse(await fetchText(`${FRED}&api_key=${encodeURIComponent(key)}`)) as { observations?: Array<{ date: string; value: string }> };
  const points = new Map<string, number>();
  for (const o of body.observations ?? []) {
    const n = Number(o.value);
    if (o.value !== '.' && Number.isFinite(n)) points.set(o.date.slice(0, 7), n);
  }
  return yoy(points, FRED);
}

export function getInflation(): Promise<MarketResult<Inflation>> {
  return cached<Inflation>('cpi', BLS_V1, 'CPI inflation', async () => {
    try {
      return await fromBls();
    } catch (err) {
      const fredKey = process.env.FRED_API_KEY;
      if (!fredKey) throw err;
      return fromFred(fredKey);
    }
  });
}
