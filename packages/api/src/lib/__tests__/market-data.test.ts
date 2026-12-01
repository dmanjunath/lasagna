import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInflation, getInterestRates, resetMarketCache, setMarketFetcher } from '../market-data.js';
import { createMarketTools } from '../../agent/tools/market.js';

const CSV_HEADER = 'Date,"1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"';
const CSV_2026 = `${CSV_HEADER}\n11/25/2026,4.27,4.27,4.30,4.34,4.37,4.44,4.56,4.61,4.64,4.65,4.74,4.85,5.28,5.24\n11/27/2026,4.27,4.28,4.30,4.35,4.38,4.46,4.61,4.69,4.72,4.74,4.82,4.94,5.36,5.33\n`;
const CSV_2025 = `${CSV_HEADER}\n12/31/2025,4.10,4.10,4.12,4.15,4.17,4.20,4.25,4.30,4.33,4.40,4.50,4.60,5.00,5.05\n`;

function bls(points: Array<[string, string, string]>, status = 'REQUEST_SUCCEEDED') {
  return JSON.stringify({
    status,
    message: status === 'REQUEST_SUCCEEDED' ? [] : ['daily threshold reached'],
    Results: status === 'REQUEST_SUCCEEDED' ? { series: [{ seriesID: 'CUUR0000SA0', data: points.map(([year, period, value]) => ({ year, period, value })) }] } : undefined,
  });
}
// October 2025 is missing (the 2025 lapse in appropriations), so October 2026 has no year-ago value.
const BLS_OK = bls([
  ['2026', 'M10', '337.511'],
  ['2026', 'M09', '336.940'],
  ['2025', 'M10', '-'],
  ['2025', 'M09', '327.000'],
]);

type Route = (url: string) => { status?: number; body: string } | Error;
function fetcher(route: Route) {
  const fn = vi.fn(async (url: string) => {
    const r = route(url);
    if (r instanceof Error) throw r;
    return new Response(r.body, { status: r.status ?? 200 });
  });
  setMarketFetcher(fn as unknown as typeof fetch);
  return fn;
}

beforeEach(() => {
  resetMarketCache();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));
  delete process.env.BLS_API_KEY;
  delete process.env.FRED_API_KEY;
});
afterEach(() => {
  vi.useRealTimers();
  setMarketFetcher(null);
});

describe('getInterestRates', () => {
  it('reads the latest day of the Treasury par yield curve', async () => {
    fetcher(() => ({ body: CSV_2026 }));
    const r = await getInterestRates();
    expect(r).toMatchObject({ stale: false, asOf: '2026-11-27', yieldsPercent: { '3 month': 4.35, '2 year': 4.69, '10 year': 4.94, '30 year': 5.33 } });
    expect('source' in r && r.source).toContain('home.treasury.gov');
    expect('source' in r && r.source).toContain('2026');
  });

  it('falls back to last year early in January', async () => {
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    fetcher((url) => ({ body: url.includes('/2027/') ? `${CSV_HEADER}\n` : CSV_2025 }));
    expect(await getInterestRates()).toMatchObject({ stale: false, asOf: '2025-12-31', yieldsPercent: { '10 year': 4.6 } });
  });

  it('caches for a day, then refetches', async () => {
    const fn = fetcher(() => ({ body: CSV_2026 }));
    await getInterestRates();
    await getInterestRates();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-11-30T13:00:00Z'));
    await getInterestRates();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('serves the last good value as stale when a refetch fails', async () => {
    let fail = false;
    fetcher(() => (fail ? new Error('network down') : { body: CSV_2026 }));
    await getInterestRates();
    fail = true;
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    expect(await getInterestRates()).toMatchObject({ stale: true, asOf: '2026-11-27', yieldsPercent: { '10 year': 4.94 } });
  });

  it('returns unavailable, never throws, when nothing was ever fetched', async () => {
    fetcher(() => ({ status: 503, body: 'down' }));
    const r = await getInterestRates();
    expect(r).toMatchObject({ unavailable: true });
    expect('message' in r && r.message).toMatch(/could not/i);
  });
});

describe('getInflation', () => {
  it('computes CPI year over year from the latest month that has a year-ago value', async () => {
    fetcher(() => ({ body: BLS_OK }));
    const r = await getInflation();
    expect(r).toMatchObject({ stale: false, asOf: '2026-09', month: 'September 2026', cpiYoYPercent: 3.0, index: 336.94, yearAgoIndex: 327 });
    expect('source' in r && r.source).toBe('https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0');
  });

  it('is unavailable when BLS refuses the request (daily quota)', async () => {
    fetcher(() => ({ body: bls([], 'REQUEST_NOT_PROCESSED') }));
    expect(await getInflation()).toMatchObject({ unavailable: true });
  });

  it('uses the v2 API with BLS_API_KEY and keeps the key out of the source', async () => {
    process.env.BLS_API_KEY = 'test-key';
    const fn = fetcher(() => ({ body: BLS_OK }));
    const r = await getInflation();
    expect(fn.mock.calls[0]![0]).toContain('/v2/');
    expect(fn.mock.calls[0]![0]).toContain('registrationkey=test-key');
    expect(JSON.stringify(r)).not.toContain('test-key');
  });

  it('falls back to FRED when BLS fails and FRED_API_KEY is set', async () => {
    process.env.FRED_API_KEY = 'fred-key';
    fetcher((url) =>
      url.includes('api.bls.gov')
        ? new Error('bls down')
        : { body: JSON.stringify({ observations: [{ date: '2026-10-01', value: '337.511' }, { date: '2025-10-01', value: '.' }, { date: '2026-09-01', value: '336.940' }, { date: '2025-09-01', value: '327.000' }] }) },
    );
    const r = await getInflation();
    expect(r).toMatchObject({ stale: false, asOf: '2026-09', cpiYoYPercent: 3.0 });
    expect('source' in r && r.source).toContain('stlouisfed.org');
    expect(JSON.stringify(r)).not.toContain('fred-key');
  });
});

describe('createMarketTools', () => {
  it('exposes both read-only tools', async () => {
    fetcher(() => new Error('offline'));
    const tools = createMarketTools();
    expect(Object.keys(tools).sort()).toEqual(['get_inflation', 'get_interest_rates']);
    const out = await tools.get_inflation.execute!({}, { toolCallId: 't', messages: [] });
    expect(out).toMatchObject({ unavailable: true });
  });
});
