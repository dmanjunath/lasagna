import { z } from "zod";
import { llmGenerateObject } from "./llm.js";
import { getModel } from "../agent/index.js";
import { MATCH_LIMIT_MAX, MATCH_RATE_MAX, type MatchRead } from "./employer-match-write.js";

export type { MatchRead } from "./employer-match-write.js";

/**
 * The employer match in the user's own words, read by the fast model into the
 * two numbers the app works from (spec §11): how much of each dollar they put
 * in the employer matches (rate) and up to what percent of pay (limit). Called
 * only from a save of the profile (routes/settings.ts), never on a read.
 */


const readSchema = z.object({
  ratePct: z.number().nullable().describe("Percent of each dollar they put in that the employer matches, or null if not stated."),
  limitPct: z.number().nullable().describe("Up to what percent of their pay the employer matches, or null if not stated."),
  noMatch: z.boolean().describe("True when the words say the employer does not match at all."),
  unreadable: z.boolean().describe("True when the words do not describe an employer match."),
});
type RawRead = z.infer<typeof readSchema>;

const SYSTEM_PROMPT = `You read how someone describes their employer's match on their workplace retirement plan, and answer with two numbers.

ratePct is how much of each dollar they put in the employer adds, as a percent. "Half of what I put in" and "50 cents on the dollar" are 50. "Dollar for dollar" is 100.
limitPct is up to what percent of their pay the employer matches. "Up to 6% of my salary" is 6.

A plain "6% match" or "they match 6%", with nothing else said, means 100% up to 6%: ratePct 100, limitPct 6.
A tiered match such as "100% of the first 3% and 50% of the next 2%" is answered as the single rate and limit that give the same most the employer adds over the same limit: 80% up to 5%.
Never guess a number the words do not give. Leave it null.
noMatch is true when they say the employer does not match. unreadable is true when the words are not about an employer match at all.`;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The read runs inside a save, so it gives up rather than hold the form. */
export const MATCH_READ_TIMEOUT_MS = 8000;

/** The model's answer as the two numbers, each dropped to null outside its range. */
export function normalizeMatchRead(raw: RawRead): MatchRead {
  if (raw.unreadable) return { ratePct: null, limitPct: null };
  if (raw.noMatch || raw.ratePct === 0) return { ratePct: 0, limitPct: null };
  const rate = raw.ratePct != null && raw.ratePct > 0 && raw.ratePct <= MATCH_RATE_MAX ? round2(raw.ratePct) : null;
  const limit = raw.limitPct != null && raw.limitPct > 0 && raw.limitPct <= MATCH_LIMIT_MAX ? round2(raw.limitPct) : null;
  return { ratePct: rate, limitPct: limit };
}

/**
 * One fast-model call. The text is scrubbed with the tenant's alias map on the
 * way out (lib/llm.ts), and the answer is numbers only, so it is not descrubbed.
 * Null when the call fails: nothing is read, and the next save tries again.
 */
export async function readEmployerMatch(tenantId: string, text: string): Promise<MatchRead | null> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), MATCH_READ_TIMEOUT_MS);
  try {
    const { object } = await llmGenerateObject({ tenantId, source: "match-read", descrubOutput: false }, {
      model: getModel("fast"),
      schema: readSchema,
      system: SYSTEM_PROMPT,
      prompt: text,
      temperature: 0,
      // The fast model reasons on this same budget (see card-carry-check.ts).
      maxOutputTokens: 600,
      abortSignal: timeout.signal,
      maxRetries: 0,
    });
    return normalizeMatchRead(object);
  } catch (e) {
    console.error("[match-read] model call failed:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
