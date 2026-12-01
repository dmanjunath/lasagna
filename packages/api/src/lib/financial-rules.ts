/**
 * The domain rules, from one version-controlled file: packages/core/src/rules/
 * financial-rules.json (JSON Schema beside it, zod in core rules/index.ts).
 * There is no second copy: every value below is read from the file's rows.
 *
 * `rules().get(id)` gives the views the code reads (the tax model, the plan
 * writer's facts and checks, `get_rules`), built from the rows for the
 * current tax year, or the latest earlier year a rule has. A row with year
 * null is a timeless planning rule.
 */
// A subpath, so a test that mocks the whole of @lasagna/core still reads the real rules file.
import { FINANCIAL_RULES, type FinancialRule, type FinancialRulesFile, type RuleInner } from '@lasagna/core/rules/index';

export type FilingStatusKey = 'single' | 'married_joint' | 'married_separate' | 'head_of_household';
const FS: readonly FilingStatusKey[] = ['single', 'married_joint', 'married_separate', 'head_of_household'];
type ByStatus<T> = Record<FilingStatusKey, T>;

let file: FinancialRulesFile = FINANCIAL_RULES;

/** Tests: read this file instead (null restores the shipped one). */
export function setRulesFileForTest(f: FinancialRulesFile | null): void {
  file = f ?? FINANCIAL_RULES;
}

/** A rule as it is used in a year: its entry, the year it is from (null: a timeless planning rule) and its source. */
export interface RuleInYear { id: string; year: number | null; entry: FinancialRule; source: { title: string; url?: string; retrieved?: string } }

/**
 * Rule `id` for `year`: that year's entry, else the latest earlier year that
 * has it, else a timeless planning rule, else the earliest year that has it.
 */
export function ruleIn(id: string, year: number = new Date().getFullYear()): RuleInYear | null {
  const years = Object.keys(file.years).map(Number).filter((y) => file.years[String(y)]![id]);
  const earlier = years.filter((y) => y <= year).sort((a, b) => b - a)[0];
  const y = earlier ?? (file.planning[id] ? undefined : years.sort((a, b) => a - b)[0]);
  const entry = y !== undefined ? file.years[String(y)]![id]! : file.planning[id];
  if (!entry) return null;
  return { id, year: y ?? null, entry, source: file.sources[entry.source] ?? { title: entry.source } };
}

type Match = { filingStatus?: FilingStatusKey; coverage?: 'self' | 'family'; employmentType?: string };

/** The value inside a rule for these qualifiers: by filing status, coverage or employment type (falling back to "default"), or the plain value. */
function inner(id: string, match: Match = {}, year?: number): RuleInner {
  const r = ruleIn(id, year);
  if (!r) throw new Error(`financial-rules.json has no rule ${id}`);
  const e = r.entry;
  const v = e.byFilingStatus && match.filingStatus ? e.byFilingStatus[match.filingStatus]
    : e.byCoverage && match.coverage ? e.byCoverage[match.coverage]
    : e.byEmploymentType ? (match.employmentType ? (e.byEmploymentType as Record<string, RuleInner | undefined>)[match.employmentType] : undefined) ?? e.byEmploymentType.default
    : e.value ?? e.range ?? e.table;
  if (v === undefined) throw new Error(`financial-rules.json has no value for ${id} ${JSON.stringify(match)}`);
  return v;
}
function num(id: string, match: Match = {}, year?: number): number {
  const v = inner(id, match, year);
  if (typeof v !== 'number') throw new Error(`financial-rules.json: ${id} is not a number`);
  return v;
}
function table<T>(id: string, match: Match = {}, year?: number): T[] {
  const v = inner(id, match, year);
  if (!Array.isArray(v)) throw new Error(`financial-rules.json: ${id} is not a table`);
  return v as T[];
}
function range(id: string, match: Match = {}, year?: number): { from: number; to: number } {
  const v = inner(id, match, year);
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`financial-rules.json: ${id} is not a range`);
  return v;
}
const byStatus = <T>(f: (fs: FilingStatusKey) => T): ByStatus<T> => Object.fromEntries(FS.map((fs) => [fs, f(fs)])) as ByStatus<T>;

