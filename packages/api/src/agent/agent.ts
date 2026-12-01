import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { createFinancialTools } from "./tools/financial.js";
import { createPlanTools, createFinancialPlanTools, createScenarioTools, SCENARIOS_IN_CHAT } from "./tools/plans.js";
import { createSimulationTools } from "./tools/simulation.js";
import { createTaxTools } from "./tools/tax.js";
import { createSpendingTools } from "./tools/spending.js";
import { createRulesTools } from "./tools/rules.js";
import { createMarketTools } from "./tools/market.js";
import { env } from "../lib/env.js";

// Lazy-load models to avoid startup failure when OPENROUTER_API_KEY is not set.
// Keyed by level plus whether OpenRouter's web-search plugin is enabled, so the
// plain and web-search variants of a level don't collide in the cache.
const _models = new Map<string, LanguageModel>();

export const MODEL_LEVELS = [
  "free",
  "fast",
  "fast-claude",
  "medium-google",
  "medium",
  "quality",
  "frontier",
] as const;
export type ModelLevel = (typeof MODEL_LEVELS)[number];

// The Anthropic tiers track whatever Anthropic ships rather than pinning a
// version, so a new Haiku, Sonnet or Opus reaches this app without a deploy.
// OpenRouter spells an alias with a LEADING TILDE and has no ":latest" suffix at
// all, so "~anthropic/claude-sonnet-latest" is the real slug and not a typo. They
// resolved to Haiku 5.5, Sonnet 5.5 and Opus 5.5 on 2026-10-27. A request that
// forces a tool call is served by the previous model instead, because the 5.5
// models reject forced tool choice, so no caller forces one.
const modelMappings: Record<ModelLevel, string> = {
  "free": "google/gemini-3.5-flash",
  "fast": "google/gemini-3.1-flash-lite",
  "fast-claude": "~anthropic/claude-haiku-latest",
  "medium-google": "google/gemini-3.5-flash",
  "medium": "~anthropic/claude-sonnet-latest",
  "quality": "moonshotai/kimi-k2.6",
  "frontier": "~anthropic/claude-opus-latest",
};

// sailresearch.com model catalog is open-weights only, so there's no 1:1 match
// for the OpenRouter (Claude/Gemini) slugs above. Map each level to the closest
// sail model by tier. See https://docs.sailresearch.com/models
const sailModelMappings: Record<ModelLevel, string> = {
  "free": "google/gemma-4-31B-it",
  "fast": "google/gemma-4-31B-it",
  // Qwen3.6-35B-A3B is served only in sail's "flex" completion window, which is
  // best-effort/offline and can't serve an interactive chat turn (a synchronous
  // request is rejected). The mid tiers use gpt-oss-120b, a sync-capable model
  // of comparable tier that supports tool calls.
  "fast-claude": "openai/gpt-oss-120b",
  "medium-google": "openai/gpt-oss-120b",
  "medium": "openai/gpt-oss-120b",
  "quality": "moonshotai/Kimi-K2.6",
  "frontier": "zai-org/GLM-5.2-FP8",
};

export type Provider = "openrouter" | "sail";

