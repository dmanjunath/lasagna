import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FINANCIAL_RULES, VALUE_FIELDS, financialRulesSchema, type FinancialRule, type FinancialRulesFile } from '@lasagna/core/rules/index';
import { ruleIn, rules, rulesFor, setRulesFileForTest } from '../financial-rules.js';
import { ordinaryTax, standardDeduction, rmdDivisor, RMD_AGE, DEFERRED_401K_LIMIT } from '../../services/tax-model.js';
import { contributionLimits, canFullyFundRothIra, emergencyFundMonths } from '../path-candidates.js';
import { buildPathContextDefaults } from '../path-context.js';

const RULES_DIR = new URL('../../../../core/src/rules/', import.meta.url);
const text = readFileSync(fileURLToPath(new URL('financial-rules.json', RULES_DIR)), 'utf8');
const raw = JSON.parse(text) as FinancialRulesFile;
type JsonSchema = { required: string[]; properties: Record<string, unknown>; $defs: { rule: { required: string[]; properties: Record<string, unknown> } } };
const jsonSchema = JSON.parse(readFileSync(fileURLToPath(new URL('financial-rules.schema.json', RULES_DIR)), 'utf8')) as JsonSchema;
const allRules = (f: FinancialRulesFile): Array<[string, number | null, FinancialRule]> => [
  ...Object.entries(f.years).flatMap(([y, rs]) => Object.entries(rs).map(([id, r]): [string, number | null, FinancialRule] => [id, Number(y), r])),
  ...Object.entries(f.planning).map(([id, r]): [string, number | null, FinancialRule] => [id, null, r]),
];

afterEach(() => setRulesFileForTest(null));

