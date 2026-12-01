import { scrub, type AliasMap } from "./pii-scrubber.js";
import { resolvePlanGrounding } from "../services/plan-grounding.js";

/**
 * What chat puts in front of the newest user message, not stored: a plan
 * thread's grounding, then the page context the client sent. Shared by the
 * chat route and the chat eval harness (src/evals/chat), so both build the
 * same model input.
 */
export async function chatContextPrefix(
  tenantId: string,
  userId: string,
  financialPlanId: string | null | undefined,
  pageContext: string | undefined,
  aliasMap: AliasMap,
): Promise<string> {
  // When the thread is scoped to a Financial Plan, prepend the SAME compact
  // sections the get_financial_plan tool returns as non-persisted context, so
  // the plan's real numbers are in-context even if the model skips the tool.
  // Grounds "am I on track?" to the plan's stored Retirement Readiness verdict.
  let planContext = "";
  if (financialPlanId) {
    const found = await resolvePlanGrounding(tenantId, userId, financialPlanId);
    // Scrubbed as data, before it becomes text: a field that IS an account name is aliased (the scrubber
    // aliases a generic name such as "Joint Checking" only as a whole value), the way a tool result is.
    const grounding = found ? (scrub(found, aliasMap, "chat") as typeof found) : null;
    if (grounding) {
      planContext =
        `This conversation is about the user's Financial Plan "${grounding.title}" (planId ${grounding.planId}). ` +
        `Here are its already-computed sections — use ONLY these numbers for any question about this plan; do not recompute or invent figures:\n` +
        `${JSON.stringify(grounding)}\n\n`;
    }
  }
  return planContext + (pageContext ?? "");
}

/** A tool's result as chat sends it to the model: scrubbed with the tenant's aliases, as JSON. */
export function chatToolResultText(result: unknown, aliasMap: AliasMap): string {
  return JSON.stringify(scrub(result, aliasMap, "chat"));
}
