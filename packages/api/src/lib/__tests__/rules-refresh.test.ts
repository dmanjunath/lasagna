import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { FINANCIAL_RULES, financialRulesSchema, type FinancialRule, type FinancialRulesFile, type RuleInner } from '@lasagna/core/rules/index';
import { checkEntry, htmlToText, refreshRules, RULES_FILE_PATH, type Extractor, type ExtractedField, type FieldSpec } from '../rules-refresh.js';

// Everything here is offline: fetch and the extractor are fakes, and the rules
// file is a temp copy of the shipped one.

const TODAY = '2026-11-30';
const YEAR = 2027;
const RETIREMENT_URL = 'https://www.irs.gov/newsroom/401k-limit-increases-to-25000-for-2027-ira-limit-increases-to-7500';
const TAX_URL = 'https://www.irs.gov/newsroom/irs-releases-tax-inflation-adjustments-for-tax-year-2027';
const RETIREMENT_KEY = `irs-newsroom-${YEAR}-retirement-limits`;
const TAX_KEY = `irs-newsroom-${YEAR}-tax-inflation-adjustments`;

let filePath: string;
beforeEach(() => {
  filePath = join(mkdtempSync(join(tmpdir(), 'rules-refresh-')), 'financial-rules.json');
  writeFileSync(filePath, readFileSync(RULES_FILE_PATH, 'utf8'));
});

const page = (title: string, body: string) => `<html><head><title>${title} | Internal Revenue Service</title><script>var x = 1;</script></head><body><nav>menu</nav><main>${body}</main></body></html>`;