describe('financial-rules.json', () => {
  it('matches its schema, and the JSON Schema and the zod loader describe the same fields', () => {
    expect(financialRulesSchema.safeParse(raw).success).toBe(true);
    expect(Object.keys(jsonSchema.properties).sort()).toEqual(Object.keys(financialRulesSchema.shape).sort());
    expect(jsonSchema.required.sort()).toEqual(['planning', 'sources', 'updated', 'years']);
    const zodRule = financialRulesSchema.shape.planning.valueType;
    expect(Object.keys(jsonSchema.$defs.rule.properties).sort()).toEqual(Object.keys(zodRule.shape).sort());
    expect(jsonSchema.$defs.rule.required.sort()).toEqual(['source', 'topic', 'unit']);
    for (const f of VALUE_FIELDS) expect(jsonSchema.$defs.rule.properties).toHaveProperty(f);
  });

  it('names a rule once per year (no key repeats in the text)', () => {
    for (const [y, rs] of Object.entries(raw.years)) {
      const block = text.slice(text.indexOf(`"${y}": {`));
      for (const id of Object.keys(rs)) expect(block.split(`"${id}":`).length - 1 >= 1, `${y} ${id}`).toBe(true);
    }
    const ids = [...text.matchAll(/^ {6}"([a-z0-9_]+(?:\.[a-z0-9_]+)+)": \{/gm)].map((m) => m[1]);
    const perBlock = new Set<string>();
    let block = '';
    for (const line of text.split('\n')) {
      const y = /^ {4}"(\d{4}|[a-z]+)": \{/.exec(line);
      if (y) block = y[1]!;
      const id = /^ {6}"([a-z0-9_.]+)": \{/.exec(line);
      if (id) {
        expect(perBlock.has(`${block}|${id[1]}`), `${block} ${id[1]} twice`).toBe(false);
        perBlock.add(`${block}|${id[1]}`);
      }
    }
    expect(ids.length).toBeGreaterThan(0);
  });

  it('cites a source key that exists for every rule, and an official URL for every dated one', () => {
    for (const [id, year, r] of allRules(raw)) {
      expect(raw.sources[r.source], `${id}: source ${r.source}`).toBeDefined();
      if (year !== null) expect(raw.sources[r.source]!.url, `${id} ${year} cites an official source`).toMatch(/^https:\/\/www\.(irs|ssa)\.gov\//);
    }
  });

  it('holds plausible values', () => {
    for (const [id, , r] of allRules(raw)) {
      const nums = [r.value, ...Object.values(r.byFilingStatus ?? {}), ...Object.values(r.byCoverage ?? {}), ...Object.values(r.byEmploymentType ?? {})].filter((v): v is number => typeof v === 'number');
      for (const n of nums) {
        expect(n, id).toBeGreaterThanOrEqual(0);
        if (r.unit === 'percent') expect(n, id).toBeLessThanOrEqual(100);
        if (r.unit === 'usd_per_year') expect(n, id).toBeLessThan(1_000_000);
      }
    }
    for (const t of Object.values(raw.years['2025']!['tax.ordinary_brackets']!.byFilingStatus!)) {
      const rows = t as Array<{ rate: number; upTo: number | null }>;
      for (let i = 1; i < rows.length; i++) expect(rows[i]!.rate).toBeGreaterThan(rows[i - 1]!.rate);
      for (let i = 1; i < rows.length - 1; i++) expect(rows[i]!.upTo!).toBeGreaterThan(rows[i - 1]!.upTo!);
      expect(rows[rows.length - 1]!.upTo).toBeNull();
    }
    const rmd = raw.years['2025']!['rmd.uniform_lifetime']!.table as Array<{ age: number; divisor: number }>;
    for (let i = 1; i < rmd.length; i++) {
      expect(rmd[i]!.age).toBe(rmd[i - 1]!.age + 1);
      expect(rmd[i]!.divisor).toBeLessThan(rmd[i - 1]!.divisor);
    }
    const hsa = raw.years['2026']!['hsa.contribution_limit']!.byCoverage!;
    expect(hsa.family as number).toBeGreaterThan(hsa.self as number);
    for (const r of Object.values(raw.years['2025']!['tax.ss_taxation_thresholds']!.byFilingStatus!)) {
      const range = r as { from: number; to: number };
      expect(range.to).toBeGreaterThanOrEqual(range.from);
    }
    expect(Object.keys(FINANCIAL_RULES.years)).toEqual(Object.keys(raw.years));
  });
});

describe('the rules loader', () => {
  it('is what the tax model and the contribution limits read', () => {
    expect(standardDeduction('single')).toBe(15_000);
    expect(ordinaryTax(11_925, 'single')).toBeCloseTo(1192.5);
    expect(rmdDivisor(73)).toBe(26.5);
    expect(RMD_AGE).toBe(73);
    expect(DEFERRED_401K_LIMIT).toBe(23_500);
    const ctx = buildPathContextDefaults({ age: 52, annualIncome: 100_000, filingStatus: 'single', hasWorkplacePlan: true, hasHDHP: true });
    expect(contributionLimits(ctx)).toMatchObject({ rothMax: 8600, k401Max: 32_500, hsaMax: 4400 });
    expect(contributionLimits({ ...ctx, age: 61 }).k401Max).toBe(35_750);
    expect(emergencyFundMonths('self_employed')).toBe(9);
    expect(emergencyFundMonths(null)).toBe(6);
  });

  it('reads year then rule id, falling back to the latest earlier year that has the rule', () => {
    const next = { ...raw.years['2026']!, 'ira.contribution_limit': { ...raw.years['2026']!['ira.contribution_limit']!, value: 8000 } };
    setRulesFileForTest({ ...raw, years: { ...raw.years, '2027': { 'ira.contribution_limit': next['ira.contribution_limit']! } } });
    expect(ruleIn('ira.contribution_limit', 2026)?.entry.value).toBe(7500);
    expect(ruleIn('ira.contribution_limit', 2027)?.entry.value).toBe(8000);
    expect(ruleIn('ira.contribution_limit', 2031)?.entry.value).toBe(8000);
    // Not in 2027: the latest earlier year that has it.
    expect(ruleIn('hsa.contribution_limit', 2027)?.year).toBe(2026);
    expect(ruleIn('tax.standard_deduction', 2027)?.year).toBe(2025);
    expect(ruleIn('planning.order', 2027)?.year).toBeNull();
  });

  it('changes what the code reads when the file changes', () => {
    const edited: FinancialRulesFile = JSON.parse(text);
    const roth = edited.years['2026']!['roth_ira.phase_out_start']!;
    roth.byFilingStatus = Object.fromEntries(Object.entries(roth.byFilingStatus!).map(([k, v]) => [k, (v as number) / 2])) as typeof roth.byFilingStatus;
    (edited.planning['planning.emergency_fund_months']!.byEmploymentType as Record<string, number>).default = 5;
    setRulesFileForTest(edited);
    const ctx = buildPathContextDefaults({ age: 40, annualIncome: 100_000, filingStatus: 'single' });
    expect(canFullyFundRothIra(ctx)).toBe(false);
    expect(emergencyFundMonths(null)).toBe(5);
  });

  it('answers get_rules by topic or account type, with each rule\'s year and source', () => {
    const out = rulesFor({ accountType: 'sep_ira' });
    expect('rules' in out && out.rules.map((r) => r.id).sort()).toEqual(['sep_ira.contribution_limit', 'sep_ira.contribution_rate']);
    expect('rules' in out && out.rules[0]!.source.url).toMatch(/^https:\/\//);
    const ira = rulesFor({ accountType: 'ira' });
    expect('rules' in ira && ira.rules.find((r) => r.id === 'roth_ira.phase_out_start')?.byFilingStatus).toMatchObject({ married_joint: 242_000 });
    expect(rulesFor({})).toHaveProperty('error');
    expect(rules().meta('limit.ira').year).toBe(2026);
  });
});
