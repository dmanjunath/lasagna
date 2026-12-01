/**
 * The yearly rules refresh: a pure FILE updater, no database.
 *
 * For a target year (default next calendar year) it reads the official pages
 * that publish the year-dependent figures in packages/core/src/rules/
 * financial-rules.json, has an extractor (a model) read the figures off the
 * page text, checks each rule against its latest earlier year, and writes the
 * rules that pass under years["<target year>"]. Other years and the timeless
 * planning rules are never edited. A rule already in the target year whose
 * figures differ is replaced and reported as a change.
 *
 * A rule held by filing status, coverage or employment type (a by* map) is
 * asked for one key at a time but written whole: one key that fails or is not
 * stated keeps the whole rule out, so no year ever holds a partial map.
 *
 * Run by scripts/rules-refresh.ts, locally or from this repo's
 * .github/workflows/rules-refresh.yml, which opens a PR with the summary this
 * returns.
 *
 * Sources (HTML only: PDFs are out of scope, see SKIPPED):
 *  - Retirement plan limits: the IRS newsroom release for the year, found by
 *    searching the newsroom (it usually appears in early November).
 *  - Tax figures: the IRS newsroom release on the year's inflation adjustments
 *    (usually October).
 *  - Social Security wage base: SSA's contribution and benefit base page.
 *  - Social Security benefit taxation thresholds: IRS Publication 915, written
 *    only when the page says it covers the target year (they are fixed in
 *    statute and the publication for a year appears after it ends).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { financialRuleSchema, financialRulesSchema, VALUE_FIELDS, type FinancialRule, type FinancialRulesFile, type RuleInner } from '@lasagna/core/rules/index';

export const RULES_FILE_PATH = fileURLToPath(new URL('../../../core/src/rules/financial-rules.json', import.meta.url));

// ── What is refreshed, and from where ───────────────────────────────────────

type SourceId = 'irs-retirement' | 'irs-tax' | 'ssa-wage-base' | 'irs-p915';

/** Per rule id: the page it is read from and what the figure is, for the extractor. */
const REFRESHED: Record<string, { source: SourceId; describe: string }> = {
  '401k.elective_deferral': { source: 'irs-retirement', describe: 'Employee elective deferral limit for 401(k), 403(b) and governmental 457(b) plans (section 402(g))' },
  '401k.catch_up': { source: 'irs-retirement', describe: 'Catch-up contribution limit for participants in 401(k), 403(b) and governmental 457(b) plans' },
  '401k.catch_up_60_to_63': { source: 'irs-retirement', describe: 'Higher catch-up contribution limit for participants aged 60, 61, 62 and 63 in 401(k), 403(b) and governmental 457(b) plans (SECURE 2.0)' },
  'ira.contribution_limit': { source: 'irs-retirement', describe: 'Annual IRA contribution limit (traditional and Roth IRAs together)' },
  'ira.catch_up': { source: 'irs-retirement', describe: 'IRA catch-up contribution limit' },
  'annual_additions.limit': { source: 'irs-retirement', describe: 'Defined contribution plan annual additions limit (section 415(c))' },
  'compensation.limit': { source: 'irs-retirement', describe: 'Annual compensation limit (section 401(a)(17))' },
  'sep_ira.contribution_limit': { source: 'irs-retirement', describe: 'Maximum SEP IRA contribution, which is the defined contribution annual additions limit (section 415(c))' },
  'solo_401k.employee_deferral': { source: 'irs-retirement', describe: 'Employee elective deferral limit for 401(k) plans (section 402(g)), which is also the solo 401(k) employee deferral limit' },
  'solo_401k.total_limit': { source: 'irs-retirement', describe: 'Defined contribution annual additions limit (section 415(c)), which is the solo 401(k) total limit before catch-up' },
  'solo_401k.catch_up': { source: 'irs-retirement', describe: '401(k) catch-up contribution limit' },
  'roth_ira.phase_out_start': { source: 'irs-retirement', describe: 'Lower end of the income phase-out range for Roth IRA contributions (modified AGI). Single and head of household share one range. Married filing separately (lived with spouse) starts at 0' },
  'tax.standard_deduction': { source: 'irs-tax', describe: 'Standard deduction' },
  'tax.ordinary_brackets': { source: 'irs-tax', describe: 'Federal income tax brackets: one entry per marginal rate, ascending. rate is a fraction (0.1 for 10%), upTo is the top of the taxable income band in dollars, and the top rate has upTo null' },
  'tax.ltcg_0_ceiling': { source: 'irs-tax', describe: 'Maximum taxable income for the 0% long-term capital gains rate' },
  'tax.ltcg_15_ceiling': { source: 'irs-tax', describe: 'Maximum taxable income for the 15% long-term capital gains rate' },
  'tax.ss_wage_base': { source: 'ssa-wage-base', describe: 'Social Security contribution and benefit base (maximum earnings subject to Social Security tax)' },
  'tax.ss_taxation_thresholds': { source: 'irs-p915', describe: 'Social Security benefit taxation base amounts: from is the base amount above which up to 50% of benefits are taxable, to is the amount above which up to 85% are taxable. Married filing separately and lived with spouse: 0 and 0' },
};

