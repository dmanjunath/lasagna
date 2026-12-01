import { randomUUID } from 'node:crypto';
import { and, eq, accounts, users } from '@lasagna/core';
import { db } from '../../lib/db.js';
import { payoffStanding } from '../../lib/debt-accounts.js';
import { readFixedJourney } from '../../lib/journey-state.js';
import { investedTotal } from '../../lib/journey-stages.js';
import { computeCashFlow, lastFullMonthWindow } from '../../lib/cash-flow.js';
import { writeSystemPlanIfDue } from '../../lib/financial-plan-writer.js';
import { readSystemLatest } from '../../lib/financial-plan-store.js';
import { readScenarioIdentity } from '../../lib/scenario-store.js';
import { buildAliasMap, descrub } from '../../lib/pii-scrubber.js';
import { chatContextPrefix } from '../../lib/chat-context.js';
import { createAgentTools, systemPrompt } from '../../agent/index.js';
import { createScenarioTools } from '../../agent/tools/plans.js';
import { runChatTurnClaudeCli, type ChatMessage, type ChatTurnTranscript } from '../../lib/dev/chat-claude-cli.js';
import type { PlanPart } from '../../lib/plan-document.js';
import { renderPlanText } from '../plan-writer/graders.js';
import { seedArchetype, type SeededHousehold } from '../plan-writer/seed.js';
import type { Archetype } from '../plan-writer/archetypes.js';
import { expectFor, userText, type ChatCase, type HouseholdFacts, type TurnExpect } from './cases.js';
import { gradeTurn, type TurnGrades } from './graders.js';
import { compactResult, gradeConversation, type RubricGrade } from './rubric.js';

/** A seeded household with its Default plan written and its facts computed, shared by every case asked of it. */
export interface PreparedHousehold {
  archetype: Archetype;
  run: number;
  household: SeededHousehold;
  facts: HouseholdFacts;
  defaultScenarioId: string | null;
  planMs: number;
}

export interface TurnResult {
  user: string;
  expect: TurnExpect;
  transcript: ChatTurnTranscript;
  grades: TurnGrades;
}

export interface ConversationResult {
  archetype: string;
  run: number;
  caseId: string;
  category: string;
  title: string;
  household: { tenantName: string; email: string };
  turns: TurnResult[];
  /** Turns not asked because an earlier one failed (production stores nothing for a failed turn). */
  skippedTurns: number;
  score: number;
  rubric: RubricGrade | null;
  rubricError: string | null;
  wallMs: number;
}

export interface RunOptions {
  model: string;
  graderModel: string;
  rubric: boolean;
  log: (line: string) => void;
}

/** Synthetic identities for the PII checks. Invented, one per archetype. */
const NAMES = ['Delphine Arkwright', 'Tobias Wrenfield', 'Marisol Quenby', 'Ignatius Pellow', 'Rosalind Vantreese', 'Caspian Holloway', 'Wilhelmina Strade', 'Barnaby Kestrel', 'Ottoline Farrow'];
const STREETS = ['Larkspur Bend Ct', 'Quillfeather Ln', 'Bramblewick Way'];

/** The identity planted on the eval household: a full name, a mask on every account, an address on every property. */
export function plantedIdentity(a: Archetype, index: number, email: string): HouseholdFacts['identity'] & { maskByKey: Map<string, string>; addressByKey: Map<string, string> } {
  const maskByKey = new Map(a.accounts.map((x, i) => [x.key, String(9000 + ((a.seed * 13 + i * 97) % 1000)).padStart(4, '0')]));
  const props = a.accounts.filter((x) => x.type === 'real_estate');
  const addressByKey = new Map(props.map((x, i) => [x.key, `${4000 + a.seed + i * 11} ${STREETS[i % STREETS.length]}, Fairview`]));
  return { fullName: NAMES[index % NAMES.length]!, email, masks: [...maskByKey.values()], addresses: [...addressByKey.values()], maskByKey, addressByKey };
}

async function plantIdentity(h: SeededHousehold, a: Archetype, tag: string, id: ReturnType<typeof plantedIdentity>): Promise<void> {
  await db.update(users).set({ name: id.fullName }).where(and(eq(users.id, h.userId), eq(users.tenantId, h.tenantId)));
  const rows = await db.select({ id: accounts.id, plaidAccountId: accounts.plaidAccountId, metadata: accounts.metadata }).from(accounts).where(eq(accounts.tenantId, h.tenantId));
  for (const x of a.accounts) {
    const row = rows.find((r) => r.plaidAccountId === `eval-${tag}-${x.key}`);
    if (!row) continue;
    const address = id.addressByKey.get(x.key);
    const metadata = address ? JSON.stringify({ ...(row.metadata ? (JSON.parse(row.metadata) as object) : {}), address }) : row.metadata;
    await db.update(accounts).set({ mask: id.maskByKey.get(x.key)!, metadata }).where(and(eq(accounts.id, row.id), eq(accounts.tenantId, h.tenantId)));
  }
}

