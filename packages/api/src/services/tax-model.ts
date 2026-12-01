/**
 * 2025 Federal Tax Model — planning estimates only.
 * NOT tax advice. Does not include state tax, NIIT (3.8%), AMT, or IRMAA.
 * Sources: IRS Rev. Proc. 2024-40 (2025 inflation adjustments).
 */

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

import { ruleValueIn, rules } from "../lib/financial-rules.js";

export type FilingStatus =
  | "single"
  | "married_joint"
  | "married_separate"
  | "head_of_household";

export const FILING_STATUSES: FilingStatus[] = [
  "single",
  "married_joint",
  "married_separate",
  "head_of_household",
];

export const TAX_YEAR = 2025;
/** The 2025 elective deferral limit (the rules' tax-year 2025 figure; financial-rules.ts holds it). */
export const DEFERRED_401K_LIMIT = ruleValueIn('401k.elective_deferral', TAX_YEAR);
export const RULE_OF_55 = 55;
export const PENALTY_FREE_AGE = 59.5;
export const HSA_NONMEDICAL_AGE = 65;
export const RMD_AGE = rules().get('retirement.rmd').age;

/** The age required minimum distributions begin (SECURE 2.0): 73 for those born 1951 to 1959, 75 for 1960 or later. */
export function rmdStartAge(birthYear: number): number {
  const r = rules().get('retirement.rmd');
  return birthYear >= 1960 ? r.ageIfBornFrom1960 : r.age;
}


/** The Uniform Lifetime divisor at an age: a year's minimum is the prior year-end balance divided by it. */
export function rmdDivisor(age: number): number {
  const table = rules().get('retirement.rmd').uniformLifetimeFrom72;
  const i = Math.min(table.length - 1, Math.max(0, Math.floor(age) - 72));
  return table[i]!;
}

// ---------------------------------------------------------------------------
// Standard deduction (2025)
// ---------------------------------------------------------------------------


export function standardDeduction(fs: FilingStatus): number {
  return rules().get('tax.standard_deduction')[fs];
}

// ---------------------------------------------------------------------------
// Ordinary income brackets (2025)
// Each entry: [rate, upperBoundary] — last entry has Infinity as boundary.
// Tax on income in a band = rate * min(income_remaining, band_width).
// ---------------------------------------------------------------------------

type Bracket = [rate: number, upperBoundary: number];

/** The ordinary brackets from the rules (financial-rules.ts), a null upper bound read as no bound. */
function ordinaryBrackets(fs: FilingStatus): Bracket[] {
  return rules().get('tax.ordinary_brackets')[fs].map(([rate, upper]) => [rate, upper ?? Infinity] as Bracket);
}

export function ordinaryTax(taxableOrdinary: number, fs: FilingStatus): number {
  if (taxableOrdinary <= 0) return 0;
  const brackets = ordinaryBrackets(fs);
  let tax = 0;
  let prev = 0;
  let remaining = taxableOrdinary;
  for (const [rate, upper] of brackets) {
    const bandWidth = upper === Infinity ? remaining : upper - prev;
    const inBand = Math.min(remaining, bandWidth);
    tax += rate * inBand;
    remaining -= inBand;
    if (remaining <= 0) break;
    prev = upper;
  }
  return tax;
}

// ---------------------------------------------------------------------------
// Take-home pay estimate (2025)
// ---------------------------------------------------------------------------


/**
 * A year's gross wages less federal income tax (standard deduction, the
 * brackets above) and FICA (6.2% Social Security to the wage base, 1.45%
 * Medicare). The take-home fallback for a household with no paychecks on file
 * (lib/path-context.ts). A planning estimate, so it overstates take-home pay:
 * no state or local tax, no additional Medicare tax, and no pre-tax payroll
 * deductions (health premiums), and no retirement deferral unless one is
 * passed. A joint income is taxed for Social Security as if one person earned it.
 *
 * `preTaxDeferral` is a year's workplace plan contribution: it leaves pay
 * before income tax (not before FICA), so it is out of take-home pay and out
 * of taxable income.
 */
export function estimatedAfterTaxIncome(gross: number, fs: FilingStatus, preTaxDeferral = 0): number {
  if (gross <= 0) return 0;
  const deferral = Math.min(Math.max(preTaxDeferral, 0), gross);
  const incomeTax = ordinaryTax(gross - deferral - standardDeduction(fs), fs);
  const fica = 0.062 * Math.min(gross, rules().get('tax.ss_wage_base')) + 0.0145 * gross;
  return gross - deferral - incomeTax - fica;
}

// ---------------------------------------------------------------------------
// Long-term capital gains (LTCG) brackets (2025)
// Income thresholds are taxable-income levels (ordinary + LTCG stacked).
// ---------------------------------------------------------------------------



/** Maximum additional ordinary taxable income that can be offset against 0% LTCG. */
export function zeroLtcgCeiling(ordinaryTaxable: number, fs: FilingStatus): number {
  return Math.max(0, rules().get('tax.ltcg_0_ceiling')[fs] - ordinaryTaxable);
}