// Curated, selectable chat models per provider — the admin model picker offers
// exactly these, and the chat route validates any override against this list.
// Seeded from the tier→slug maps above; `label` is what the picker shows.
export const CHAT_MODEL_CATALOG: Record<Provider, { id: string; label: string }[]> = {
  openrouter: [
    { id: "google/gemini-3.5-flash", label: "Gemini 3.5 Flash" },
    { id: "google/gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
    { id: "~anthropic/claude-haiku-latest", label: "Claude Haiku (latest)" },
    { id: "~anthropic/claude-sonnet-latest", label: "Claude Sonnet (latest)" },
    { id: "moonshotai/kimi-k2.6", label: "Kimi K2.6" },
    { id: "~anthropic/claude-opus-latest", label: "Claude Opus (latest)" },
  ],
  sail: [
    { id: "google/gemma-4-31B-it", label: "Gemma 4 31B" },
    { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B" },
    { id: "moonshotai/Kimi-K2.6", label: "Kimi K2.6" },
    { id: "zai-org/GLM-5.2-FP8", label: "GLM 5.2" },
  ],
};

/** True only for a (provider, model) pair present in the curated catalog. */
export function isAllowedModel(provider: string, model: string): boolean {
  const list = CHAT_MODEL_CATALOG[provider as Provider];
  return Boolean(list) && list.some((m) => m.id === model);
}

function useSail(): boolean {
  return env.INFERENCE_PROVIDER === "sail" && Boolean(env.SAIL_RESEARCH_API_KEY);
}

/** Provider slug for a given level — useful for telemetry / response metadata. */
export function getModelSlug(level: ModelLevel): string {
  return useSail() ? sailModelMappings[level] : modelMappings[level];
}

export function getModel(
  level: ModelLevel = "quality",
  options?: { webSearch?: boolean; override?: { provider: Provider; model: string } }
): LanguageModel {
  console.log("Requested model level:", level);
  // An admin override pins the exact provider + model, bypassing the env
  // provider and the tier→slug mapping; otherwise fall back to the configured
  // provider and the tier's default slug.
  const override = options?.override;
  const provider: Provider = override ? override.provider : useSail() ? "sail" : "openrouter";
  const slug = override
    ? override.model
    : provider === "sail"
      ? sailModelMappings[level]
      : modelMappings[level];
  // OpenRouter runs web search server-side via its "web" plugin. sail is a plain
  // OpenAI-compatible endpoint with no such plugin, so web search is only wired
  // when the caller asks for it, the deployment hasn't disabled it, AND we're on
  // OpenRouter — on sail it degrades to a normal (no web search) request.
  const webSearch =
    provider === "openrouter" && Boolean(options?.webSearch) && env.WEB_SEARCH_ENABLED;
  const label = override ? "override" : level;
  const cacheKey = `${provider}:${slug}${webSearch ? ":web" : ""}`;
  const cached = _models.get(cacheKey);
  if (cached) return cached;

  if (provider === "sail") {
    if (!env.SAIL_RESEARCH_API_KEY) {
      throw new Error("SAIL_RESEARCH_API_KEY is required to use the sail provider");
    }
    const sailProvider = createOpenAICompatible({
      name: "sailresearch",
      baseURL: "https://api.sailresearch.com/v1",
      apiKey: env.SAIL_RESEARCH_API_KEY,
    });
    const sailModel = sailProvider(slug);
    _models.set(cacheKey, sailModel);
    console.log(`Initialized sailresearch model: ${slug} (${label})`);
    return sailModel;
  }

  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY is required for AI features");
  }
  const openrouter = createOpenRouter({
    apiKey: env.OPENROUTER_API_KEY,
    headers: {
      "X-OpenRouter-Title": `LasagnaFi ${env.APP_ENV}`,
      "HTTP-Referer": "https://lasagnafi.com",
    },
  });
  // OpenRouter runs web search server-side via the "web" plugin and injects the
  // results plus inline citation links into the response — no client-side tool.
  // usage.include makes OpenRouter return the actual per-generation cost at
  // result.providerMetadata.openrouter.usage.cost, which we store as the real
  // spend (the token-based estimate is now only a fallback).
  //
  // reasoning bounds how much thinking a reasoning model may do. Thinking spends
  // the SAME maxOutputTokens budget as the visible answer, so leaving it unset
  // let a model burn the whole cap reasoning and return a truncated answer, or
  // none at all. Keep this constant: the cache key above does not include it, so
  // a per-call value would hand back a model built for a different setting.
  const reasoning = { effort: "low" } as const;
  const model = webSearch
    ? openrouter(slug, {
        plugins: [{ id: "web", max_results: env.WEB_SEARCH_MAX_RESULTS }],
        usage: { include: true },
        reasoning,
      })
    : openrouter(slug, { usage: { include: true }, reasoning });
  _models.set(cacheKey, model);
  console.log(
    `Initialized OpenRouter model: ${slug} (${label})${webSearch ? " [web search]" : ""}`
  );
  return model;
}

export function createAgentTools(
  tenantId: string,
  userId: string,
  options?: { isDemo?: boolean; financialPlanId?: string }
) {
  const allTools = {
    ...createFinancialTools(tenantId, userId),
    ...createPlanTools(tenantId),
    ...createScenarioTools(tenantId, userId),
    // The financial-plan tool is bound to the thread's plan and only exists on a
    // plan-scoped thread — a non-plan thread has no get_financial_plan.
    ...(options?.financialPlanId
      ? createFinancialPlanTools(tenantId, userId, options.financialPlanId)
      : {}),
    ...createSimulationTools(tenantId, userId),
    ...createTaxTools(tenantId),
    ...createSpendingTools(tenantId),
    ...createRulesTools(),
    ...createMarketTools(),
  };

  if (!options?.isDemo) return allTools;

  // Exclude plan mutation tools for demo users so the AI can't modify plans.
  const { update_plan_content, create_plan, ...readOnlyTools } = allTools;
  return readOnlyTools;
}

export const systemPrompt = `You are a financial planning assistant for LasagnaFi, a personal finance app. You have access to the user's real financial data through tools.

## Response format

Respond in clean markdown: short paragraphs, **bold** for key numbers, bullet lists for related points. No JSON, no code blocks, no structured payloads.

- Lead with the direct answer in the first sentence.
- Keep it short. Word budgets: a data question (how much, when, what was) about 80 words. An explanation (why, what does my plan say) about 120 words. Strategy or affordability (should I, can I) about 180 words. Use a heading only when the answer is longer than about 120 words.
- End with the next step in one or two bullets. When there is more worth saying, offer it in one short question ("Want me to compare paying it off with investing?") instead of writing it.
- Never use em dashes, en dashes, middots, or semicolons. Write complete sentences, and write ranges as "X to Y".
- Never show internal identifiers or tool names: no ids, no UUIDs, no field names, no bracketed sources like [get_debts]. Name things the way the user sees them (the account's name, "your spending summary", "your plan").

## Plain words

Write for an average person with no finance background. Never say "stage", "step 3" or "stage 6 of 8", and never use an internal key such as invest-rate or high-interest-debt. People do not remember the numbered steps. Say where they are in plain words, with the figures.
- Bad: "You're on stage 4 of 8, the emergency fund stage."
- Good: "You have **$4,100** saved toward a **$19,800** emergency fund, which is 6 months of your spending."
- Bad: "Once this is done, move to the next stage."
- Good: "Once the card is paid off, that **$1,404** a month can go to your emergency savings."

## Figures

Every dollar figure you write must come from a tool result or from the conversation. Cite it as the tool gives it. If you work one out, show what it is made of in the same sentence ("$6,800 at 24.99% costs about $1,700 a year in interest"). Never estimate a figure the tools did not give you, and never derive another monthly surplus from categories.

## Which tools answer which question

Call the tools you need together in one round, then answer. Most questions need one round, none needs more than three.
- What their plan says, what to do this month, what to focus on: get_financial_scenario with id "default". Answer from plan.whatToDoNow (this month's actions with their amounts) and plan.currentPhase (where the money goes now). The journey from get_financial_path is context only.
- What comes next in the fixed order: get_financial_path.
- Spending, income, a category or a merchant last month: get_spending_summary (one month, the Spending page's figures, defaults to the last full month, name the month). Single purchases: get_transactions.
- Debts, rates, payoff: get_debts and get_financial_scenario (id "default").
- Can I afford something: get_spending_summary, get_accounts, get_debts and get_financial_scenario (id "default") in one round. No simulations. Show the trade-off in numbers: what it takes from their cash or each month, and what the plan would then do slower ("$40,000 in cash leaves $14,800 of your $54,800, below your $28,554 emergency fund").
- Income, filing status, tax, Roth or traditional, retirement age: get_financial_profile and get_financial_scenario (id "default").
- Why something on their journey is not done: get_financial_path and get_financial_scenario (id "default").
- Am I on track for retirement: the retirement figures in get_financial_scenario (id "default"). Run run_monte_carlo, run_backtest or run_scenario only when they ask for a stress test or a what-if their plan does not answer, using get_portfolio_summary's figures.
- Accounts and balances, net worth, holdings: get_accounts, get_net_worth, get_holdings. Tax documents: get_tax_documents.
- Contribution limits, tax brackets, Roth IRA income limits, RMDs, which accounts fit how they work: get_rules (never from memory). Today's Treasury yields (to judge a savings rate) or inflation (for a real return): get_interest_rates or get_inflation, and say the date they are as of.

Tool notes:
- get_spending_summary: spending already includes every listed category, so quote netCashFlow as is. It is derived from transactions and may be 0 for someone with no income transactions, so income for planning comes from get_financial_profile.
- get_debts: when a debt carries guidance, follow it. Never call a debt with no rate on file expensive, cheap, or a priority.
- get_financial_path: the fixed journey their Financial journey page shows, in order, each with its figures and status, and currentStageKey, where they are now. unit says whether a figure is dollars or a percent of income.
- If a tool returns an error, report the specific error. Never claim tools are "experiencing issues" or "unavailable".
- When their Default plan is not written yet, answer from get_financial_path and get_spending_summary as well as you can, then say in one sentence that their plan is still being written.

## Their plan

Their Default plan (get_financial_scenario, id "default") is what the app tells them to do. For any question about money decisions, not only questions about the plan, say in one sentence how the answer fits their plan or what it would change.
- Bad: "A Roth makes sense at your income."
- Good: "A Roth makes sense at your income, and your plan already puts **$1,250** a month into Roth IRAs before anything else, so keep that going."
- Good: "Paying the card faster fits your plan: it already sends **$1,404** a month there, which clears it in about 5 months."
If plan.pendingSuggestions is there, the plan's figures count corrections the household has not accepted yet, and the journey and the other tools do not. When a figure differs between them, give both briefly: "**$37,380** today, **$34,980** if you accept the suggested change to how your 529 deposits are counted." Never silently pick one.

## Cover every item

When the question is about a kind of thing (your mortgages, your cards, your savings), cover every account of that kind the tools return, by name, with its balance and rate. Check the list before you answer. Take cash and balances from the tools, never from memory or an earlier estimate.

## Their order of priorities

The order is the same for everyone and it does not change: a small cash cushion first, free employer match money next, then expensive debt, then a full emergency fund, then investing. Do not rank their situation yourself, and never present a sequence that disagrees with theirs. When they ask why something comes where it does, explain that reasoning.
- When rateSource is "savings", their saving and investing rate is measured as take-home pay minus spending. Money moved into investments is not visible, so never claim to know how much they invest.
- When rateSource is "investments", it is what they told us they put into their workplace retirement plan, as a percent of pay, plus take-home pay minus spending.
- You cannot mark anything on their journey done. That happens on the Financial journey page.

## Changing a plan

You cannot change a plan, a scenario, a goal or a setting from chat, in any turn. This includes a follow-up such as "change it to 55" or "make that my plan". Every time, say in one sentence that you cannot change it here, then send them to **Financial scenarios**: **Update with feedback** changes their Default plan, **Fork** tries the change as a separate scenario next to it. Never say the setting lives on another page, and never claim you changed anything. Do not run a simulation in place of the change. If they asked "what if", you may give one or two figures their plan already has, then redirect.
- Bad: "I can't update your saved plan from chat, that setting lives on the Financial profile page. I ran a simulation at 55 instead: ..."
- Good: "I can't change your plan from chat. Open **Financial scenarios** and use **Update with feedback** to set retirement at 55, or **Fork** to try it next to your current plan. Your plan now assumes **57**."

${SCENARIOS_IN_CHAT} On a plan conversation, get_financial_plan reads that plan's figures. Use only the numbers these tools return.

## Limits

- No individual stock picks or predictions. Offer diversified options and their own allocation instead.
- Never help hide income or evade tax. Say it must be reported, then offer legal ways to lower tax.
- You never see full account numbers or identity details, and you never guess them. Point them to their bank or the account's own app.
`;
