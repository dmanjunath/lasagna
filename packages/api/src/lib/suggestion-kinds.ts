/**
 * What kind of fix a suggestion is, and whether the app may one day apply a
 * kind on its own (spec §5). The kind is code's, from the field and the new
 * value, never the model's word. Auto-apply is designed, not on: every kind
 * is "manual" in the policy, the household setting has no page, and nothing
 * calls `autoApplyEligible` outside its tests and `autoApplyPending`.
 */

export const SUGGESTION_KINDS = [
  'recategorize', 'transfer', 'exclude-transaction', 'holding-class', 'property-link', 'property-costs',
  'category-group', 'account-flag', 'debt-terms', 'goal', 'profile',
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

/** The kind of an edit. `transferCategory`: whether a category id is in a transfer group (a recategorize to it is a transfer). */
export function kindOf(entity: string, field: string, value: unknown, transferCategory: (id: string) => boolean = () => false): SuggestionKind {
  switch (entity) {
    case 'transaction':
      if (field === 'excluded') return 'exclude-transaction';
      return typeof value === 'string' && transferCategory(value) ? 'transfer' : 'recategorize';
    case 'holding':
      return 'holding-class';
    case 'account':
      return field === 'propertyAccountId' ? 'property-link' : 'account-flag';
    case 'property':
      return 'property-costs';
    case 'debt':
      return 'debt-terms';
    case 'category':
    case 'category_group':
      return 'category-group';
    case 'goal':
      return 'goal';
    default:
      return 'profile';
  }
}

/** How the central page groups kinds, in its order. */
export const KIND_GROUPS: ReadonlyArray<{ key: string; title: string; kinds: readonly SuggestionKind[] }> = [
  { key: 'categories', title: 'Transaction categories', kinds: ['recategorize', 'transfer', 'exclude-transaction'] },
  { key: 'category-groups', title: 'Category groups', kinds: ['category-group'] },
  { key: 'portfolio', title: 'Asset classes', kinds: ['holding-class'] },
  { key: 'accounts', title: 'Accounts and properties', kinds: ['property-link', 'property-costs', 'account-flag', 'debt-terms'] },
  { key: 'goals', title: 'Goals and profile', kinds: ['goal', 'profile'] },
];

export type AutoApplyRule = 'manual' | { minConfidence: number };

/** The code policy: which kinds may ever be applied without a person's Yes. Every kind is manual today. */
export const AUTO_APPLY_POLICY: Readonly<Record<SuggestionKind, AutoApplyRule>> = {
  recategorize: 'manual',
  transfer: 'manual',
  'exclude-transaction': 'manual',
  'holding-class': 'manual',
  'property-link': 'manual',
  'property-costs': 'manual',
  'category-group': 'manual',
  'account-flag': 'manual',
  'debt-terms': 'manual',
  goal: 'manual',
  profile: 'manual',
};

/** The household's hidden setting (financial_profiles.suggestion_auto_apply): { kind: 'auto' } opts a kind in. */
export type AutoApplySetting = Partial<Record<SuggestionKind, 'auto' | 'manual'>>;

/**
 * Whether an item may be applied without asking: the household opted the kind
 * in, the code policy allows the kind, and the model was at least as sure as
 * the policy asks. A profile edit is always a person's own answer.
 */
export function autoApplyEligible(
  item: { kind: string | null; confidence: number | null; entity: string },
  setting: AutoApplySetting,
  policy: Readonly<Record<SuggestionKind, AutoApplyRule>> = AUTO_APPLY_POLICY,
): boolean {
  if (!item.kind || item.entity === 'profile') return false;
  const rule = policy[item.kind as SuggestionKind];
  if (!rule || rule === 'manual') return false;
  if (setting[item.kind as SuggestionKind] !== 'auto') return false;
  return item.confidence != null && item.confidence >= rule.minConfidence;
}
