/**
 * The Protection checklist under the journey's stages: the cover and paperwork
 * a household should have, whatever stage it is on. Pure. Which items show is
 * decided from data on every read. Only the ticks are stored
 * (lib/protection-state.ts), per household.
 *
 * Keys are `protection:<item>`. Slice 4's plan and actions link to them.
 */

export const PROTECTION_ITEMS = [
  'term-life',
  'will',
  'trust',
  'beneficiaries',
  'disability-insurance',
  'health-insurance',
  'umbrella',
] as const;
export type ProtectionItem = (typeof PROTECTION_ITEMS)[number];
export type ProtectionKey = `protection:${ProtectionItem}`;

export function protectionKey(item: ProtectionItem): ProtectionKey {
  return `protection:${item}`;
}

/** An item by its bare name ('will'), as the PATCH route and the table carry it. */
export function isProtectionItem(value: string): value is ProtectionItem {
  return (PROTECTION_ITEMS as readonly string[]).includes(value);
}

export const PROTECTION_COPY: Record<ProtectionItem, { title: string; detail: string }> = {
  'term-life': { title: 'Get term life insurance', detail: 'Covers the people who rely on your income' },
  will: { title: 'Write a will', detail: 'Says who gets what you own' },
  trust: { title: 'Set up a trust', detail: 'Passes what you own on without probate' },
  beneficiaries: { title: 'Name beneficiaries on your accounts', detail: 'On each retirement and brokerage account' },
  'disability-insurance': { title: 'Get disability insurance', detail: 'Replaces your income if you cannot work' },
  'health-insurance': { title: 'Have health insurance', detail: 'Covers you and your household' },
  umbrella: { title: 'Get an umbrella policy', detail: 'Liability cover above your home and car policies' },
};

/** What decides which items apply. */
export interface ProtectionFacts {
  /** Null when they never answered. Read as none, as the journey does. */
  dependentCount: number | null;
  /** Home's net worth figure (lib/facts.ts). */
  netWorth: number;
  /** Any account counted in net worth that names a beneficiary (`hasInvestmentAccount` below). */
  hasInvestmentAccount: boolean;
}

/**
 * Whether any account counted in net worth needs beneficiaries named: every
 * investment account (retirement, brokerage, IRA, HSA, 529, crypto), and a cash
 * HSA, which the bank types as depository with subtype hsa.
 */
export function hasInvestmentAccount(
  accounts: ReadonlyArray<{ type: string; subtype: string | null; excludeFromNetWorth: boolean | null }>,
): boolean {
  return accounts.some(
    (a) => !a.excludeFromNetWorth && (a.type === 'investment' || (a.type === 'depository' && a.subtype === 'hsa')),
  );
}

export const TRUST_NET_WORTH = 1_000_000;
export const UMBRELLA_NET_WORTH = 500_000;

export function protectionApplies(item: ProtectionItem, f: ProtectionFacts): boolean {
  const dependents = (f.dependentCount ?? 0) > 0;
  switch (item) {
    case 'term-life':
      return dependents;
    // Disability insurance: every work type the app offers is employed or
    // self-employed, and the journey reads a missing one as w2, so every
    // household is asked.
    case 'will':
    case 'health-insurance':
    case 'disability-insurance':
      return true;
    case 'trust':
      return f.netWorth >= TRUST_NET_WORTH || dependents;
    case 'beneficiaries':
      return f.hasInvestmentAccount;
    case 'umbrella':
      return f.netWorth >= UMBRELLA_NET_WORTH;
  }
}

export interface ProtectionEntry {
  key: ProtectionKey;
  item: ProtectionItem;
  title: string;
  detail: string;
  done: boolean;
}

/** The items that apply, in the fixed order above, each with whether it is ticked. */
export function protectionChecklist(f: ProtectionFacts, ticked: ReadonlySet<ProtectionItem>): ProtectionEntry[] {
  return PROTECTION_ITEMS.filter((item) => protectionApplies(item, f)).map((item) => ({
    key: protectionKey(item),
    item,
    ...PROTECTION_COPY[item],
    done: ticked.has(item),
  }));
}
