import { tool } from "ai";
import { z } from "zod";
import { db } from "../../lib/db.js";
import { plans, planEdits } from "@lasagna/core";
import { eq, and } from "@lasagna/core";
import { uiPayloadSchema } from "../types.js";
import { resolvePlanGrounding } from "../../services/plan-grounding.js";
import { listUserScenarios, readLatestReady, readScenarioIdentity, versionSummaries } from "../../lib/scenario-store.js";
import { readScenarioDetail } from "../../lib/scenario-read.js";
import { env } from "../../lib/env.js";

// Read-only tool for a thread linked to a financial scenario (spec §12).
// Grounds the agent in the latest ready version's computed sections so its
// answers reconcile with the scenario page. Scoped by readScenarioIdentity: the
// household's Default to any member, any other scenario to its author only.
// Chat never writes a plan (the scenario pages do). Separate from
// createPlanTools, which serves the LEGACY `plans` table.
export function createFinancialPlanTools(
  tenantId: string,
  userId: string,
  financialPlanId: string,
) {
  return {
    get_financial_plan: tool({
      description:
        "Returns THIS plan's stored figures (success rate, verdict, retirement age, drawdown, allocation, net worth). Call this FIRST for any question about the plan and use ONLY these numbers — never recompute or invent.",
      // No-arg tool: the plan id is bound server-side to the thread's plan, so
      // the model never supplies (and can't request) a plan id. AI SDK v6 still
      // requires an inputSchema; an empty object is valid.
      inputSchema: z.object({}),
      // @ts-ignore
      execute: async () => {
        const grounding = await resolvePlanGrounding(tenantId, userId, financialPlanId);
        if (!grounding) return { error: "Plan not found" };
        return grounding;
      },
    }),
  };
}

/** Said once: the tool's description and the system prompt both use it. */
export const SCENARIOS_IN_CHAT =
  "Scenarios are written on the Financial scenarios page, never in chat: when someone asks to change one, tell them to use Update with feedback or Fork there.";

// The household's financial scenarios, read-only, on every thread (spec §12,
// decision 13). The Default is listed as "default". Reads never call a model.
export function createScenarioTools(tenantId: string, userId: string) {
  return {
    get_financial_scenario: tool({
      description: `Read the household's financial scenarios: the Default scenario (id "default", their plan) and the ones this person wrote. With no id, lists them. With an id and an optional version, returns that version's figures, and its plan: whatToDoNow (this month's actions with their monthly amounts), currentPhase (where the money goes now, by account) and laterPhases. For "what does my plan want me to do", "what should I do this month" or any question about their plan, call it with id "default" and answer from plan.whatToDoNow and plan.currentPhase. Use only these numbers. ${SCENARIOS_IN_CHAT}`,
      inputSchema: z.object({
        id: z.string().optional(),
        version: z.number().int().optional(),
      }),
      // @ts-ignore
      execute: async ({ id, version }: { id?: string; version?: number }) => {
        if (!id) {
          const [system, mine] = await Promise.all([
            readScenarioIdentity(tenantId, userId, "default"),
            listUserScenarios(tenantId, userId),
          ]);
          const [systemLatest, sums] = await Promise.all([
            system ? readLatestReady(system.id) : null,
            versionSummaries(mine.map((p) => p.id)),
          ]);
          return {
            scenarios: [
              ...(systemLatest ? [{ id: "default", title: "Default scenario", latestVersion: systemLatest.version }] : []),
              ...mine.map((p) => ({ id: p.id, title: p.title, latestVersion: sums.get(p.id)?.readyVersions[0] ?? null })),
            ],
          };
        }
        const detail = await readScenarioDetail(tenantId, userId, id, version);
        const notWritten = { error: "The Default plan is not written yet. Answer from get_financial_path and get_spending_summary, and say their plan is still being written." };
        if (!detail) return id === "default" ? notWritten : { error: "Scenario not found" };
        if (detail !== "missing-version" && !detail.shown && detail.isDefault && version === undefined) return notWritten;
        if (detail === "missing-version" || !detail.shown) return { error: "Version not found" };
        const v = detail.shown;
        const r = v.retirement;
        const doc = v.plan;
        const phase = doc?.phases[doc.currentPhase];
        const months = (p: { startsMonth: string; endsMonth: string | null }) => (p.endsMonth ? `${p.startsMonth} to ${p.endsMonth}` : `${p.startsMonth} on`);
        // The corrections the plan proposed and the household has not answered. Apply-then-tell, the plan's figures
        // count them as accepted while the journey and the other tools read the data as it is.
        // Loaded here so every module that builds chat's tools does not load the suggestion editors with it.
        const { listPending } = await import("../../lib/plan-suggestions.js");
        const pendingReasons = doc ? [...new Map((await listPending(tenantId)).map((it) => [it.suggestionId, it.reason])).values()] : [];
        return {
          title: detail.title,
          scenario: detail.scenario,
          version: v.version,
          reason: v.reason,
          changes: v.changes,
          headline: v.headline,
          monthly: v.monthly
            ? {
                summary: v.monthly.summary,
                groups: v.monthly.groups.map((g) => ({ title: g.title, totalMonthly: g.totalMonthly })),
                timeline: v.monthly.timeline,
              }
            : null,
          retirement: r
            ? {
                successRate: r.readiness.successRate,
                medianLastsToAge: r.readiness.medianLastsToAge,
                retirementAge: r.readiness.retirementAge,
                planThroughAge: r.readiness.planThroughAge,
                thingsToWatch: r.thingsToWatch,
              }
            : null,
          // The plan as its page shows it: what to do now (with the amounts), the phase they are in, the ones after.
          ...(doc
            ? {
                plan: {
                  summary: doc.summary,
                  whereTheyAre: doc.positionLine,
                  whatToDoNow: doc.nowSteps.map((n) => ({ title: n.title, detail: n.detail, amountMonthly: n.amountMonthly })),
                  currentPhase: phase
                    ? {
                        title: phase.title,
                        focus: phase.focus,
                        months: months(phase),
                        endsWhen: phase.endsLine,
                        monthlyToPutToWork: phase.freeCash,
                        groups: phase.groups.map((g) => ({ title: g.title, totalMonthly: g.totalMonthly, allocations: g.allocations.map((a) => ({ amountMonthly: a.amountMonthly, account: a.account })) })),
                      }
                    : null,
                  laterPhases: doc.phases.slice(doc.currentPhase + 1).map((p) => ({ title: p.title, months: months(p), monthlyToPutToWork: p.freeCash })),
                  ...(pendingReasons.length > 0
                    ? {
                        pendingSuggestions: {
                          countedInPlan: env.SUGGESTIONS_MODE === "apply-then-tell",
                          note: env.SUGGESTIONS_MODE === "apply-then-tell"
                            ? "The plan's figures count these corrections as if the household accepted them. The journey and the other tools do not. When a figure differs between them, give both: today's figure, and the plan's if they accept the correction."
                            : "The plan's figures do not count these corrections until the household accepts them.",
                          items: pendingReasons,
                        },
                      }
                    : {}),
                },
              }
            : {}),
        };
      },
    }),
  };
}

