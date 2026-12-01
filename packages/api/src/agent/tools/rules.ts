import { tool } from "ai";
import { z } from "zod";
import { RULE_TOPICS, rulesFor, type RuleTopic } from "../../lib/financial-rules.js";

/**
 * Read-only lookup of the domain rules (lib/financial-rules.ts): contribution
 * limits, Roth IRA income limits, tax brackets, RMDs and the planning order,
 * each with its year and official source. Shared by chat and the plan writer.
 */
export const GET_RULES_DESCRIPTION =
  "Look up the rules and limits we plan with, each with its year and official source: topic contribution_limits (401(k)/403(b)/457, IRA, HSA, SEP IRA, solo 401(k), Roth IRA income limits), tax (brackets, standard deduction, long-term gains bands, the Social Security wage base), retirement_income (Social Security taxation), rmd (required minimum distributions), or planning (the order money goes, the high-interest rate, emergency fund months, which accounts fit which kind of work). Or an accountType: 401k, ira, roth_ira, hsa, sep_ira, solo_401k.";

export const getRulesInput = z.object({
  topic: z.enum(RULE_TOPICS as unknown as [RuleTopic, ...RuleTopic[]]).optional(),
  accountType: z.enum(["401k", "ira", "roth_ira", "hsa", "sep_ira", "solo_401k"]).optional(),
});

export async function getRules(input: z.infer<typeof getRulesInput>) {
  return rulesFor(input);
}

export function createRulesTools() {
  return {
    get_rules: tool({ description: GET_RULES_DESCRIPTION, inputSchema: getRulesInput, execute: getRules }),
  };
}