/**
 * Year-dependent rules NOT refreshed, and why. Each is reported as skipped so
 * the summary shows it was not forgotten. A year rule id that is in neither
 * table is reported as skipped too ("no source configured").
 */
const SKIPPED: Record<string, string> = {
  'hsa.contribution_limit': 'published only in an IRS revenue procedure PDF (PDFs are out of scope). Add the rule by hand from the Rev. Proc.',
  'hsa.catch_up': 'fixed in statute ($1,000), not adjusted for inflation',
  'sep_ira.contribution_rate': 'fixed in statute (25%)',
  'solo_401k.employer_rate': 'fixed in statute (25%)',
  'rmd.start_age': 'set by statute (SECURE 2.0), changes only with a new law',
  'rmd.start_age_born_1960_or_later': 'set by statute (SECURE 2.0), changes only with a new law',
  'rmd.uniform_lifetime': 'IRS life expectancy table, last replaced for 2022, changes only by regulation',
};

const IRS = 'https://www.irs.gov';
const irsSearch = (q: string) => `${IRS}/site-index-search?search=${encodeURIComponent(q)}`;
const IRS_CURRENT_MONTH = `${IRS}/newsroom/news-releases-for-current-month`;

interface SourceDef {
  name: string;
  /** Fixed page, or a search for the year's newsroom release. */
  url?: string;
  find?: { listings: (year: number) => string[]; match: (hrefAndText: string, year: number) => boolean };
}

const SOURCES: Record<SourceId, SourceDef> = {
  'irs-retirement': {
    name: 'IRS retirement plan limits',
    find: {
      listings: (y) => [irsSearch(`401(k) limit ${y}`), IRS_CURRENT_MONTH],
      match: (s, y) => s.includes(String(y)) && /401\(?k\)?/i.test(s) && /limit/i.test(s),
    },
  },
  'irs-tax': {
    name: 'IRS tax inflation adjustments',
    find: {
      listings: (y) => [irsSearch(`tax inflation adjustments for tax year ${y}`), IRS_CURRENT_MONTH],
      match: (s, y) => s.includes(String(y)) && /inflation[- ]adjustments/i.test(s),
    },
  },
  'ssa-wage-base': { name: 'SSA contribution and benefit base', url: 'https://www.ssa.gov/oact/cola/cbb.html' },
  'irs-p915': { name: 'IRS Publication 915', url: `${IRS}/publications/p915` },
};

// ── Extraction ──────────────────────────────────────────────────────────────

/** One figure the extractor is asked for: a rule, or one by* key of it (`id` and `byKey` are not sent to the model). */
export interface FieldSpec {
  field: string;
  id: string;
  byKey?: string;
  description: string;
  shape: 'value' | 'range' | 'table';
  tableKeys?: string[];
  tableLength?: number;
}

export interface ExtractRequest {
  year: number;
  url: string;
  title: string;
  text: string;
  fields: FieldSpec[];
}

export const extractionSchema = z.object({
  values: z.array(
    z.object({
      field: z.string(),
      stated: z.boolean(),
      value: z.number().nullable(),
      range: z.object({ from: z.number(), to: z.number() }).nullable(),
      table: z.array(z.record(z.string(), z.number().nullable())).nullable(),
    }),
  ),
});
export type ExtractedField = z.infer<typeof extractionSchema>['values'][number];

/** Reads the figures off one page. Injectable: tests pass a fake. */
export type Extractor = (req: ExtractRequest) => Promise<ExtractedField[]>;

export function extractionPrompt(req: ExtractRequest): { system: string; prompt: string } {
  const system = [
    'You read one official US government web page and report figures exactly as the page states them.',
    `Report only figures the page states for ${req.year}. Never estimate, compute, or carry a figure from another year.`,
    'If the page does not state a figure for that year, answer stated false and leave value, range and table null.',
    'Give dollar amounts as plain numbers (24500, not "$24,500"). Answer every field once, by its field id.',
  ].join('\n');
  const fields = req.fields
    .map((f) => {
      const shape =
        f.shape === 'value' ? 'answer in value (one number)'
        : f.shape === 'range' ? 'answer in range ({ from, to })'
        : `answer in table: ${f.tableLength} entries, each with exactly the keys ${f.tableKeys!.join(', ')}`;
      return `- ${f.field}: ${f.description}. ${shape}`;
    })
    .join('\n');
  const prompt = `Year: ${req.year}\nPage: ${req.title} (${req.url})\n\nFields:\n${fields}\n\nPage text:\n"""\n${req.text}\n"""`;
  return { system, prompt };
}

