/**
 * The asset class a household sets on a position by hand (Portfolio's
 * holding row), sent to PATCH /api/portfolio/holdings/:id. "auto" puts the
 * position back on the app's own class.
 */
export const ASSET_CLASSES = ['US Stocks', 'International Stocks', 'Bonds', 'REITs', 'Cash', 'Other'] as const;
export type AssetClassName = (typeof ASSET_CLASSES)[number];
export type ClassChoice = AssetClassName | 'auto';

export function classChoices(): Array<{ value: ClassChoice; label: string }> {
  return [{ value: 'auto', label: 'Let the app decide' }, ...ASSET_CLASSES.map((c) => ({ value: c, label: c }))];
}

/** The menu's value for a row: the class the household set on every one of its positions, else "auto". */
export function choiceOf(sets: ReadonlyArray<string | undefined>): ClassChoice {
  const first = sets[0];
  return first && sets.every((s) => s === first) && (ASSET_CLASSES as readonly string[]).includes(first) ? (first as AssetClassName) : 'auto';
}

/** What the PATCH body carries for a choice. */
export const bodyOf = (c: ClassChoice): AssetClassName | null => (c === 'auto' ? null : c);