/**
 * Federal LTCG tax on `gain` dollars of long-term capital gains when the
 * filer already has `ordinaryTaxable` dollars of ordinary taxable income.
 * Gains stack on top of ordinary income for rate determination.
 */
export function ltcgTax(
  gain: number,
  ordinaryTaxable: number,
  fs: FilingStatus,
): number {
  if (gain <= 0) return 0;
  const c0 = rules().get('tax.ltcg_0_ceiling')[fs];
  const c15 = rules().get('tax.ltcg_15_ceiling')[fs];

  // Amount of gain in the 0% band
  const in0 = Math.max(0, Math.min(c0 - ordinaryTaxable, gain));
  // Amount of gain in the 15% band
  const in15 = Math.max(0, Math.min(c15 - Math.max(ordinaryTaxable, c0), gain - in0));
  // Remainder at 20%
  const in20 = gain - in0 - in15;

  return 0 * in0 + 0.15 * in15 + 0.20 * in20;
}

// ---------------------------------------------------------------------------
// Social Security taxability (provisional income formula)
// ---------------------------------------------------------------------------

/**
 * Thresholds: [base, second] of provisional income above which SS becomes taxable.
 * married_separate is treated as always taxable at 85% cap (base = 0, second = 0).
 */

/**
 * Returns the taxable portion of Social Security benefits.
 * `otherOrdinaryIncome` = AGI minus SS benefits (wages, interest, distributions, etc.).
 * Provisional income = otherOrdinaryIncome + 0.5 * ssBenefit.
 */
export function taxableSocialSecurity(
  ssBenefit: number,
  otherOrdinaryIncome: number,
  fs: FilingStatus,
): number {
  if (ssBenefit <= 0) return 0;
  const [base, second] = rules().get('tax.ss_taxation_thresholds')[fs] as [number, number];
  const provisional = otherOrdinaryIncome + 0.5 * ssBenefit;

  // married_separate: thresholds are 0/0 — falls immediately into 85% territory
  if (provisional <= base) return 0;

  const max85 = Math.round(0.85 * ssBenefit);

  if (provisional > second) {
    // Above second threshold → up to 85%
    // IRS formula: 85% of (provisional - second) + lesser of (0.5*SS or 4,500/6,000)
    // Per IRS Pub 915 Worksheet (single/HoH: $4,500; MFJ: $6,000)
    const tier2Cap = fs === "married_joint" ? 6_000 : 4_500;
    const tier1 = Math.min(0.5 * ssBenefit, tier2Cap);
    const tier2 = 0.85 * (provisional - second) + tier1;
    return Math.min(Math.round(tier2), max85);
  }

  // Between base and second → up to 50%
  const max50 = Math.min(0.5 * ssBenefit, 0.5 * (provisional - base));
  return Math.round(max50);
}

// ---------------------------------------------------------------------------
// Roth conversion headroom
// ---------------------------------------------------------------------------

/**
 * Returns how much additional ordinary income (e.g., a Roth conversion) can
 * be added before crossing into a higher bracket.
 * `bracketTopPct` is 12 or 22 (the bracket whose ceiling we target).
 */
export function rothConversionRoom(
  otherOrdinaryIncome: number,
  fs: FilingStatus,
  bracketTopPct: 10 | 12 | 22 | 24 | 32 | 35,
): number {
  const brackets = ordinaryBrackets(fs);
  const rateTarget = bracketTopPct / 100;
  const bracket = brackets.find(([rate]) => rate === rateTarget);
  if (!bracket) return 0;
  const [, upper] = bracket;
  return Math.max(0, upper - otherOrdinaryIncome);
}

// ---------------------------------------------------------------------------
// 72(t) SEPP — amortization method
// ---------------------------------------------------------------------------

/**
 * Computes the annual SEPP payment under the amortization method.
 *   payment = balance * r / (1 - (1+r)^-n)
 * where r = 5% (IRS-selected interest rate for planning) and
 * n = single-life expectancy approximated as max(1, 84 - age).
 * At age 45 → n = 39, yielding ~$58,000 on a $1M balance.
 * This is a planning estimate; actual SEPP uses IRS 72(t) guidance.
 */
export function sepp72tAnnual(balance: number, age: number): number {
  const r = 0.05;
  const n = Math.max(1, 84 - age);
  return balance * r / (1 - Math.pow(1 + r, -n));
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/**
 * Maps raw profile enum values (from the DB) to a FilingStatus.
 * "qualifying_widow" is treated as "married_joint" (same tax treatment for 2 years).
 */
export function toFilingStatus(raw: string | null | undefined): FilingStatus {
  switch (raw) {
    case "single":             return "single";
    case "married_joint":      return "married_joint";
    case "married_separate":   return "married_separate";
    case "head_of_household":  return "head_of_household";
    case "qualifying_widow":   return "married_joint";
    default:                   return "single";
  }
}