/** Public data: no tenant is logged and nothing is aliased. */
const NO_TENANT = {
  // llm.ts types tenantId as a string, but its usage log takes null: null logs the call with no tenant.
  tenantId: null as unknown as string,
  source: 'rules-refresh' as const,
  descrubOutput: false,
  aliasMap: { forward: new Map<string, string>(), reverse: new Map<string, string>() },
  // The CI workflow runs this with no database: count the spend, write no activity row.
  logUsage: !!process.env.DATABASE_URL,
};

/** OpenRouter's fast tier, through lib/llm.ts. Imported lazily so the refresh itself never loads the model stack. */
export function openRouterExtractor(): Extractor {
  return async (req) => {
    const [{ llmGenerateObject }, { getModel }] = await Promise.all([import('./llm.js'), import('../agent/index.js')]);
    const { system, prompt } = extractionPrompt(req);
    const { object } = await llmGenerateObject(NO_TENANT, { model: getModel('fast'), schema: extractionSchema, system, prompt, temperature: 0 });
    return object.values;
  };
}

/** Development only: the developer's Claude Code CLI, through lib/llm.ts. */
export function claudeCliExtractor(): Extractor {
  return async (req) => {
    const { llmClaudeCli } = await import('./llm.js');
    const { system, prompt } = extractionPrompt(req);
    const res = await llmClaudeCli(NO_TENANT, { prompt, system, jsonSchema: z.toJSONSchema(extractionSchema), timeoutMs: 10 * 60 * 1000 });
    return extractionSchema.parse(res.structured).values;
  };
}

// ── Pages ───────────────────────────────────────────────────────────────────