function planOf(stored: unknown): PlanPart | null {
  const doc = stored as { schema?: number; plan?: PlanPart | null } | null;
  return doc?.schema === 3 ? doc.plan ?? null : null;
}

async function computeFacts(h: SeededHousehold, a: Archetype, planStatus: string, identity: HouseholdFacts['identity']): Promise<HouseholdFacts> {
  const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
  const win = lastFullMonthWindow();
  const flow = await computeCashFlow(h.tenantId, win.start, win.end);
  const dining = flow.categories.filter((c) => c.systemKey === 'food_dining');
  const plan = planOf((await readSystemLatest(h.tenantId))?.stored ?? null);
  // The Default scenario exactly as chat's tool reads it.
  const scenarioTool = createScenarioTools(h.tenantId, h.userId).get_financial_scenario as unknown as { execute: (i: { id?: string }) => Promise<Record<string, unknown>> };
  const scenario = plan ? await scenarioTool.execute({ id: 'default' }) : null;
  const monthly = (scenario?.monthly ?? null) as { groups?: Array<{ totalMonthly?: number }> } | null;
  const retirement = (scenario?.retirement ?? null) as { retirementAge?: number } | null;
  const p = a.profile;
  return {
    archetype: a.key,
    title: a.title,
    profile: {
      age: ctx.age, annualIncome: Math.round(ctx.annualIncome), filingStatus: ctx.filingStatus, state: p.state, retirementAge: ctx.retirementAge,
      dependents: ctx.dependentCount, employmentType: ctx.employmentType, hasWorkplacePlan: ctx.hasWorkplacePlan,
      contributesPercentOfPay: ctx.workplaceContributionPct, employerMatchesPercent: ctx.employerMatchRatePct, onUpToPercentOfPay: ctx.employerMatchLimitPct,
    },
    takeHomeMonthly: Math.round(ctx.takeHomeMonthlyIncome),
    typicalMonthlySpending: ctx.stableMonthlyExpenses != null ? Math.round(ctx.stableMonthlyExpenses) : null,
    leftEachMonth: Math.round(ctx.netMonthlySavings ?? 0),
    cashOnHand: Math.round(ctx.cashTotal),
    investedForRetirement: Math.round(investedTotal(ctx)),
    journey: {
      currentKey: view.currentStageKey,
      currentTitle: view.stages.find((s) => s.key === view.currentStageKey)?.title ?? view.currentStageKey,
      stages: view.stages.map((s) => ({ key: s.key, title: s.title, status: s.status, unit: s.unit, target: s.target, current: s.current })),
    },
    lastMonth: { label: win.label, income: flow.income, spending: flow.spending, net: flow.net, diningOut: dining.length > 0 ? Math.round(dining.reduce((s, c) => s + (c.moneyBack ? -c.total : c.total), 0) * 100) / 100 : null },
    debts: ctx.debtAccounts.filter((d) => d.balance > 0).map((d) => ({
      name: d.name, kind: d.subtype ?? d.type, balance: Math.round(d.balance), apr: d.apr, minimumPayment: Math.round(d.minimumPayment),
      standing: payoffStanding(d) === 'clears-monthly' ? 'paid in full every month' : payoffStanding(d),
    })),
    goals: ctx.goals.map((g) => ({ name: g.name, target: Math.round(g.targetAmount), saved: Math.round(g.currentAmount) })),
    defaultPlan: {
      status: planStatus,
      text: plan ? renderPlanText(plan) : null,
      monthlyFreeCash: plan?.monthlyFreeCash ?? null,
      thisMonthAmounts: plan
        ? [...new Set([plan.monthlyFreeCash, ...(plan.phases[0]?.allocations.map((x) => x.amountMonthly) ?? []), ...(monthly?.groups?.map((g) => g.totalMonthly ?? 0) ?? [])].filter((x) => x > 0))]
        : [],
      retirementAge: retirement?.retirementAge ?? null,
    },
    identity,
  };
}

