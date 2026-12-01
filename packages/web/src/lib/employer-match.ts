// The employer match in the user's own words (spec §11), shared by web
// onboarding, web Settings and the iOS profile sheet. The API reads the words
// on save into a rate (how much of each dollar they put in the employer
// matches) and a limit (up to what percent of pay). The form says what it read,
// with Edit, and asks with fixed copy only for a missing number.

export type PlanAnswer = 'yes' | 'no' | '';
export type MatchSource = 'model' | 'user';
export type RateChoice = '100' | '50' | 'other';

/** The match fields of GET /settings/financial-profile. Absent from an API older than migration 0045. */
export interface StoredMatch {
  hasWorkplacePlan?: boolean | null;
  employerMatchText?: string | null;
  employerMatchRatePct?: number | null;
  employerMatchLimitPct?: number | null;
  employerMatchSource?: MatchSource | null;
  employerMatchReadAt?: string | null;
  employerMatchPercent?: number | null;
  workplaceContributionPercent?: number | null;
}

/** What the form holds while it is edited. Numbers as typed. */
export interface MatchDraft {
  plan: PlanAnswer;
  text: string;
  rate: string;
  /** "Other" is picked for the rate, so its input shows. */
  rateOther: boolean;
  limit: string;
  /** Edit was pressed: both numbers are open. */
  editing: boolean;
  /** A number was typed or picked: Save sends both as the user's own. */
  numbersTouched: boolean;
}

export const MATCH_TEXT_MAX = 300;
export const MATCH_TEXT_PLACEHOLDER = '50% of what I put in, up to 6% of pay';
export const MATCH_RATE_OPTIONS: Array<{ value: RateChoice; label: string }> = [
  { value: '100', label: '100%' },
  { value: '50', label: '50%' },
  { value: 'other', label: 'Other' },
];
/** Fixed copy for the two follow-ups. */
export const ASK_RATE = 'How much of each dollar do they match?';
export const ASK_LIMIT = 'Up to what % of your pay?';
/** Stage 2's "Add your match details" on the web: Settings with the income panel open on the match. */
export const MATCH_DETAILS_HREF = '/profile?edit=income#financial';

/** Yes, No or not answered. An API older than §11 has only the single match: any answer there is a plan. */
export function planAnswerFrom(p: StoredMatch | null | undefined): PlanAnswer {
  if (!p) return '';
  if (p.hasWorkplacePlan !== undefined) return p.hasWorkplacePlan === true ? 'yes' : p.hasWorkplacePlan === false ? 'no' : '';
  return p.employerMatchPercent != null || p.workplaceContributionPercent != null ? 'yes' : '';
}

const str = (n: number | null | undefined) => (n != null ? String(n) : '');

export function matchDraftFrom(p: StoredMatch | null | undefined): MatchDraft {
  const rate = str(p?.employerMatchRatePct);
  return {
    plan: planAnswerFrom(p),
    text: p?.employerMatchText ?? '',
    rate,
    rateOther: rate !== '' && rate !== '100' && rate !== '50',
    limit: str(p?.employerMatchLimitPct),
    editing: false,
    numbersTouched: false,
  };
}

/** Which rate chip is on. */
export function rateChoice(d: MatchDraft): RateChoice | '' {
  if (d.rateOther) return 'other';
  if (d.rate === '100' || d.rate === '50') return d.rate;
  return d.rate ? 'other' : '';
}

/** The draft after a rate chip is picked. */
export function pickRate(d: MatchDraft, choice: RateChoice): Partial<MatchDraft> {
  if (choice === 'other') return { rate: d.rate === '100' || d.rate === '50' ? '' : d.rate, rateOther: true, numbersTouched: true };
  return { rate: choice, rateOther: false, numbersTouched: true };
}

const clean = (t: string | null | undefined) => (t ?? '').trim();

/** What the form says it understood, or null. */
export function matchReadLine(p: StoredMatch | null | undefined): string | null {
  const line = readLine(p);
  // Their own numbers can differ from the words still on file. Say which count.
  return line && p?.employerMatchSource === 'user' && clean(p.employerMatchText) && line.startsWith('Your employer')
    ? `${line} We use these numbers, not the words above.`
    : line;
}