export function createPlanTools(tenantId: string) {
  return {
    get_plan: tool({
      description: "Get a plan's current content",
      parameters: z.object({
        planId: z.string().uuid(),
      }),
      // @ts-ignore
      execute: async ({ planId }) => {
        const [plan] = await db
          .select()
          .from(plans)
          .where(and(eq(plans.id, planId), eq(plans.tenantId, tenantId)));

        if (!plan) {
          return { error: "Plan not found" };
        }

        return {
          id: plan.id,
          type: plan.type,
          title: plan.title,
          status: plan.status,
          content: plan.content ? JSON.parse(plan.content) : null,
          inputs: plan.inputs ? JSON.parse(plan.inputs) : null,
        };
      },
    }),

    update_plan_content: tool({
      description:
        "Update a plan's content with new UI blocks. Creates edit history.",
      parameters: z.object({
        planId: z.string().uuid(),
        content: uiPayloadSchema,
        changeDescription: z.string().optional(),
      }),
      // @ts-ignore
      execute: async ({ planId, content, changeDescription }) => {
        // Get current plan
        const [plan] = await db
          .select()
          .from(plans)
          .where(and(eq(plans.id, planId), eq(plans.tenantId, tenantId)));

        if (!plan) {
          return { error: "Plan not found" };
        }

        // Save edit history
        if (plan.content) {
          await db.insert(planEdits).values({
            planId,
            tenantId,
            editedBy: "agent",
            previousContent: plan.content,
            changeDescription,
          });
        }

        // Update plan (include tenant scope for defense-in-depth)
        await db
          .update(plans)
          .set({ content: JSON.stringify(content) })
          .where(and(eq(plans.id, planId), eq(plans.tenantId, tenantId)));

        return { success: true, planId };
      },
    }),

    create_plan: tool({
      description: "Create a new plan",
      parameters: z.object({
        type: z.enum(["net_worth", "retirement", "debt_payoff", "custom"]),
        title: z.string(),
      }),
      // @ts-ignore
      execute: async ({ type, title }) => {
        const [newPlan] = await db
          .insert(plans)
          .values({
            tenantId,
            type,
            title,
            status: "draft",
          })
          .returning({ id: plans.id });

        return { planId: newPlan.id };
      },
    }),
  };
}
