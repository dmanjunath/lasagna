import { parsePropertyMetadata, rentalEconomics, type PropertyMetadata } from '@lasagna/core';

/**
 * A deposit within 10% of a rental's rent on file is that rent (the closest
 * one in a month). Exact to the dollar missed real rent: $1,950 arriving
 * against $2,000 on file was read as pay, and the rent on file was added on
 * top, so it was counted twice. Within a dollar, the rent on file stands.
 */
const RENT_MATCH_SHARE = 0.1;
const RENT_MATCH_USD = 1;

/**
 * A property that earns rent: a real_estate account that counts toward net
 * worth with a monthly rent on file. The one test for "is a rental", so the
 * rent this file counts and the costs monthly-spend.ts nets against it come
 * from the same properties.
 */
export function rentalMetadata(acct: { type: string; excludeFromNetWorth: boolean; metadata: string | null }): PropertyMetadata | null {
  if (acct.type !== 'real_estate' || acct.excludeFromNetWorth) return null;
  const meta = parsePropertyMetadata(acct.metadata ?? null);
  return meta?.monthlyRent != null ? meta : null;
}

/** An income deposit over the typical-month window, as positive dollars, with the index of the month it landed in. */
export interface IncomeDeposit {
  amount: number;
  month: number;
}

export interface RentalIncome {
  /** What the rentals add to household income in a typical month, net of their costs. Negative when the costs exceed the rent. */
  monthly: number;
  /** The deposits read as rent, summed by month index, so pay does not count them again. */
  rentByMonth: Map<number, number>;
}

/**
 * What rental properties add to household income each month, from the rent
 * on file for each property (core `rentalEconomics`, the same reading the plan
 * grounding and the retirement schedule use), less what the rentals cost.
 *
 * A rental's costs are its own, never household spending: monthly-spend.ts
 * takes them out of spending (a "Rental property" category, or escrow paid
 * from a mortgage linked to a rental) and `costsMonthly` is a typical month of
 * them. They come off the rent here, so each dollar is counted once.
 *
 * Each rental's rent is read one of two ways, by whether it lands in a
 * connected account:
 * - A deposit within 10% of its rent landed in the window: it adds the rent
 *   that arrives, and the matched deposits come out of pay so the rent is
 *   counted once. Its costs are the ones in the transactions.
 * - No such deposit: it adds its rent less the insurance and maintenance on
 *   file, since its money does not run through connected accounts.
 *
 * Mortgage payments are debt payments (transfers), never spending, and the
 * loans stay in the low-interest debt stage. Each deposit matches one rental
 * at most, and a rental at most one deposit a month.
 */
export function rentalIncome(
  properties: ReadonlyArray<Pick<PropertyMetadata, 'monthlyRent' | 'annualInsurance' | 'annualMaintenance'>>,
  deposits: readonly IncomeDeposit[],
  costsMonthly: number,
): RentalIncome {
  const unmatched = [...deposits];
  const rentByMonth = new Map<number, number>();
  let monthly = 0;
  for (const p of properties) {
    const e = rentalEconomics(p);
    if (e.monthlyRent == null || !(e.monthlyRent > 0)) continue;
    const tolerance = Math.max(RENT_MATCH_USD, e.monthlyRent * RENT_MATCH_SHARE);
    const matched: number[] = [];
    // One deposit a month at most: the closest to the rent on file within the tolerance.
    for (const month of [...new Set(unmatched.map((d) => d.month))]) {
      let best = -1;
      for (const [i, d] of unmatched.entries()) {
        if (d.month !== month || Math.abs(d.amount - e.monthlyRent) > tolerance) continue;
        if (best === -1 || Math.abs(d.amount - e.monthlyRent) < Math.abs(unmatched[best]!.amount - e.monthlyRent)) best = i;
      }
      if (best === -1) continue;
      const d = unmatched.splice(best, 1)[0]!;
      matched.push(d.amount);
      rentByMonth.set(d.month, (rentByMonth.get(d.month) ?? 0) + d.amount);
    }
    if (matched.length === 0) {
      monthly += e.netAnnualRent! / 12;
      continue;
    }
    // What arrives, when it differs from the rent on file: counted once, at the amount the deposits show.
    const arrives = Math.round((matched.reduce((a, b) => a + b, 0) / matched.length) * 100) / 100;
    monthly += Math.abs(arrives - e.monthlyRent) <= RENT_MATCH_USD ? e.monthlyRent : arrives;
  }
  return { monthly: monthly - costsMonthly, rentByMonth };
}