const TEXT_CAP = 60_000;
const FETCH_TIMEOUT_MS = 30_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: '-', mdash: '-', hellip: '...' };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The readable text of a page: its <main> (or <article>, or <body>) without tags, scripts or styles, capped. */
export function htmlToText(html: string, cap: number = TEXT_CAP): string {
  const part = /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<article\b[\s\S]*?<\/article>/i.exec(html)?.[0] ?? /<body\b[\s\S]*?<\/body>/i.exec(html)?.[0] ?? html;
  const text = decodeEntities(
    part
      .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/?(p|div|br|li|tr|h[1-6]|table|ul|ol|section)\b[^>]*>/gi, '\n')
      .replace(/<\/t[dh]>/gi, ' | ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n[\s|]*\n*/g, '\n')
    .trim();
  return text.slice(0, cap);
}

function pageTitle(html: string): string | null {
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  return t ? decodeEntities(t).replace(/\s*\|\s*Internal Revenue Service\s*$/i, '').replace(/\s+/g, ' ').trim() || null : null;
}

async function fetchHtml(fetchFn: typeof fetch, url: string): Promise<string> {
  const res = await fetchFn(url, { headers: { 'User-Agent': 'lasagna-rules-refresh', Accept: 'text/html' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** The first newsroom link on the listing pages that matches. Null when the year's release is not out yet. */
async function findRelease(fetchFn: typeof fetch, def: NonNullable<SourceDef['find']>, year: number): Promise<string | null> {
  const errors: string[] = [];
  for (const listing of def.listings(year)) {
    let html: string;
    try {
      html = await fetchHtml(fetchFn, listing);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = new URL(decodeEntities(m[1]!), listing);
      if (!href.pathname.startsWith('/newsroom/')) continue;
      if (def.match(`${href.pathname} ${decodeEntities(m[2]!.replace(/<[^>]+>/g, ' '))}`, year)) return href.toString();
    }
  }
  // Every listing failed: that is an error, not "not published yet".
  if (errors.length === def.listings(year).length) throw new Error(errors.join('; '));
  return null;
}

// ── Entries ─────────────────────────────────────────────────────────────────

type ValueField = (typeof VALUE_FIELDS)[number];
type InnerKind = 'value' | 'range' | 'table';
const BY_FIELDS = ['byFilingStatus', 'byCoverage', 'byEmploymentType'] as const;
const isBy = (f: ValueField): f is (typeof BY_FIELDS)[number] => (BY_FIELDS as readonly string[]).includes(f);

const valueFields = (e: FinancialRule): ValueField[] => VALUE_FIELDS.filter((f) => e[f] !== undefined);
const valueField = (e: FinancialRule): ValueField => valueFields(e)[0]!;
const innerKind = (v: unknown): InnerKind => (typeof v === 'number' ? 'value' : Array.isArray(v) ? 'table' : 'range');

/** The by* keys of an entry, or [undefined] for a plain value, range or table. */
function unitKeys(e: FinancialRule): Array<string | undefined> {
  const f = valueField(e);
  return isBy(f) ? Object.keys(e[f]!) : [undefined];
}

/** The figure for one by* key, or the plain figure. */
function innerAt(e: FinancialRule, byKey: string | undefined): RuleInner | undefined {
  const f = valueField(e);
  if (!f) return undefined;
  return isBy(f) ? (e[f] as Record<string, RuleInner | undefined>)[byKey!] : (e[f] as RuleInner);
}

// ── Checks ──────────────────────────────────────────────────────────────────

const MAX_CHANGE = 0.25;

/** Every number within ±25% of last year's (0 stays 0), and the same nulls and keys. */
function compareNumbers(prev: unknown, next: unknown, path: string, prevYear: number, out: string[]): void {
  if (typeof prev === 'number') {
    if (typeof next !== 'number' || !Number.isFinite(next)) return void out.push(`${path}: expected a number, got ${JSON.stringify(next)}`);
    if (prev === 0 ? next !== 0 : Math.abs(next - prev) > MAX_CHANGE * Math.abs(prev)) out.push(`${path}: ${next} is more than 25% from ${prevYear}'s ${prev}`);
    return;
  }
  if (prev === null) {
    if (next !== null) out.push(`${path}: expected null, got ${JSON.stringify(next)}`);
    return;
  }
  if (Array.isArray(prev)) {
    if (!Array.isArray(next) || next.length !== prev.length) return void out.push(`${path}: expected ${prev.length} entries like ${prevYear}, got ${Array.isArray(next) ? next.length : JSON.stringify(next)}`);
    prev.forEach((p, i) => compareNumbers(p, next[i], `${path}[${i}]`, prevYear, out));
    return;
  }
  if (typeof prev === 'object') {
    if (typeof next !== 'object' || next === null || Array.isArray(next)) return void out.push(`${path}: expected an object`);
    const pk = Object.keys(prev).sort().join(',');
    const nk = Object.keys(next).sort().join(',');
    if (pk !== nk) return void out.push(`${path}: expected keys ${pk}, got ${nk}`);
    for (const k of Object.keys(prev)) compareNumbers((prev as Record<string, unknown>)[k], (next as Record<string, unknown>)[k], `${path}.${k}`, prevYear, out);
  }
}

function tableOrder(table: Array<Record<string, unknown>>, path: string, out: string[]): void {
  const col = (k: string) => table.map((e) => e[k]);
  if (table.every((e) => 'rate' in e && 'upTo' in e)) {
    const rates = col('rate') as number[];
    const ups = col('upTo') as Array<number | null>;
    if (rates.some((r, i) => i > 0 && !(r > rates[i - 1]!))) out.push(`${path}: brackets: rates are not ascending`);
    if (ups.at(-1) !== null) out.push(`${path}: brackets: the top band must have upTo null`);
    const bounded = ups.slice(0, -1);
    if (bounded.some((u) => u === null)) out.push(`${path}: brackets: only the top band may have upTo null`);
    else if ((bounded as number[]).some((u, i) => i > 0 && !(u > (bounded[i - 1] as number)))) out.push(`${path}: brackets: upTo is not ascending`);
  }
  if (table.every((e) => 'age' in e && 'divisor' in e)) {
    const ages = col('age') as number[];
    const divs = col('divisor') as number[];
    if (ages.some((a, i) => i > 0 && !(a > ages[i - 1]!))) out.push(`${path}: RMD table: ages are not ascending`);
    if (divs.some((d, i) => i > 0 && !(d <= divs[i - 1]!))) out.push(`${path}: RMD table: divisors do not descend by age`);
  }
}

const numbersIn = (v: unknown): number[] =>
  typeof v === 'number' ? [v] : Array.isArray(v) ? v.flatMap(numbersIn) : v && typeof v === 'object' ? Object.values(v).flatMap(numbersIn) : [];

/** The problems of a new entry against its prior one: for the whole entry, and per by* key ('' for a plain figure). */
function checkParts(id: string, next: FinancialRule, prev: FinancialRule, prevYear: number): { all: string[]; keys: Map<string, string[]> } {
  const all: string[] = [];
  const keys = new Map<string, string[]>();
  const parsed = financialRuleSchema.safeParse(next);
  if (!parsed.success) all.push(...parsed.error.issues.map((i) => `schema: ${i.path.join('.') || 'entry'}: ${i.message}`));
  const field = valueField(prev);
  const nf = valueFields(next);
  if (nf.length !== 1 || nf[0] !== field) return { all: [...all, `shape: expected ${field} like ${prevYear}`], keys };
  if (isBy(field)) {
    const pk = Object.keys(prev[field]!).sort().join(', ');
    const nk = Object.keys(next[field]!).sort().join(', ');
    if (pk !== nk) return { all: [...all, `shape: expected ${field} with ${pk} like ${prevYear}, got ${nk}`], keys };
  }
  for (const k of unitKeys(prev)) {
    const out: string[] = [];
    const p = innerAt(prev, k);
    const n = innerAt(next, k);
    const path = k ?? field;
    if (n === undefined || n === null) out.push(`${path}: no figure given`);
    else if (innerKind(n) !== innerKind(p)) out.push(`shape: ${path}: expected a ${innerKind(p)} like ${prevYear}`);
    else {
      compareNumbers(p, n, path, prevYear, out);
      if (Array.isArray(n)) tableOrder(n as Array<Record<string, unknown>>, path, out);
      if (innerKind(n) === 'range' && (n as { from: number; to: number }).from > (n as { from: number; to: number }).to) out.push(`${path}: range: from is above to`);
      if (/\.catch_up(_|$)/.test(id) && numbersIn(n).some((x) => x < 0)) out.push(`${path}: catch-up: below 0`);
    }
    keys.set(k ?? '', out);
  }
  // An HSA family limit is at least the self-only one.
  const cov = next.byCoverage;
  if (id === 'hsa.contribution_limit' && typeof cov?.self === 'number' && typeof cov.family === 'number' && cov.family < cov.self) {
    const p = `HSA family limit ${cov.family} is below the self-only limit ${cov.self}`;
    for (const k of ['self', 'family']) keys.set(k, [...(keys.get(k) ?? []), p]);
  }
  return { all, keys };
}

/** The problems with a new entry, checked against the latest earlier year's entry of the same id. Empty means it passes. */
export function checkEntry(id: string, next: FinancialRule, prev: FinancialRule, prevYear: number): string[] {
  const { all, keys } = checkParts(id, next, prev, prevYear);
  return [...all, ...[...keys.values()].flat()];
}

// ── The run ─────────────────────────────────────────────────────────────────

export type EntryStatus = 'added' | 'changed' | 'unchanged' | 'failed' | 'not_published' | 'skipped';

export interface RuleEntry {
  status: EntryStatus;
  id: string;
  /** The by* key (filing status, coverage, employment type) when the rule is a map. */
  byKey?: string;
  label: string;
  /** The figure written (added, changed, unchanged) or rejected (failed), formatted. */
  new?: string;
  /** changed: the figure it replaced. */
  old?: string;
  problems?: string[];
  reason?: string;
  sourceUrl?: string;
}

export interface SourceReport {
  name: string;
  url: string | null;
  note?: string;
}

export interface RefreshResult {
  year: number;
  today: string;
  dryRun: boolean;
  /** True when financial-rules.json was rewritten. */
  written: boolean;
  entries: RuleEntry[];
  sources: SourceReport[];
  text: string;
  markdown: string;
}

export interface RefreshOptions {
  extractor: Extractor;
  /** Default: next calendar year. */
  year?: number;
  dryRun?: boolean;
  /** Default: the shipped file in packages/core. */
  filePath?: string;
  fetch?: typeof fetch;
  /** YYYY-MM-DD. Default: today, local time. */
  today?: string;
}

const labelOf = (id: string, byKey?: string) => (byKey ? `${id} (${byKey})` : id);

const BY_TEXT: Record<string, string> = {
  single: 'filing status single', married_joint: 'married filing jointly', married_separate: 'married filing separately', head_of_household: 'head of household',
  self: 'self-only coverage', family: 'family coverage',
  default: 'by default', employed: 'employees', self_employed: 'the self-employed', '1099': '1099 contractors', retired: 'retirees', none: 'no employment',
};

/** The by* key and ages in words, for the extractor. */
function qualifierText(e: FinancialRule, byKey: string | undefined): string {
  const q: string[] = [];
  if (byKey) q.push(BY_TEXT[byKey] ?? byKey);
  if (e.ageMin !== undefined && e.ageMax !== undefined) q.push(`ages ${e.ageMin} to ${e.ageMax}`);
  else if (e.ageMin !== undefined) q.push(`age ${e.ageMin} and over`);
  return q.join(', ');
}

const fmtNum = (n: unknown) => (typeof n === 'number' ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : n === null ? 'none' : JSON.stringify(n));
function fmtInner(v: RuleInner | undefined): string {
  if (v === undefined) return 'none';
  if (Array.isArray(v)) {
    const keys = Object.keys(v[0] ?? {});
    return `${keys.join('/')}: ${v.map((e) => keys.map((k) => fmtNum(e[k])).join('/')).join(', ')}`;
  }
  if (typeof v === 'object') return `${fmtNum(v.from)} to ${fmtNum(v.to)}`;
  return fmtNum(v);
}

function localYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface Prior { id: string; year: number; entry: FinancialRule }

/**
 * The latest entry before `year` of every year rule, in order: the latest
 * prior year's ids first, then ids only in earlier years. Planning rules are
 * timeless and are left out.
 */
function priorEntries(file: FinancialRulesFile, year: number): Prior[] {
  const out = new Map<string, Prior>();
  const years = Object.keys(file.years).map(Number).filter((y) => y < year).sort((a, b) => b - a);
  for (const y of years) for (const [id, entry] of Object.entries(file.years[String(y)]!)) if (!out.has(id)) out.set(id, { id, year: y, entry });
  return [...out.values()];
}

/** The answer's figure: the prior kind when given, else whatever it carries (so a wrong shape is caught by the checks, not hidden). */
function answerInner(ans: ExtractedField, kind: InnerKind): RuleInner | undefined {
  const v = ans[kind] ?? ans.value ?? ans.range ?? ans.table;
  return v === null ? undefined : (v as RuleInner);
}

/** The prior entry with the new figures and source key. Keys keep their order. */
function nextEntry(prev: FinancialRule, inners: Map<string | undefined, RuleInner | undefined>, sourceKey: string): FinancialRule {
  const field = valueField(prev);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(prev)) {
    if (k === field) {
      if (isBy(field)) out[k] = Object.fromEntries(Object.keys(v as object).map((bk) => [bk, inners.get(bk)]));
      else {
        const n = inners.get(undefined);
        // A plain figure goes under the field of its own kind, so a range for a value fails the shape check.
        if (n !== undefined) out[innerKind(n)] = n;
      }
    } else out[k] = k === 'source' ? sourceKey : v;
  }
  return out as FinancialRule;
}

/** The source key a page's rules name: an existing key with this url, else a new key derived from the release. */
const SOURCE_KEYS: Record<SourceId, (year: number) => string> = {
  'irs-retirement': (y) => `irs-newsroom-${y}-retirement-limits`,
  'irs-tax': (y) => `irs-newsroom-${y}-tax-inflation-adjustments`,
  'ssa-wage-base': () => 'ssa-wage-base',
  'irs-p915': () => 'irs-pub-915',
};
function sourceKeyFor(sources: FinancialRulesFile['sources'], sid: SourceId, url: string, year: number): string {
  const same = Object.entries(sources).find(([, s]) => s.url === url)?.[0];
  if (same) return same;
  const base = SOURCE_KEYS[sid](year);
  let k = base;
  for (let i = 2; sources[k]; i++) k = `${base}-${i}`;
  return k;
}

/** Throws when a rule names a source key the file does not have. */
function checkSourceRefs(file: FinancialRulesFile): void {
  const missing = new Set<string>();
  for (const rules of [...Object.values(file.years), file.planning]) for (const r of Object.values(rules)) if (!file.sources[r.source]) missing.add(r.source);
  if (missing.size) throw new Error(`refusing to write financial-rules.json: rules name source keys it does not have: ${[...missing].join(', ')}`);
}

export async function refreshRules(opts: RefreshOptions): Promise<RefreshResult> {
  const year = opts.year ?? new Date().getFullYear() + 1;
  const today = opts.today ?? localYmd(new Date());
  const filePath = opts.filePath ?? RULES_FILE_PATH;
  const fetchFn = opts.fetch ?? fetch;
  const dryRun = opts.dryRun ?? false;

  const file = financialRulesSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
  const entries: RuleEntry[] = [];
  const sources: SourceReport[] = [];
  const priors = priorEntries(file, year);
  const each = (p: Prior, e: Omit<RuleEntry, 'id' | 'byKey' | 'label'>, inner?: (k: string | undefined) => Partial<RuleEntry>) =>
    unitKeys(p.entry).forEach((k) => entries.push({ id: p.id, ...(k ? { byKey: k } : {}), label: labelOf(p.id, k), ...e, ...inner?.(k) }));

  const bySource = new Map<SourceId, Prior[]>();
  for (const p of priors) {
    const how = REFRESHED[p.id];
    if (!how) {
      each(p, { status: 'skipped', reason: SKIPPED[p.id] ?? 'no source configured for this rule' });
      continue;
    }
    bySource.set(how.source, [...(bySource.get(how.source) ?? []), p]);
  }

  const candidates: Array<{ prior: Prior; next: FinancialRule; url: string; sourceKey: string; source: { title: string; url: string } }> = [];
  for (const [sid, prevs] of bySource) {
    const def = SOURCES[sid];
    const fail = (problem: string, url?: string) => prevs.forEach((p) => each(p, { status: 'failed', problems: [problem], sourceUrl: url }));
    let url: string | null = def.url ?? null;
    let html: string;
    try {
      if (def.find) url = await findRelease(fetchFn, def.find, year);
      if (!url) {
        sources.push({ name: def.name, url: null, note: `no ${year} release found in the IRS newsroom yet` });
        prevs.forEach((p) => each(p, { status: 'not_published' }));
        continue;
      }
      html = await fetchHtml(fetchFn, url);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      sources.push({ name: def.name, url, note: `could not be read: ${msg}` });
      fail(`the source page could not be read: ${msg}`, url ?? undefined);
      continue;
    }
    const title = pageTitle(html) ?? def.name;
    sources.push({ name: def.name, url });

    const fields: FieldSpec[] = [];
    const fieldOf = new Map<string, string>();
    for (const p of prevs) {
      for (const k of unitKeys(p.entry)) {
        const inner = innerAt(p.entry, k)!;
        const q = qualifierText(p.entry, k);
        const field = `f${fields.length + 1}`;
        fieldOf.set(`${p.id}|${k ?? ''}`, field);
        fields.push({
          field, id: p.id, ...(k ? { byKey: k } : {}),
          description: [REFRESHED[p.id]!.describe, q ? `, for ${q}` : '', p.entry.notes ? ` (${p.entry.notes})` : ''].join(''),
          shape: innerKind(inner),
          ...(Array.isArray(inner) ? { tableKeys: Object.keys(inner[0] ?? {}), tableLength: inner.length } : {}),
        });
      }
    }
    let answers: ExtractedField[];
    try {
      answers = await opts.extractor({ year, url, title, text: htmlToText(html), fields });
    } catch (e) {
      fail(`extraction failed: ${e instanceof Error ? e.message : String(e)}`, url);
      continue;
    }
    const sourceKey = sourceKeyFor(file.sources, sid, url, year);
    for (const p of prevs) {
      const ks = unitKeys(p.entry);
      const ans = new Map(ks.map((k) => [k, answers.find((a) => a.field === fieldOf.get(`${p.id}|${k ?? ''}`))]));
      const unstated = ks.filter((k) => !ans.get(k)?.stated);
      const inners = new Map(ks.map((k) => [k, ans.get(k)?.stated ? answerInner(ans.get(k)!, innerKind(innerAt(p.entry, k))) : undefined]));
      const shown = (k: string | undefined) => ({ new: fmtInner(inners.get(k)), sourceUrl: url! });
      if (unstated.length === ks.length) {
        each(p, { status: 'not_published', sourceUrl: url });
        continue;
      }
      if (unstated.length) {
        const why = `not written: ${unstated.join(', ')} not stated on the page`;
        each(p, { status: 'failed' }, (k) => (unstated.includes(k) ? { status: 'not_published', sourceUrl: url! } : { ...shown(k), problems: [why] }));
        continue;
      }
      const next = nextEntry(p.entry, inners, sourceKey);
      const { all, keys } = checkParts(p.id, next, p.entry, p.year);
      const failing = [...keys].filter(([, ps]) => ps.length).map(([k]) => k);
      if (all.length || failing.length) {
        const why = `not written: ${failing.join(', ')} failed its checks`;
        each(p, { status: 'failed' }, (k) => {
          const own = [...all, ...(keys.get(k ?? '') ?? [])];
          return { ...shown(k), problems: own.length ? own : [why] };
        });
        continue;
      }
      candidates.push({ prior: p, next, url, sourceKey, source: { title, url } });
    }
  }

  // Merge into the target year.
  const current = file.years[String(year)] ?? {};
  const merged: Record<string, FinancialRule> = { ...current };
  const used = new Map<string, { title: string; url: string }>();
  for (const c of candidates) {
    const existing = current[c.prior.id];
    const show = (k: string | undefined) => ({ new: fmtInner(innerAt(c.next, k)) });
    const base = { sourceUrl: c.url };
    if (!existing) {
      merged[c.prior.id] = c.next;
      used.set(c.sourceKey, c.source);
      each(c.prior, { ...base, status: 'added' }, show);
      continue;
    }
    const same = (k: string | undefined) => valueField(existing) === valueField(c.next) && JSON.stringify(innerAt(existing, k)) === JSON.stringify(innerAt(c.next, k));
    const allSame = unitKeys(c.next).every(same) && JSON.stringify(unitKeys(existing)) === JSON.stringify(unitKeys(c.next));
    if (allSame) {
      each(c.prior, { ...base, status: 'unchanged' }, show);
      continue;
    }
    merged[c.prior.id] = c.next;
    used.set(c.sourceKey, c.source);
    each(c.prior, { ...base, status: 'changed' }, (k) => (same(k) ? { ...show(k), status: 'unchanged' } : { ...show(k), old: fmtInner(innerAt(existing, k)) }));
  }

  const changed = entries.some((e) => e.status === 'added' || e.status === 'changed');
  let written = false;
  if (changed) {
    // The target year in the prior years' rule order, then any of its own ids.
    const order = [...priors.map((p) => p.id).filter((id) => merged[id]), ...Object.keys(merged).filter((id) => !priors.some((p) => p.id === id))];
    const nextSources: FinancialRulesFile['sources'] = { ...file.sources };
    for (const [k, s] of used) nextSources[k] = nextSources[k] ? { ...nextSources[k], retrieved: today } : { title: s.title, url: s.url, retrieved: today };
    const next: FinancialRulesFile = {
      ...file,
      updated: today,
      // Year keys are integer-like, so they serialise ascending.
      years: { ...file.years, [String(year)]: Object.fromEntries(order.map((id) => [id, merged[id]!])) },
      sources: Object.fromEntries(Object.keys(nextSources).sort().map((k) => [k, nextSources[k]!])),
    };
    // The whole file, checked as the app will read it, before anything is written.
    financialRulesSchema.parse(next);
    checkSourceRefs(next);
    if (!dryRun) {
      writeFileSync(filePath, JSON.stringify(next, null, 2) + '\n');
      written = true;
    }
  }

  const ordered = sortEntries(entries);
  return { year, today, dryRun, written, entries: ordered, sources, text: textSummary(year, today, dryRun, written, ordered, sources), markdown: markdownSummary(year, today, dryRun, written, ordered, sources) };
}

// ── Summaries ───────────────────────────────────────────────────────────────

const STATUS_ORDER: EntryStatus[] = ['changed', 'added', 'failed', 'not_published', 'unchanged', 'skipped'];
const STATUS_LABEL: Record<EntryStatus, string> = { added: 'added', changed: 'changed', unchanged: 'unchanged', failed: 'failed', not_published: 'not published yet', skipped: 'skipped' };

function sortEntries(entries: RuleEntry[]): RuleEntry[] {
  return entries.map((e, i) => ({ e, i })).sort((a, b) => STATUS_ORDER.indexOf(a.e.status) - STATUS_ORDER.indexOf(b.e.status) || a.i - b.i).map((x) => x.e);
}

function counts(entries: RuleEntry[]): string {
  return STATUS_ORDER.map((s) => `${STATUS_LABEL[s]} ${entries.filter((e) => e.status === s).length}`).join(', ');
}

function outcome(dryRun: boolean, written: boolean, entries: RuleEntry[]): string {
  const changed = entries.some((e) => e.status === 'added' || e.status === 'changed');
  if (!changed) return 'Nothing to write: financial-rules.json is unchanged.';
  return dryRun ? 'Dry run: financial-rules.json was not written.' : written ? 'financial-rules.json was updated.' : 'financial-rules.json was not written.';
}

function figureText(e: RuleEntry): string {
  return e.status === 'changed' ? `${e.old} → ${e.new}` : e.new ?? '';
}

function textSummary(year: number, today: string, dryRun: boolean, written: boolean, entries: RuleEntry[], sources: SourceReport[]): string {
  const lines = [`Financial rules refresh for ${year} (run ${today})`, counts(entries), outcome(dryRun, written, entries), '', 'Sources:'];
  for (const s of sources) lines.push(`  ${s.name}: ${s.url ?? 'not found'}${s.note ? ` (${s.note})` : ''}`);
  lines.push('');
  const width = Math.max(...STATUS_ORDER.map((s) => STATUS_LABEL[s].length));
  for (const e of entries) {
    const tail = e.status === 'skipped' ? e.reason ?? '' : [figureText(e), e.sourceUrl ?? ''].filter(Boolean).join('  ');
    lines.push(`${STATUS_LABEL[e.status].padEnd(width)}  ${e.label}${tail ? `  ${tail}` : ''}`);
    for (const p of e.problems ?? []) lines.push(`${' '.repeat(width)}    - ${p}`);
  }
  return lines.join('\n') + '\n';
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function markdownSummary(year: number, today: string, dryRun: boolean, written: boolean, entries: RuleEntry[], sources: SourceReport[]): string {
  const out = [`## Financial rules refresh for ${year}`, '', `Run ${today}. ${counts(entries)}.`, '', outcome(dryRun, written, entries), '', '### Sources', ''];
  for (const s of sources) out.push(`- ${s.name}: ${s.url ?? 'not found'}${s.note ? ` (${s.note})` : ''}`);
  const section = (status: EntryStatus, head: string[], row: (e: RuleEntry) => string[]) => {
    const rows = entries.filter((e) => e.status === status);
    if (!rows.length) return;
    out.push('', `### ${STATUS_LABEL[status][0]!.toUpperCase()}${STATUS_LABEL[status].slice(1)}`, '', `| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`);
    for (const e of rows) out.push(`| ${row(e).map(cell).join(' | ')} |`);
  };
  section('changed', ['Rule', 'Old', 'New', 'Source'], (e) => [e.label, e.old ?? '', e.new ?? '', e.sourceUrl ?? '']);
  section('added', ['Rule', 'Value', 'Source'], (e) => [e.label, e.new ?? '', e.sourceUrl ?? '']);
  section('failed', ['Rule', 'Value', 'Problems', 'Source'], (e) => [e.label, e.new ?? '', (e.problems ?? []).join(', '), e.sourceUrl ?? '']);
  section('not_published', ['Rule', 'Source'], (e) => [e.label, e.sourceUrl ?? '']);
  section('unchanged', ['Rule', 'Value', 'Source'], (e) => [e.label, e.new ?? '', e.sourceUrl ?? '']);
  section('skipped', ['Rule', 'Reason'], (e) => [e.label, e.reason ?? '']);
  return out.join('\n') + '\n';
}
