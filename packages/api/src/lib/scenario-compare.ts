/**
 * "Compare with" (UX design §2c, slice 7e), pure: which versions a version of
 * a scenario can be compared with, in the order the control lists them, and
 * which is on when the page asks for none. The server decides this once, and
 * web and iOS draw the options they are given.
 *
 * A what-if's latest version compares with the Default first, then its own
 * version before. The Default's latest compares with its version before. Any
 * older version compares with the latest first. "Off" closes every list.
 */

export type CompareKey = 'off' | 'default' | 'latest' | `v${number}`;

export interface CompareChoices {
  options: Array<{ key: CompareKey; label: string }>;
  selected: CompareKey;
}

export function compareChoices(
  at: { isDefault: boolean; shown: number; ready: readonly number[]; hasDefault: boolean },
  asked: string | undefined,
): CompareChoices {
  const latest = at.ready[0] ?? at.shown;
  const before = at.ready.find((v) => v < at.shown);
  const options: CompareChoices['options'] = [];
  if (at.shown !== latest) options.push({ key: 'latest', label: 'Latest' });
  if (!at.isDefault && at.hasDefault) options.push({ key: 'default', label: 'Default' });
  if (at.shown === latest && before !== undefined) options.push({ key: `v${before}`, label: `Version ${before}` });
  if (options.length === 0) return { options: [], selected: 'off' };
  options.push({ key: 'off', label: 'Off' });
  const pick = options.find((o) => o.key === asked);
  return { options, selected: pick ? pick.key : options[0]!.key };
}
