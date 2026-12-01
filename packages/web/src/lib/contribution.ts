// What a user puts into their workplace retirement plan, stored as a percent of
// gross pay beside the employer match (spec §10). Shared by web onboarding, web
// Settings and the iOS profile sheet.

export type ContributionUnit = 'pct' | 'usd';

/**
 * The typed answer as a percent of gross pay, to 2 places. Dollars a month are
 * taken against the annual income before tax. Null when blank, or dollars with
 * no income on file to take a share of. Not capped: a figure over 100 is shown
 * as it is and refused (`contributionInRange`), never quietly saved as 100.
 */
export function contributionPercent(
  value: string,
  unit: ContributionUnit,
  annualIncome: number | null,
): number | null {
  const n = parseFloat(value.trim());
  if (!Number.isFinite(n) || n < 0) return null;
  let pct = n;
  if (unit === 'usd') {
    if (!annualIncome || annualIncome <= 0) return null;
    pct = (n / (annualIncome / 12)) * 100;
  }
  return Math.round(pct * 100) / 100;
}

/** A percent of pay a contribution can be: 0 to 100. */
export function contributionInRange(pct: number): boolean {
  return pct >= 0 && pct <= 100;
}

/** "6%", worded like the employer match beside it, or null when not given. */
export function contributionLine(pct: number | null): string | null {
  return pct != null ? `${pct}%` : null;
}