function readLine(p: StoredMatch | null | undefined): string | null {
  if (p?.hasWorkplacePlan !== true) return null;
  const rate = p.employerMatchRatePct ?? null;
  const limit = p.employerMatchLimitPct ?? null;
  // Anything but the model's read is said as the employer's: the user's own
  // numbers, and the split of the old single match (no source).
  const theirs = p.employerMatchSource !== 'model';
  if (rate === 0) return theirs ? 'Your employer does not match.' : 'We read this as no employer match.';
  if (rate != null && limit != null) {
    const d = `${rate}% of what you put in, up to ${limit}% of pay`;
    return theirs ? `Your employer matches ${d}.` : `We read this as ${d}.`;
  }
  if (rate != null) return theirs ? `Your employer matches ${rate}% of what you put in.` : `We read this as ${rate}% of what you put in.`;
  if (limit != null) return theirs ? `Your employer matches up to ${limit}% of your pay.` : `We read this as a match on up to ${limit}% of your pay.`;
  return clean(p.employerMatchText) && p.employerMatchSource !== 'user' ? 'We could not read this.' : null;
}

/** The follow-ups to ask: only for a number still missing after words were given. */
export function matchAsks(p: StoredMatch | null | undefined): { rate: boolean; limit: boolean } {
  const none = { rate: false, limit: false };
  if (p?.hasWorkplacePlan !== true || p.employerMatchRatePct === 0) return none;
  const rate = p.employerMatchRatePct ?? null;
  const limit = p.employerMatchLimitPct ?? null;
  if (rate == null && limit == null && !clean(p.employerMatchText)) return none;
  return { rate: rate == null, limit: limit == null };
}

/**
 * What the form shows under the words: the read line (while the words are the
 * ones that were read, or the numbers are their own), Edit, and the follow-ups.
 */
export function matchFormView(d: MatchDraft, stored: StoredMatch | null | undefined) {
  const hidden = { line: null as string | null, askRate: false, askLimit: false, canEdit: false };
  if (d.plan !== 'yes') return hidden;
  if (d.editing) return { ...hidden, askRate: true, askLimit: true };
  if (stored?.hasWorkplacePlan !== true) return hidden;
  // A read (or a failed one) holds only for the words it read. Numbers that
  // did not come from the words stay in view while new words are typed.
  const aboutTheWords = stored.employerMatchSource === 'model' || (stored.employerMatchRatePct == null && stored.employerMatchLimitPct == null);
  if (aboutTheWords && clean(d.text) !== clean(stored.employerMatchText)) return hidden;
  const asks = matchAsks(stored);
  // The model's numbers with no read time: the words on file were not read (the
  // read failed, so the next save tries again). Claim no read, ask what is missing.
  if (stored.employerMatchSource === 'model' && !stored.employerMatchReadAt) return { ...hidden, askRate: asks.rate, askLimit: asks.limit };
  const line = matchReadLine(stored);
  return { line, askRate: asks.rate, askLimit: asks.limit, canEdit: line != null && !(asks.rate && asks.limit) };
}

const num = (v: string) => (v.trim() === '' ? null : Number(v));

/** The match keys Save sends. Nothing for no answer, so a skipped question never clears what is stored. */
export function matchUpdates(d: MatchDraft): {
  hasWorkplacePlan?: boolean;
  employerMatchText?: string | null;
  employerMatchRatePct?: number | null;
  employerMatchLimitPct?: number | null;
} {
  if (d.plan === '') return {};
  if (d.plan === 'no') return { hasWorkplacePlan: false };
  return {
    hasWorkplacePlan: true,
    employerMatchText: clean(d.text) || null,
    ...(d.numbersTouched ? { employerMatchRatePct: num(d.rate), employerMatchLimitPct: num(d.limit) } : {}),
  };
}

const outOf = (v: string, max: number) => {
  if (v.trim() === '') return false;
  const n = Number(v);
  return Number.isNaN(n) || n < 0 || n > max;
};

/** The numbers' problems, the same ranges the API holds them to. */
export function matchErrors(d: MatchDraft): { rate?: string; limit?: string } {
  if (d.plan !== 'yes' || !d.numbersTouched) return {};
  const e: { rate?: string; limit?: string } = {};
  if (outOf(d.rate, 200)) e.rate = 'Between 0 and 200';
  if (outOf(d.limit, 100)) e.limit = 'Between 0 and 100';
  return e;
}

/** The Settings row's value, or null for "Not set". */
export function matchSummary(p: StoredMatch | null | undefined): string | null {
  if (p?.hasWorkplacePlan !== true) return null;
  const rate = p.employerMatchRatePct ?? null;
  const limit = p.employerMatchLimitPct ?? null;
  if (rate === 0) return 'No match';
  if (rate != null && limit != null) return `${rate}% up to ${limit}% of pay`;
  if (rate != null) return `${rate}% of what you put in`;
  if (limit != null) return `Up to ${limit}% of pay`;
  return null;
}