/** The views the code reads, each built from the file's rows. */
const VIEWS = {
  'tax.standard_deduction': () => byStatus((fs) => num('tax.standard_deduction', { filingStatus: fs })),
  'tax.ordinary_brackets': () => byStatus((fs) => table<{ rate: number; upTo: number | null }>('tax.ordinary_brackets', { filingStatus: fs }).map((b) => [b.rate, b.upTo] as [number, number | null])),
  'tax.ltcg_0_ceiling': () => byStatus((fs) => num('tax.ltcg_0_ceiling', { filingStatus: fs })),
  'tax.ltcg_15_ceiling': () => byStatus((fs) => num('tax.ltcg_15_ceiling', { filingStatus: fs })),
  'tax.ss_taxation_thresholds': () => byStatus((fs) => { const r = range('tax.ss_taxation_thresholds', { filingStatus: fs }); return [r.from, r.to] as [number, number]; }),
  'tax.ss_wage_base': () => num('tax.ss_wage_base'),
  'retirement.rmd': () => ({
    age: num('rmd.start_age'),
    ageIfBornFrom1960: num('rmd.start_age_born_1960_or_later'),
    uniformLifetimeFrom72: table<{ age: number; divisor: number }>('rmd.uniform_lifetime').sort((a, b) => a.age - b.age).map((r) => r.divisor),
  }),
  'limit.workplace': () => ({
    elective: num('401k.elective_deferral'),
    catchUp50: num('401k.catch_up'),
    catchUp60to63: num('401k.catch_up_60_to_63'),
  }),
  'limit.ira': () => ({ base: num('ira.contribution_limit'), catchUp50: num('ira.catch_up') }),
  'limit.hsa': () => ({
    self: num('hsa.contribution_limit', { coverage: 'self' }),
    family: num('hsa.contribution_limit', { coverage: 'family' }),
    catchUp55: num('hsa.catch_up'),
  }),
  'limit.sep_ira': () => ({ pctOfCompensation: num('sep_ira.contribution_rate'), cap: num('sep_ira.contribution_limit'), compensationCap: num('compensation.limit') }),
  'limit.solo_401k': () => ({
    employeeElective: num('solo_401k.employee_deferral'),
    employerPctOfCompensation: num('solo_401k.employer_rate'),
    totalCap: num('solo_401k.total_limit'),
    catchUp50: num('solo_401k.catch_up'),
  }),
  'limit.roth_ira_phase_out_start': () => byStatus((fs) => num('roth_ira.phase_out_start', { filingStatus: fs })),
  'planning.order': () => ({ steps: table<{ step: string }>('planning.order').map((r) => r.step) }),
  'planning.high_interest_apr_pct': () => num('planning.high_interest_apr'),
  'planning.starter_fund_usd': () => num('planning.starter_fund'),
  'planning.emergency_fund_months': () => ({ default: num('planning.emergency_fund_months'), self_employed: num('planning.emergency_fund_months', { employmentType: 'self_employed' }), '1099': num('planning.emergency_fund_months', { employmentType: '1099' }) }),
  'planning.tax_advantaged_before_taxable': () => ({ order: table<{ account: string }>('planning.tax_advantaged_order').map((r) => r.account) }),
  'planning.accounts_by_employment': () =>
    Object.fromEntries(Object.entries(ruleIn('planning.accounts_for_work')?.entry.byEmploymentType ?? {}).map(([k, t]) => [k, (t as Array<{ account: string }>).map((x) => x.account)])) as Record<string, string[]>,
} as const;

export type RuleId = keyof typeof VIEWS;
export type RuleValue<K extends RuleId> = ReturnType<(typeof VIEWS)[K]>;