/** A fake fetch: newsroom search pages list the year's releases, every other page has some text. */
function fakeFetch(opts: { releases?: boolean; failSsa?: boolean } = {}): typeof fetch {
  const releases = opts.releases ?? true;
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const ok = (html: string) => new Response(html, { status: 200 });
    if (url.includes('site-index-search') || url.includes('news-releases-for-current-month')) {
      const links = releases
        ? `<a href="/newsroom/401k-limit-increases-to-24500-for-2026-ira-limit-increases-to-7500">401(k) limit increases to $24,500 for 2026</a>
           <a href="${RETIREMENT_URL.replace('https://www.irs.gov', '')}">401(k) limit increases to $25,000 for 2027</a>
           <a href="${TAX_URL}">IRS releases tax inflation adjustments for tax year 2027</a>`
        : `<a href="/newsroom/something-else">Something else</a>`;
      return ok(page('Search', links));
    }
    if (url === RETIREMENT_URL) return ok(page('401(k) limit increases to $25,000 for 2027', '<p>The limit is $25,000.</p>'));
    if (url === TAX_URL) return ok(page('IRS releases tax inflation adjustments for tax year 2027', '<p>Standard deduction &amp; brackets.</p>'));
    if (url.includes('ssa.gov')) return opts.failSsa ? new Response('down', { status: 503 }) : ok(page('Contribution and benefit base', '<table><tr><td>2027</td><td>$184,500</td></tr></table>'));
    if (url.includes('p915')) return ok(page('Publication 915', '<p>For use in preparing 2025 returns.</p>'));
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const BY = ['byFilingStatus', 'byCoverage', 'byEmploymentType'] as const;

/** The latest shipped entry of `id` before `year`, with its year. */
function prior(id: string, year = YEAR): { year: number; entry: FinancialRule } {
  const y = Object.keys(FINANCIAL_RULES.years).map(Number).filter((n) => n < year && FINANCIAL_RULES.years[String(n)]![id]).sort((a, b) => b - a)[0];
  if (y === undefined) throw new Error(`no prior entry ${id}`);
  return { year: y, entry: FINANCIAL_RULES.years[String(y)]![id]! };
}
/** The figure inside an entry, for a by* key (or the plain value, range or table). */
function innerOf(e: FinancialRule, byKey?: string): RuleInner | undefined {
  const by = BY.find((f) => e[f] !== undefined);
  return by ? (e[by] as Record<string, RuleInner | undefined>)[byKey!] : (e.value ?? e.range ?? e.table);
}

/** Answers every field with last year's figure scaled by `scale`, unless `override` says otherwise. */
function fakeExtractor(override: (f: FieldSpec, p: RuleInner) => Partial<ExtractedField> | null = () => null, scale = 1.02): Extractor {
  return async (req) =>
    req.fields.map((f) => {
      const p = innerOf(prior(f.id).entry, f.byKey)!;
      const base: ExtractedField = { field: f.field, stated: true, value: null, range: null, table: null };
      if (typeof p === 'number') base.value = Math.round(p * scale);
      else if (Array.isArray(p)) base.table = (p as Array<Record<string, number | null>>).map((e) => ({ ...e, ...(typeof e.upTo === 'number' ? { upTo: Math.round(e.upTo * scale) } : {}) }));
      else base.range = { from: Math.round(p.from * scale), to: Math.round(p.to * scale) };
      return { ...base, ...(override(f, p) ?? {}) };
    });
}

const read = (): FinancialRulesFile => financialRulesSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
const target = () => read().years[String(YEAR)] ?? {};
const entry = (res: Awaited<ReturnType<typeof refreshRules>>, id: string, byKey?: string) => res.entries.find((e) => e.id === id && e.byKey === byKey);
const run = (over: Partial<Parameters<typeof refreshRules>[0]> = {}) => refreshRules({ year: YEAR, today: TODAY, filePath, fetch: fakeFetch(), extractor: fakeExtractor(), ...over });

describe('refreshRules', () => {
  it('adds each rule its page states under the target year, and leaves the other years and planning as they were', async () => {
    const before = read();
    const res = await run();
    const after = read();

    expect(res.written).toBe(true);
    expect(after.updated).toBe(TODAY);
    for (const y of Object.keys(before.years)) expect(after.years[y]).toEqual(before.years[y]);
    expect(after.planning).toEqual(before.planning);

    const added = target();
    expect(Object.keys(added).length).toBeGreaterThan(10);
    expect(added['401k.elective_deferral']).toEqual({ ...prior('401k.elective_deferral').entry, value: Math.round(24500 * 1.02), source: RETIREMENT_KEY });
    expect(added['401k.catch_up_60_to_63']!.value).toBe(Math.round(11250 * 1.02));
    expect(entry(res, '401k.elective_deferral')!.status).toBe('added');
    // A new release gets a new source key with its title, url and today.
    expect(after.sources[RETIREMENT_KEY]).toEqual({ title: '401(k) limit increases to $25,000 for 2027', url: RETIREMENT_URL, retrieved: TODAY });
    // Tax figures come from the inflation release, by filing status, keys kept.
    expect(added['tax.standard_deduction']!.source).toBe(TAX_KEY);
    expect(Object.keys(added['tax.standard_deduction']!.byFilingStatus!)).toEqual(['single', 'married_joint', 'married_separate', 'head_of_household']);
    expect(entry(res, 'tax.standard_deduction', 'married_joint')!.status).toBe('added');
    // A fixed page with the same url reuses its key: only retrieved moves.
    expect(added['tax.ss_wage_base']!.source).toBe('ssa-wage-base');
    expect(after.sources['ssa-wage-base']).toEqual({ ...before.sources['ssa-wage-base'], retrieved: TODAY });
    expect(Object.keys(after.sources)).toEqual(Object.keys(after.sources).sort());
  });

  it('keeps years ascending and the target year in the prior years\' rule order, pretty-printed with a trailing newline', async () => {
    await run();
    const text = readFileSync(filePath, 'utf8');
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2) + '\n');
    const f = read();
    expect(Object.keys(f.years)).toEqual(['2025', '2026', '2027']);
    // The latest prior year's order first, then ids only in earlier years.
    const order = [...Object.keys(f.years['2026']!), ...Object.keys(f.years['2025']!).filter((id) => !f.years['2026']![id])];
    const ids = Object.keys(f.years['2027']!);
    expect(ids).toEqual(order.filter((id) => ids.includes(id)));
    expect(ids[0]).toBe('401k.elective_deferral');
    // Every source a rule names exists.
    for (const rs of [...Object.values(f.years), f.planning]) for (const r of Object.values(rs)) expect(f.sources[r.source], r.source).toBeDefined();
  });

  it('reuses an existing source key whose url is the release\'s, and picks a fresh key when the derived one is taken', async () => {
    const f = read();
    f.sources['my-release'] = { title: 'Mine', url: RETIREMENT_URL };
    f.sources[TAX_KEY] = { title: 'Another page', url: 'https://www.irs.gov/newsroom/another' };
    writeFileSync(filePath, JSON.stringify(f, null, 2) + '\n');
    await run();
    const after = read();
    expect(target()['401k.elective_deferral']!.source).toBe('my-release');
    expect(after.sources['my-release']).toEqual({ title: 'Mine', url: RETIREMENT_URL, retrieved: TODAY });
    expect(target()['tax.standard_deduction']!.source).toBe(`${TAX_KEY}-2`);
    expect(after.sources[TAX_KEY]).toEqual({ title: 'Another page', url: 'https://www.irs.gov/newsroom/another' });
    expect(after.sources[`${TAX_KEY}-2`]!.url).toBe(TAX_URL);
  });

  it('reports a rule the page does not state as not published yet, per filing status, and writes nothing for it', async () => {
    const res = await run({ extractor: fakeExtractor((f) => (f.id === 'tax.ltcg_0_ceiling' ? { stated: false, value: null } : null)) });
    expect(entry(res, 'tax.ltcg_0_ceiling', 'single')!.status).toBe('not_published');
    expect(entry(res, 'tax.ltcg_0_ceiling', 'head_of_household')!.status).toBe('not_published');
    expect(target()['tax.ltcg_0_ceiling']).toBeUndefined();
    expect(res.text).toMatch(/not published yet\s+tax\.ltcg_0_ceiling \(single\)/);
  });

  it('writes no partial map: when one filing status is not stated, the stated ones fail with the reason', async () => {
    const res = await run({ extractor: fakeExtractor((f) => (f.id === 'tax.ltcg_15_ceiling' && f.byKey === 'married_separate' ? { stated: false, value: null } : null)) });
    expect(entry(res, 'tax.ltcg_15_ceiling', 'married_separate')!.status).toBe('not_published');
    const single = entry(res, 'tax.ltcg_15_ceiling', 'single')!;
    expect(single.status).toBe('failed');
    expect(single.problems!.join(' ')).toMatch(/married_separate/);
    expect(target()['tax.ltcg_15_ceiling']).toBeUndefined();
  });

  it('reports every rule of a release that is not out yet as not published yet, and writes nothing when nothing changed', async () => {
    const before = readFileSync(filePath, 'utf8');
    const res = await run({
      fetch: fakeFetch({ releases: false }),
      extractor: fakeExtractor((f) => (f.id === 'tax.ss_wage_base' || f.id === 'tax.ss_taxation_thresholds' ? { stated: false, value: null, range: null } : null)),
    });
    expect(entry(res, '401k.elective_deferral')!.status).toBe('not_published');
    expect(entry(res, 'tax.standard_deduction', 'single')!.status).toBe('not_published');
    expect(res.sources.find((s) => s.name.includes('retirement'))!.url).toBeNull();
    expect(res.written).toBe(false);
    expect(readFileSync(filePath, 'utf8')).toBe(before);
  });

  it('does not write a rule more than 25% from last year, and reports its problem with the source', async () => {
    const res = await run({ extractor: fakeExtractor((f) => (f.id === 'ira.contribution_limit' ? { value: 75000 } : null)) });
    const e = entry(res, 'ira.contribution_limit')!;
    expect(e.status).toBe('failed');
    expect(e.problems!.join(' ')).toMatch(/25%/);
    expect(target()['ira.contribution_limit']).toBeUndefined();
    expect(res.markdown).toContain('ira.contribution_limit');
    expect(res.markdown).toContain(RETIREMENT_URL);
  });

  it('fails a rule whose shape differs from last year (a range for a value, a short bracket table), and the rest land', async () => {
    const res = await run({
      extractor: fakeExtractor((f, p) =>
        f.id === 'compensation.limit' ? { value: null, range: { from: 1, to: 2 } }
        : f.id === 'tax.ordinary_brackets' && f.byKey === 'single' ? { table: (p as Array<Record<string, number | null>>).slice(1) }
        : null),
    });
    expect(entry(res, 'compensation.limit')!.status).toBe('failed');
    expect(entry(res, 'tax.ordinary_brackets', 'single')!.status).toBe('failed');
    // One bad filing status keeps the whole map out.
    expect(entry(res, 'tax.ordinary_brackets', 'married_joint')!.status).toBe('failed');
    expect(entry(res, 'tax.ordinary_brackets', 'married_joint')!.problems!.join(' ')).toMatch(/single/);
    expect(target()['tax.ordinary_brackets']).toBeUndefined();
    expect(entry(res, 'tax.standard_deduction', 'single')!.status).toBe('added');
  });

  it('fails a rule answered as stated but with no figure', async () => {
    const res = await run({ extractor: fakeExtractor((f) => (f.id === 'tax.ss_taxation_thresholds' ? { range: null } : null)) });
    expect(entry(res, 'tax.ss_taxation_thresholds', 'single')!.status).toBe('failed');
    expect(entry(res, 'tax.ss_taxation_thresholds', 'single')!.problems!.join(' ')).toMatch(/no figure/);
    expect(entry(res, 'tax.ss_wage_base')!.status).toBe('added');
  });

  it('keeps 0 at 0 (married filing separately Roth phase-out)', async () => {
    const res = await run({ extractor: fakeExtractor((f) => (f.id === 'roth_ira.phase_out_start' && f.byKey === 'married_separate' ? { value: 10000 } : null)) });
    expect(entry(res, 'roth_ira.phase_out_start', 'married_separate')!.status).toBe('failed');
    expect(target()['roth_ira.phase_out_start']).toBeUndefined();
    expect(entry(res, 'ira.contribution_limit')!.status).toBe('added');
  });

  it('marks an existing target-year rule unchanged when equal, and replaces it (as a change, per key) when not', async () => {
    await run();
    const again = await run({ today: '2026-12-01' });
    expect(again.entries.filter((e) => e.status === 'added')).toEqual([]);
    expect(entry(again, '401k.elective_deferral')!.status).toBe('unchanged');
    expect(again.written).toBe(false);

    const third = await run({
      today: '2026-12-02',
      extractor: fakeExtractor((f) => (f.id === '401k.elective_deferral' ? { value: 25500 } : f.id === 'tax.standard_deduction' && f.byKey === 'single' ? { value: 15600 } : null)),
    });
    const e = entry(third, '401k.elective_deferral')!;
    expect(e.status).toBe('changed');
    expect(e.old).toBe('24,990');
    expect(e.new).toBe('25,500');
    expect(third.text).toContain('24,990 → 25,500');
    expect(entry(third, 'tax.standard_deduction', 'single')!.status).toBe('changed');
    expect(entry(third, 'tax.standard_deduction', 'married_joint')!.status).toBe('unchanged');
    expect(target()['401k.elective_deferral']!.value).toBe(25500);
    expect(target()['tax.standard_deduction']!.byFilingStatus!.single).toBe(15600);
    expect(read().updated).toBe('2026-12-02');
  });

  it('writes nothing on a dry run but still returns the summary', async () => {
    const before = readFileSync(filePath, 'utf8');
    const res = await run({ dryRun: true });
    expect(res.written).toBe(false);
    expect(res.entries.some((e) => e.status === 'added')).toBe(true);
    expect(readFileSync(filePath, 'utf8')).toBe(before);
    expect(res.markdown).toMatch(/dry run/i);
  });

  it('reports the rules of a page it could not read as failed, and the rest still land', async () => {
    const res = await run({ fetch: fakeFetch({ failSsa: true }) });
    const e = entry(res, 'tax.ss_wage_base')!;
    expect(e.status).toBe('failed');
    expect(e.problems!.join(' ')).toMatch(/503/);
    expect(entry(res, '401k.elective_deferral')!.status).toBe('added');
  });

  it('skips rules whose sources rarely change, with the reason, per by* key', async () => {
    const res = await run();
    for (const id of ['rmd.uniform_lifetime', 'rmd.start_age', 'hsa.catch_up', 'sep_ira.contribution_rate']) {
      const e = entry(res, id)!;
      expect(e.status, id).toBe('skipped');
      expect(e.reason).toBeTruthy();
    }
    expect(entry(res, 'hsa.contribution_limit', 'family')!.status).toBe('skipped');
    // Timeless planning rules are not year-dependent: not in the report at all.
    expect(res.entries.some((e) => e.id.startsWith('planning.'))).toBe(false);
  });

  it('refuses to write a file that names a source key it does not have', async () => {
    const f = read();
    f.years['2025']!['tax.ss_wage_base']!.source = 'missing-source';
    writeFileSync(filePath, JSON.stringify(f, null, 2) + '\n');
    const before = readFileSync(filePath, 'utf8');
    await expect(run()).rejects.toThrow(/missing-source/);
    expect(readFileSync(filePath, 'utf8')).toBe(before);
  });

  it('sends the page text, not the raw HTML, to the extractor', async () => {
    let text = '';
    const ex: Extractor = async (req) => {
      if (req.url === RETIREMENT_URL) text = req.text;
      return [];
    };
    await run({ extractor: ex, dryRun: true });
    expect(text).toContain('The limit is $25,000.');
    expect(text).not.toContain('<p>');
    expect(text).not.toContain('var x');
  });

  it('asks for one field per by* key, saying which', async () => {
    let fields: FieldSpec[] = [];
    const ex: Extractor = async (req) => {
      if (req.url === TAX_URL) fields = req.fields;
      return [];
    };
    await run({ extractor: ex, dryRun: true });
    const sd = fields.filter((f) => f.id === 'tax.standard_deduction');
    expect(sd.map((f) => f.byKey)).toEqual(['single', 'married_joint', 'married_separate', 'head_of_household']);
    expect(sd[1]!.description).toMatch(/married filing jointly/);
    const brackets = fields.find((f) => f.id === 'tax.ordinary_brackets')!;
    expect(brackets).toMatchObject({ shape: 'table', tableKeys: ['rate', 'upTo'], tableLength: 7 });
  });
});

