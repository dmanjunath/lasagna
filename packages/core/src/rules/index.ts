/**
 * The financial rules file (financial-rules.json, described by
 * financial-rules.schema.json, draft 2020-12): the one version-controlled
 * source of contribution limits, Roth IRA income limits, tax figures, RMDs
 * and the planning order. Grouped by year, then rule id; timeless planning
 * rules apart; sources by key. `financialRulesSchema` is the zod equivalent
 * of the JSON Schema; the API's lib/financial-rules.ts reads through it.
 */
import { z } from "zod";
import file from "./financial-rules.json" with { type: "json" };

export const RULE_TOPICS = ["contribution_limits", "tax", "retirement_income", "rmd", "planning"] as const;
export const RULE_ACCOUNT_TYPES = ["ira", "roth_ira", "401k", "403b", "457", "hsa", "sep_ira", "solo_401k"] as const;
export const RULE_FILING_STATUSES = ["single", "married_joint", "married_separate", "head_of_household"] as const;
export const RULE_UNITS = ["usd_per_year", "usd", "percent", "age", "months", "divisor"] as const;
export const RULE_EMPLOYMENT_KEYS = ["default", "employed", "self_employed", "1099", "retired", "none"] as const;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ruleIdSchema = z.string().regex(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/);
const rangeSchema = z.object({ from: z.number(), to: z.number() }).strict();
const tableSchema = z.array(z.record(z.string(), z.unknown())).min(1);
const innerSchema = z.union([z.number(), rangeSchema, tableSchema]);
const partial = <K extends string>(keys: readonly K[]) =>
  z.object(Object.fromEntries(keys.map((k) => [k, innerSchema.optional()])) as Record<K, z.ZodOptional<typeof innerSchema>>).strict()
    .refine((o) => Object.values(o).some((v) => v !== undefined), { message: "needs at least one entry" });

export const VALUE_FIELDS = ["value", "range", "table", "byFilingStatus", "byCoverage", "byEmploymentType"] as const;

export const financialRuleSchema = z
  .object({
    topic: z.enum(RULE_TOPICS),
    value: z.number().optional(),
    range: rangeSchema.optional(),
    table: tableSchema.optional(),
    byFilingStatus: partial(RULE_FILING_STATUSES).optional(),
    byCoverage: partial(["self", "family"] as const).optional(),
    byEmploymentType: partial(RULE_EMPLOYMENT_KEYS).optional(),
    accountType: z.enum(RULE_ACCOUNT_TYPES).optional(),
    ageMin: z.number().min(0).max(130).optional(),
    ageMax: z.number().min(0).max(130).optional(),
    unit: z.enum(RULE_UNITS),
    source: z.string().regex(/^[a-z0-9-]+$/),
    notes: z.string().optional(),
  })
  .strict()
  .refine((r) => VALUE_FIELDS.filter((f) => r[f] !== undefined).length === 1, { message: "a rule has exactly one of value, range, table, byFilingStatus, byCoverage or byEmploymentType" });

const rulesById = z.record(ruleIdSchema, financialRuleSchema);

export const financialRulesSchema = z
  .object({
    $schema: z.string().optional(),
    updated: ymd,
    years: z.record(z.string().regex(/^(19|20|21)\d{2}$/), rulesById),
    planning: rulesById,
    sources: z.record(z.string().regex(/^[a-z0-9-]+$/), z.object({ title: z.string(), url: z.string().url().optional(), retrieved: ymd.optional() }).strict()),
  })
  .strict();

export type FinancialRule = z.infer<typeof financialRuleSchema>;
export type FinancialRulesFile = z.infer<typeof financialRulesSchema>;
export type RuleInner = z.infer<typeof innerSchema>;

/** The file as shipped, checked. Throws on a malformed file, so a bad edit fails at start, not mid-plan. */
export const FINANCIAL_RULES: FinancialRulesFile = financialRulesSchema.parse(file);