/** The file's rows each view is built from: its ids. */
const VIEW_ROWS: Record<RuleId, string[]> = {
  'tax.standard_deduction': ['tax.standard_deduction'], 'tax.ordinary_brackets': ['tax.ordinary_brackets'], 'tax.ltcg_0_ceiling': ['tax.ltcg_0_ceiling'],
  'tax.ltcg_15_ceiling': ['tax.ltcg_15_ceiling'], 'tax.ss_taxation_thresholds': ['tax.ss_taxation_thresholds'], 'tax.ss_wage_base': ['tax.ss_wage_base'],
  'retirement.rmd': ['rmd.start_age', 'rmd.start_age_born_1960_or_later', 'rmd.uniform_lifetime'], 'limit.workplace': ['401k.elective_deferral', '401k.catch_up', '401k.catch_up_60_to_63'],
  'limit.ira': ['ira.contribution_limit', 'ira.catch_up'], 'limit.hsa': ['hsa.contribution_limit', 'hsa.catch_up'],
  'limit.sep_ira': ['sep_ira.contribution_rate', 'sep_ira.contribution_limit', 'compensation.limit'],
  'limit.solo_401k': ['solo_401k.employee_deferral', 'solo_401k.employer_rate', 'solo_401k.total_limit', 'solo_401k.catch_up'],
  'limit.roth_ira_phase_out_start': ['roth_ira.phase_out_start'], 'planning.order': ['planning.order'], 'planning.high_interest_apr_pct': ['planning.high_interest_apr'],
  'planning.starter_fund_usd': ['planning.starter_fund'], 'planning.emergency_fund_months': ['planning.emergency_fund_months'],
  'planning.tax_advantaged_before_taxable': ['planning.tax_advantaged_order'], 'planning.accounts_by_employment': ['planning.accounts_for_work'],
};

export interface RulesSnapshot {
  get<K extends RuleId>(id: K): RuleValue<K>;
  /** The year and source of the first rule a view is read from. */
  meta(id: RuleId): { year: number | null; sourceUrl: string };
}

/** The rules in use now, read from the file. */
export function rules(): RulesSnapshot {
  return {
    get: <K extends RuleId>(id: K) => VIEWS[id]() as RuleValue<K>,
    meta: (id) => {
      const r = ruleIn(VIEW_ROWS[id][0]!);
      return { year: r?.year ?? null, sourceUrl: r?.source.url ?? r?.source.title ?? '' };
    },
  };
}

/** A number a rule held in one year (or the latest earlier year): the 2025 tax model reads the 2025 deferral limit. */
export function ruleValueIn(id: string, year: number, match: Match = {}): number {
  return num(id, match, year);
}

// ── Topics and account types for the get_rules tool ─────────────────────────

export const RULE_TOPICS = ['contribution_limits', 'tax', 'retirement_income', 'rmd', 'planning'] as const;
export type RuleTopic = (typeof RULE_TOPICS)[number];
const ACCOUNT_TYPES: Record<string, ReadonlyArray<string>> = {
  '401k': ['401k'], ira: ['ira', 'roth_ira'], roth_ira: ['roth_ira', 'ira'], hsa: ['hsa'], sep_ira: ['sep_ira'], solo_401k: ['solo_401k'],
};

/** The rules for a topic or an account type as they are in use this year, each with its year and source. */
export function rulesFor(input: { topic?: RuleTopic; accountType?: string }, year: number = new Date().getFullYear()): { rules: Array<Omit<FinancialRule, 'source'> & { id: string; year: number | null; source: RuleInYear['source'] }> } | { error: string } {
  const types = input.accountType ? ACCOUNT_TYPES[input.accountType] : undefined;
  if (!input.topic && !types) return { error: `Give a topic (${RULE_TOPICS.join(', ')}) or an accountType (${Object.keys(ACCOUNT_TYPES).join(', ')}).` };
  const ids = new Set([...Object.values(file.years).flatMap((y) => Object.keys(y)), ...Object.keys(file.planning)]);
  const out = [...ids].flatMap((id) => {
    const r = ruleIn(id, year);
    if (!r) return [];
    if (input.topic && r.entry.topic !== input.topic) return [];
    if (types && !(r.entry.accountType && types.includes(r.entry.accountType))) return [];
    return [{ ...r.entry, id, year: r.year, source: r.source }];
  });
  return { rules: out };
}