describe('checkEntry', () => {
  const { year: py, entry: p } = prior('tax.ordinary_brackets');
  const withSingle = (table: unknown[]): FinancialRule => ({ ...p, byFilingStatus: { ...p.byFilingStatus, single: table as RuleInner } });
  const single = () => (p.byFilingStatus!.single as Array<{ rate: number; upTo: number | null }>).map((e) => ({ ...e }));

  it('passes last year\'s entry moved forward', () => {
    expect(checkEntry('tax.ordinary_brackets', p, p, py)).toEqual([]);
  });
  it('fails brackets out of order or with a bounded top band', () => {
    const t = single();
    [t[1]!.upTo, t[2]!.upTo] = [t[2]!.upTo, t[1]!.upTo];
    expect(checkEntry('tax.ordinary_brackets', withSingle(t), p, py).join(' ')).toMatch(/ascending/);
    expect(checkEntry('tax.ordinary_brackets', withSingle(single().map((e) => ({ ...e, upTo: e.upTo ?? 700000 }))), p, py).join(' ')).toMatch(/upTo null/);
  });
  it('fails a by* map whose keys differ from last year', () => {
    const { head_of_household: _, ...rest } = p.byFilingStatus!;
    expect(checkEntry('tax.ordinary_brackets', { ...p, byFilingStatus: rest }, p, py).join(' ')).toMatch(/shape/);
  });
  it('fails a different value kind (byFilingStatus for a value)', () => {
    const { entry: c, year } = prior('ira.contribution_limit');
    const { value: _, ...rest } = c;
    expect(checkEntry('ira.contribution_limit', { ...rest, byFilingStatus: { single: 7500 } }, c, year).join(' ')).toMatch(/shape/);
  });
  it('fails a negative catch-up', () => {
    const { entry: c, year } = prior('ira.catch_up');
    expect(checkEntry('ira.catch_up', { ...c, value: -5 }, { ...c, value: 0 }, year).join(' ')).toMatch(/catch-up/);
  });
  it('fails RMD divisors that do not descend by age', () => {
    const { entry: r, year } = prior('rmd.uniform_lifetime');
    const t = (r.table as Array<{ age: number; divisor: number }>).map((e) => ({ ...e }));
    [t[0]!.divisor, t[1]!.divisor] = [t[1]!.divisor, t[0]!.divisor];
    expect(checkEntry('rmd.uniform_lifetime', { ...r, table: t }, r, year).join(' ')).toMatch(/descend/);
  });
  it('fails a range with from above to', () => {
    const { entry: r, year } = prior('tax.ss_taxation_thresholds');
    const next = { ...r, byFilingStatus: { ...r.byFilingStatus, single: { from: 34000, to: 30000 } } };
    expect(checkEntry('tax.ss_taxation_thresholds', next, r, year).join(' ')).toMatch(/from is above to/);
  });
  it('fails an HSA family limit below the self-only limit', () => {
    const { entry: h, year } = prior('hsa.contribution_limit');
    expect(checkEntry('hsa.contribution_limit', { ...h, byCoverage: { self: 4400, family: 4000 } }, { ...h, byCoverage: { self: 4400, family: 4400 } }, year).join(' ')).toMatch(/family/);
    expect(checkEntry('hsa.contribution_limit', h, h, year)).toEqual([]);
  });
  it('fails an entry the zod schema rejects', () => {
    const { entry: c, year } = prior('ira.contribution_limit');
    expect(checkEntry('ira.contribution_limit', { ...c, source: 'Not A Key' }, c, year).length).toBeGreaterThan(0);
  });
});

describe('htmlToText', () => {
  it('strips tags, scripts and entities, prefers <main>, and caps the length', () => {
    const t = htmlToText(page('T', '<h1>Limits</h1><p>$7,500&nbsp;for 2027 &amp; more&#36;</p>'), 1000);
    expect(t).toContain('Limits');
    expect(t).toContain('$7,500 for 2027 & more$');
    expect(t).not.toContain('menu');
    expect(htmlToText(page('T', 'x'.repeat(5000)), 100).length).toBeLessThanOrEqual(100);
  });
});

it('the test never touched the shipped rules file', () => {
  expect(existsSync(RULES_FILE_PATH)).toBe(true);
  expect(financialRulesSchema.parse(JSON.parse(readFileSync(RULES_FILE_PATH, 'utf8'))).years[String(YEAR)]).toBeUndefined();
});
