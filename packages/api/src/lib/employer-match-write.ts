import { maxEmployerAddPct, resolveProfile, type PersonalProfileRow } from "./profile-resolver.js";

/**
 * What a profile save writes for the employer match (spec §11). Pure: the
 * route reads the stored row, asks `matchTextToRead` whether to call the model,
 * and writes `matchColumns`.
 */

export const MATCH_TEXT_MAX = 300;
/** Some employers match more than a dollar per dollar. */
export const MATCH_RATE_MAX = 200;
export const MATCH_LIMIT_MAX = 100;

/** What the model read from the words (lib/employer-match-read.ts). */
export interface MatchRead {
  /** 0 for a plan that matches nothing. Null when the words do not say. */
  ratePct: number | null;
  limitPct: number | null;
}

/** The match keys a PATCH body may carry. `employerMatchPercent` is what clients before §11 send. */
export interface MatchBody {
  hasWorkplacePlan?: boolean | null;
  employerMatchText?: string | null;
  employerMatchRatePct?: number | null;
  employerMatchLimitPct?: number | null;
  employerMatchPercent?: number | null;
}

const MATCH_KEYS = ["hasWorkplacePlan", "employerMatchText", "employerMatchRatePct", "employerMatchLimitPct"] as const;

const inRange = (v: unknown, max: number) => v == null || (typeof v === "number" && v >= 0 && v <= max);

/** The first problem with the match keys, or null. */
export function matchBodyErrors(b: MatchBody): string | null {
  if (b.hasWorkplacePlan != null && typeof b.hasWorkplacePlan !== "boolean") return "Say whether you have a workplace retirement plan.";
  if (b.employerMatchText != null && (typeof b.employerMatchText !== "string" || b.employerMatchText.trim().length > MATCH_TEXT_MAX))
    return `Describe your employer match in ${MATCH_TEXT_MAX} characters or fewer.`;
  if (!inRange(b.employerMatchRatePct, MATCH_RATE_MAX)) return `The match rate must be between 0 and ${MATCH_RATE_MAX}%.`;
  if (!inRange(b.employerMatchLimitPct, MATCH_LIMIT_MAX)) return "The match limit must be between 0 and 100% of your pay.";
  if (!inRange(b.employerMatchPercent, 100)) return "Employer match must be between 0 and 100%.";
  return null;
}

const cleanText = (t: string | null | undefined) => (t == null ? null : t.trim() || null);
const hasNumbers = (b: MatchBody) => b.employerMatchRatePct !== undefined || b.employerMatchLimitPct !== undefined;

/**
 * The body in the new keys. A client from before §11 sends only the single
 * match: X > 0 is rate 100 up to X, 0 is a plan that matches nothing, null
 * clears the numbers. It is ignored when it equals what that client was shown
 * (the most the employer adds), so an old form re-saving "3%" for "50% up to
 * 6%" changes nothing. Null when the body carries nothing about the match.
 */
function normalize(stored: PersonalProfileRow | null | undefined, b: MatchBody): MatchBody | null {
  if (MATCH_KEYS.some((k) => b[k] !== undefined)) {
    const out: MatchBody = {};
    for (const k of MATCH_KEYS) if (b[k] !== undefined) (out as Record<string, unknown>)[k] = b[k];
    return out;
  }
  if (b.employerMatchPercent === undefined) return null;
  const x = b.employerMatchPercent;
  if (x === resolveProfile(null, stored).employerMatchPercent) return null;
  if (x === null) return { employerMatchRatePct: null, employerMatchLimitPct: null };
  // Over 100% of pay is no limit at all (quick import does not range-check it): a plan, numbers unknown.
  if (x > 100) return { hasWorkplacePlan: true, employerMatchRatePct: null, employerMatchLimitPct: null };
  return { hasWorkplacePlan: true, employerMatchRatePct: x > 0 ? 100 : 0, employerMatchLimitPct: x > 0 ? x : null };
}

/**
 * The text this save asks the model to read, or null. Only with a plan, text
 * that is not blank, no numbers in the body, numbers on file that are not the
 * user's, and text that changed or was never read.
 */
export function matchTextToRead(stored: PersonalProfileRow | null | undefined, body: MatchBody): string | null {
  const b = normalize(stored, body);
  if (!b || hasNumbers(b)) return null;
  const plan = b.hasWorkplacePlan !== undefined ? b.hasWorkplacePlan : (stored?.hasWorkplacePlan ?? null);
  if (plan !== true) return null;
  const text = b.employerMatchText !== undefined ? cleanText(b.employerMatchText) : cleanText(stored?.employerMatchText);
  if (!text) return null;
  if (resolveProfile(null, stored).employerMatchSource === "user") return null;
  return text !== cleanText(stored?.employerMatchText) || stored?.employerMatchReadAt == null ? text : null;
}

const col = (n: number | null) => (n == null ? null : String(n));

/**
 * The user_profiles columns to write. `read` is the model's answer when this
 * save read the text (null: the call failed), undefined when it did not.
 */
export function matchColumns(
  stored: PersonalProfileRow | null | undefined,
  body: MatchBody,
  read: MatchRead | null | undefined,
  now: Date,
): Record<string, unknown> {
  const b = normalize(stored, body);
  if (!b) return {};
  if (b.hasWorkplacePlan === false || b.hasWorkplacePlan === null) {
    // With no plan there is nothing to put in, so the contribution goes too.
    return {
      hasWorkplacePlan: b.hasWorkplacePlan, employerMatchText: null, employerMatchRate: null, employerMatchLimit: null,
      employerMatchSource: null, employerMatchReadAt: null, employerMatch: null, workplaceContribution: null,
    };
  }

  const was = resolveProfile(null, stored);
  let rate = was.employerMatchRatePct;
  let limit = was.employerMatchLimitPct;
  let source = was.employerMatchSource;
  let readAt: Date | null = stored?.employerMatchReadAt ?? null;
  const text = b.employerMatchText !== undefined ? cleanText(b.employerMatchText) : cleanText(stored?.employerMatchText);

  if (hasNumbers(b)) {
    if (b.employerMatchRatePct !== undefined) rate = b.employerMatchRatePct;
    if (b.employerMatchLimitPct !== undefined) limit = b.employerMatchLimitPct;
    source = rate != null || limit != null ? "user" : null;
    // The read time belongs to the model's numbers.
    readAt = null;
  } else if (read) {
    rate = read.ratePct;
    limit = read.limitPct;
    source = "model";
    readAt = now;
  } else if (read === null) {
    // A failed read keeps the numbers on file. No read time, so the next save of these words tries again.
    readAt = null;
  } else if (!text && source === "model") {
    rate = null;
    limit = null;
    source = null;
    readAt = null;
  }

  const cols: Record<string, unknown> = {};
  if (b.hasWorkplacePlan !== undefined) cols.hasWorkplacePlan = b.hasWorkplacePlan;
  if (b.employerMatchText !== undefined) cols.employerMatchText = text;
  return {
    ...cols,
    employerMatchRate: col(rate),
    employerMatchLimit: col(limit),
    employerMatchSource: source,
    employerMatchReadAt: readAt,
    // Kept equal to the most the employer adds, for clients from before §11.
    employerMatch: col(maxEmployerAddPct(rate, limit)),
  };
}
