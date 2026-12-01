import { readUserPersonalProfile, upsertSplitProfile, isAdultOn, type ProfileInput } from "../profile-resolver.js";
import { matchBodyErrors, matchColumns, matchTextToRead, type MatchBody, type MatchRead } from "../employer-match-write.js";

export type FinancialProfileBody = ProfileInput & MatchBody;

function splitMatch(body: FinancialProfileBody): { rest: ProfileInput; match: MatchBody } {
  const {
    hasWorkplacePlan, employerMatchText, employerMatchRatePct, employerMatchLimitPct, employerMatchPercent, ...rest
  } = body;
  return { rest, match: { hasWorkplacePlan, employerMatchText, employerMatchRatePct, employerMatchLimitPct, employerMatchPercent } };
}

/** The route's first refusal of a financial-profile PATCH body, or null. */
export function financialProfileError(body: FinancialProfileBody): string | null {
  if (body.dateOfBirth && !isAdultOn(body.dateOfBirth))
    return "You need to be 18 or older to use LasagnaFi.";
  const contribution = body.workplaceContributionPercent;
  if (contribution != null && !(typeof contribution === "number" && contribution >= 0 && contribution <= 100))
    return "Your contribution must be between 0 and 100% of your pay.";
  return matchBodyErrors(splitMatch(body).match);
}

/**
 * Write a checked body: household fields to the tenant's row, personal fields
 * to this user's own profile. `readMatch` is the model read of the employer
 * match in the user's words; without it no text is read. Returns what was read
 * (undefined: no read, null: the read failed).
 */
export async function applyFinancialProfile(
  tenantId: string,
  userId: string,
  body: FinancialProfileBody,
  readMatch?: (text: string) => Promise<MatchRead | null>,
): Promise<{ read: MatchRead | null | undefined }> {
  const { rest, match } = splitMatch(body);
  const stored = await readUserPersonalProfile(tenantId, userId);
  const text = readMatch ? matchTextToRead(stored, match) : null;
  const read = text ? await readMatch!(text) : undefined;
  await upsertSplitProfile(tenantId, userId, rest, matchColumns(stored, match, read, new Date()));
  return { read };
}