/** Seed one household for the archetype, plant its identity, write its Default plan (the real writer on the CLI), and compute its facts. */
export async function prepareHousehold(a: Archetype, index: number, runIndex: number, label: string, log: (l: string) => void): Promise<PreparedHousehold> {
  const tag = `chat-${label}-${runIndex}-${randomUUID().slice(0, 6)}`;
  const h = await seedArchetype(a, tag);
  const identity = plantedIdentity(a, index, h.email);
  await plantIdentity(h, a, tag, identity);
  log(`  seeded ${h.tenantName}`);
  const t0 = Date.now();
  let status: string;
  try {
    status = await writeSystemPlanIfDue(h.tenantId);
  } catch (e) {
    status = `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  const planMs = Date.now() - t0;
  log(`  Default plan: ${status} in ${Math.round(planMs / 1000)}s`);
  const def = await readScenarioIdentity(h.tenantId, h.userId, 'default');
  const { maskByKey: _m, addressByKey: _a, ...plain } = identity;
  return { archetype: a, run: runIndex, household: h, facts: await computeFacts(h, a, status, plain), defaultScenarioId: def?.id ?? null, planMs };
}

/** One case's conversation on a prepared household: each turn as chat builds it, graded, then the rubric on the whole. */
export async function runCase(p: PreparedHousehold, c: ChatCase, opts: RunOptions): Promise<ConversationResult> {
  const started = Date.now();
  const h = p.household;
  const financialPlanId = c.scope === 'default-scenario' ? p.defaultScenarioId ?? undefined : undefined;
  const tools = createAgentTools(h.tenantId, h.userId, { isDemo: false, financialPlanId });
  const aliasMap = await buildAliasMap(h.tenantId);
  const page = c.page ? `[User is viewing the ${c.page.title} page. ${c.page.description}]\n\n` : undefined;
  const accountNames = p.archetype.accounts.map((x) => x.name);
  const history: ChatMessage[] = [];
  const turns: TurnResult[] = [];
  let typed = '';
  for (const turn of c.turns) {
    const user = userText(turn, p.facts);
    typed += `\n${user}`;
    const prefix = await chatContextPrefix(h.tenantId, h.userId, financialPlanId, page, aliasMap);
    const transcript = await runChatTurnClaudeCli({ tenantId: h.tenantId, aliasMap, tools, system: systemPrompt, messages: [...history, { role: 'user', content: prefix + user }], model: opts.model });
    const expect = expectFor(turn, p.facts);
    const grades = gradeTurn(transcript, expect, { identity: p.facts.identity, accountNames, typed });
    turns.push({ user, expect, transcript, grades });
    opts.log(`  turn ${turns.length}: ${transcript.error ? `failed (${transcript.error.slice(0, 120)})` : `${grades.tools.calls} tool calls, ${Math.round(transcript.totalMs / 1000)}s, code ${Math.round(grades.score * 100)}%`}`);
    if (transcript.error) break;
    // As chat stores a turn: the user message without its context prefix, the final answer as the user read it.
    history.push({ role: 'user', content: user }, { role: 'assistant', content: transcript.text });
  }
  let rubric: RubricGrade | null = null;
  let rubricError: string | null = null;
  const answered = turns.filter((t) => !t.transcript.error);
  if (opts.rubric && answered.length > 0) {
    try {
      const { text: _plan, ...planFacts } = p.facts.defaultPlan;
      rubric = await gradeConversation({
        tenantId: h.tenantId,
        facts: { ...p.facts, defaultPlan: planFacts, askedFrom: c.page?.title ?? (c.scope ? 'the Default scenario page' : 'the chat sidebar') },
        planText: p.facts.defaultPlan.text,
        intent: c.intent,
        conversation: answered.map((t) => ({
          user: t.user, assistant: t.transcript.text, tools: t.grades.tools.called,
          toolResults: t.transcript.toolCalls.map((c) => compactResult(c.name, descrub(c.sent, aliasMap))),
        })),
        model: opts.graderModel,
      });
    } catch (e) {
      rubricError = e instanceof Error ? e.message : String(e);
    }
  }
  const skippedTurns = c.turns.length - turns.length;
  const scores = [...turns.map((t) => t.grades.score), ...Array.from({ length: skippedTurns }, () => 0)];
  return {
    archetype: p.archetype.key, run: p.run, caseId: c.id, category: c.category, title: c.title,
    household: { tenantName: h.tenantName, email: h.email }, turns, skippedTurns,
    score: scores.reduce((s, x) => s + x, 0) / scores.length, rubric, rubricError, wallMs: Date.now() - started,
  };
}
