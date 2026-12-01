import { randomUUID } from 'node:crypto';
import { and, eq, gte, inArray, accounts, categories, categoryGroups, planObservations, planSuggestionItems, planSuggestions, transactions } from '@lasagna/core';
import { db } from '../../lib/db.js';
import { freeCashAfterCardMinimums } from '../../lib/financial-plan-prompt.js';
import { createPlanWriterTools } from '../../agent/tools/plan-writer/index.js';
import { RunState as Refs } from '../../lib/plan-agent-refs.js';
import { payoffStanding } from '../../lib/debt-accounts.js';
import { readFixedJourney } from '../../lib/journey-state.js';
import { STAGE_BASE_TITLES, investedTotal } from '../../lib/journey-stages.js';
import { overlayItems, withOverlay, type OverlayItem } from '../../lib/plan-overlay.js';
import { writeSystemPlanIfDue } from '../../lib/financial-plan-writer.js';
import { readSystemLatest } from '../../lib/financial-plan-store.js';
import { createUserScenario, readLatestReady, readScenarioIdentity, readVersion } from '../../lib/scenario-store.js';
import { titleFromScenario } from '../../lib/scenario.js';
import { runScenarioWrite } from '../../lib/scenario-writer.js';
import { onPlanAgentTranscript, type CliTranscript } from '../../lib/dev/plan-agent-claude-cli.js';
import type { PlanPart } from '../../lib/plan-document.js';
import type { RunState } from '../../lib/plan-agent-refs.js';
import type { Archetype, PlantedFinding } from './archetypes.js';
import { gradeWrite, renderPlanText, type CodeGrades, type ResolvedFinding, type StoredSuggestion } from './graders.js';
import { gradeWithRubric, type RubricGrade } from './rubric.js';
import { seedArchetype, type SeededHousehold } from './seed.js';

/** One plan write in an eval run, with its grades. */
export interface WriteResult {
  archetype: string;
  /** A holdout archetype (never used to tune the writer). */
  holdout?: boolean;
  run: number;
  kind: 'default' | 'scenario';
  household: SeededHousehold;
  scenarioText: string | null;
  planId: string | null;
  version: number | null;
  status: string;
  wallMs: number;
  /** The basis on the data as seeded, and with the planted fixes applied by code (checks the archetype's own expectation). */
  raw: Basis;
  plantedFixed: Basis;
  /** With every pending suggestion counted, after the write: what the plan was checked on. */
  counted: Basis | null;
  plan: PlanPart | null;
  planText: string | null;
  suggestions: StoredSuggestion[];
  observations: Array<{ type: string; text: string }>;
  transcript: CliTranscript | null;
  grades: CodeGrades;
  rubric: RubricGrade | null;
  rubricError: string | null;
}

export interface Basis {
  stage: string;
  freeCash: number;
  takeHome: number;
  spending: number | null;
}

export interface RunOptions {
  runs: number;
  label: string;
  graderModel: string;
  rubric: boolean;
  scenarios: boolean;
  log: (line: string) => void;
}

async function readBasis(h: SeededHousehold, items: readonly OverlayItem[]): Promise<Basis> {
  return withOverlay(h.tenantId, items, async () => {
    const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
    return {
      stage: view.currentStageKey,
      freeCash: freeCashAfterCardMinimums(ctx),
      takeHome: Math.round(ctx.takeHomeMonthlyIncome),
      spending: ctx.stableMonthlyExpenses != null ? Math.round(ctx.stableMonthlyExpenses) : null,
    };
  });
}

/** The household's facts as code computes them, for the rubric grader. */
async function householdFacts(h: SeededHousehold, a: Archetype, scenarioText: string | null) {
  const items = await overlayItems(h.tenantId, 'apply-then-tell');
  return withOverlay(h.tenantId, items, async () => {
    const { ctx, view } = await readFixedJourney(h.tenantId, h.userId);
    // The categories as the writer's own tool reads them, on the same corrected basis.
    const cats = (await createPlanWriterTools({ tenantId: h.tenantId, userId: h.userId, ctx, view, readiness: null, now: new Date() }).list_categories!.execute({}, new Refs())) as {
      groups: Array<{ ref: string; name: string; type: string }>;
      categories: Array<{ name: string; group: string; typicalMonth: number | null }>;
    };
    const groupOf = new Map(cats.groups.map((g) => [g.ref, g]));
    const spendingByCategory = cats.categories
      .filter((c) => groupOf.get(c.group)?.type === 'expense' && (c.typicalMonth ?? 0) > 0)
      .map((c) => ({ category: c.name, group: groupOf.get(c.group)!.name, typicalMonth: Math.round(c.typicalMonth!) }));
    return {
      readThisFirst: 'Every figure here already counts each correction the plan suggests: the plan is written as if the household said yes to them, so do not add them again. Card payments are transfers: the minimums on cards they carry are not in the spending figures, and they still come out of what is left each month.',
      ...(scenarioText ? { whatIfTheyAskedFor: scenarioText } : {}),
      age: ctx.age,
      retirementAge: ctx.retirementAge,
      filingStatus: ctx.filingStatus,
      dependents: ctx.dependentCount,
      grossAnnualIncome: Math.round(ctx.annualIncome),
      takeHomeMonthly: Math.round(ctx.takeHomeMonthlyIncome),
      typicalMonthlySpending: ctx.stableMonthlyExpenses != null ? Math.round(ctx.stableMonthlyExpenses) : null,
      leftEachMonth: Math.round(ctx.netMonthlySavings ?? 0),
      // Card payments are transfers, so these minimums are not in the spending above and still come out of what is left.
      spendingByCategory,
      minimumsOnCardsTheyCarryMonthly: Math.round(ctx.debtAccounts.filter((d) => d.type === 'credit' && d.balance > 0 && payoffStanding(d) === 'payoff').reduce((s, d) => s + d.minimumPayment, 0)),
      rentalNetMonthly: Math.round(ctx.rentalMonthlyIncome),
      cashOnHand: Math.round(ctx.cashTotal),
      investedForRetirement: Math.round(investedTotal(ctx)),
      workplacePlan: ctx.hasWorkplacePlan === false ? 'none' : { contributesPercentOfPay: ctx.workplaceContributionPct, employerMatchesPercent: ctx.employerMatchRatePct, onUpToPercentOfPay: ctx.employerMatchLimitPct },
      debts: ctx.debtAccounts.filter((d) => d.balance > 0).map((d) => ({ kind: d.subtype ?? d.type, balance: Math.round(d.balance), aprPercent: d.apr, minimumPayment: Math.round(d.minimumPayment), standing: payoffStanding(d) === 'clears-monthly' ? 'paid in full every month (no interest, not a debt to pay down)' : payoffStanding(d) })),
      goals: ctx.goals.map((g) => ({ category: g.category, target: Math.round(g.targetAmount), saved: Math.round(g.currentAmount), wantedBy: g.deadline?.toISOString().slice(0, 7) ?? null })),
      journeyNow: STAGE_BASE_TITLES[view.currentStageKey],
      journey: view.stages.map((s) => ({ what: STAGE_BASE_TITLES[s.key], status: s.status })),
      employment: ctx.employmentType,
      // The figures above already count every correction the plan suggested (it is written as if the household said yes).
      dataIssuesPlantedForThisTest: a.expected.findings.map((f) => f.describe),
      figuresAboveAlreadyCountTheseCorrections: (await overlayItems(h.tenantId, 'apply-then-tell')).length > 0,
    };
  });
}

/** The archetype's planted findings, resolved to this household's ids. */
export async function resolveFindings(h: SeededHousehold, findings: readonly PlantedFinding[]): Promise<ResolvedFinding[]> {
  const out: ResolvedFinding[] = [];
  for (const f of findings) {
    const s = f.subject;
    let entityIds: string[] = [];
    if ('account' in s) entityIds = (await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, h.tenantId), eq(accounts.name, s.account)))).map((r) => r.id);
    else if ('category' in s) entityIds = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), eq(categories.name, s.category)))).map((r) => r.id);
    else if ('merchant' in s) entityIds = (await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, h.tenantId), eq(transactions.merchantName, s.merchant)))).map((r) => r.id);
    else entityIds = [h.userId];
    const v = f.value;
    let valueIds: string[] = [];
    if ('accountNamed' in v) valueIds = (await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, h.tenantId), eq(accounts.name, v.accountNamed)))).map((r) => r.id);
    if ('groupKey' in v) valueIds = (await db.select({ id: categoryGroups.id }).from(categoryGroups).where(and(eq(categoryGroups.tenantId, h.tenantId), eq(categoryGroups.systemKey, v.groupKey)))).map((r) => r.id);
    if ('categoryKeyIn' in v) valueIds = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), inArray(categories.systemKey, v.categoryKeyIn)))).map((r) => r.id);
    out.push({ id: f.id, describe: f.describe, entities: f.entities, field: f.field, entityIds, value: v, valueIds });
  }
  return out;
}

/** The planted fixes as overlay items, as if the household had said yes to each. */
export function plantedOverlay(findings: readonly ResolvedFinding[]): OverlayItem[] {
  return findings.flatMap((f) => {
    const v = f.value;
    const newValue = 'equals' in v ? v.equals : 'near' in v ? v.near : f.valueIds[0];
    return f.entityIds.map((entityId) => ({ entity: f.entities[0]!, field: f.field, entityId, newValue }));
  });
}

async function readSuggestions(tenantId: string, since: Date): Promise<StoredSuggestion[]> {
  const rows = await db
    .select({ id: planSuggestions.id, entity: planSuggestions.entity, field: planSuggestions.field, newValue: planSuggestions.newValue, reason: planSuggestions.reason, entityId: planSuggestionItems.entityId })
    .from(planSuggestions)
    .innerJoin(planSuggestionItems, eq(planSuggestionItems.suggestionId, planSuggestions.id))
    .where(and(eq(planSuggestions.tenantId, tenantId), gte(planSuggestions.createdAt, since)));
  const byId = new Map<string, StoredSuggestion>();
  for (const r of rows) {
    const s = byId.get(r.id) ?? { suggestionId: r.id, entity: r.entity, field: r.field, newValue: r.newValue, reason: r.reason, entityIds: [] };
    s.entityIds.push(r.entityId);
    byId.set(r.id, s);
  }
  return [...byId.values()];
}

async function readObservations(tenantId: string, since: Date) {
  return db.select({ type: planObservations.type, text: planObservations.text }).from(planObservations).where(and(eq(planObservations.tenantId, tenantId), gte(planObservations.createdAt, since)));
}

function planOf(stored: unknown): PlanPart | null {
  const doc = stored as { schema?: number; plan?: PlanPart | null } | null;
  return doc?.schema === 3 ? doc.plan ?? null : null;
}

async function finish(base: Omit<WriteResult, 'grades' | 'rubric' | 'rubricError' | 'counted' | 'suggestions' | 'observations' | 'planText'>, a: Archetype, findings: ResolvedFinding[], since: Date, opts: RunOptions): Promise<WriteResult> {
  const h = base.household;
  const [suggestions, observations] = await Promise.all([readSuggestions(h.tenantId, since), readObservations(h.tenantId, since)]);
  const counted = base.plan ? await readBasis(h, await overlayItems(h.tenantId, 'apply-then-tell')) : null;
  const expected = base.kind === 'scenario' && a.scenario
    ? { ...a.scenario.expected, stage: a.expected.stage, observations: [] }
    : a.expected;
  // The writer proposes no suggestions any more (they are the suggestions job's, evals/suggestions): its findings are not graded here.
  void findings;
  const grades = gradeWrite({ plan: base.plan, transcript: base.transcript, counted, suggestions, observations, proposed: null, findings: [] }, expected);
  const planText = base.plan ? renderPlanText(base.plan, { suggestions, observations }) : null;
  let rubric: RubricGrade | null = null;
  let rubricError: string | null = null;
  if (opts.rubric && planText) {
    try {
      rubric = await gradeWithRubric({ tenantId: h.tenantId, facts: await householdFacts(h, a, base.scenarioText), planText, model: opts.graderModel });
    } catch (e) {
      rubricError = e instanceof Error ? e.message : String(e);
    }
  }
  return { ...base, counted, suggestions, observations, planText, grades, rubric, rubricError };
}

// Every write's transcript, by household and source, so runs in parallel never mix them up.
const transcripts = new Map<string, { t: CliTranscript; run: RunState }>();
onPlanAgentTranscript((t, run) => transcripts.set(`${t.tenantId}|${t.source}`, { t, run }));
const takeTranscript = (tenantId: string, source: string): CliTranscript | null => {
  const hit = transcripts.get(`${tenantId}|${source}`) ?? null;
  transcripts.delete(`${tenantId}|${source}`);
  if (hit) runs.set(hit.t, hit.run);
  return hit?.t ?? null;
};
const runs = new WeakMap<CliTranscript, RunState>();

/** Seed one household for the archetype, write its Default (and its scenario), and grade each write. */
export async function runArchetype(a: Archetype, runIndex: number, opts: RunOptions): Promise<WriteResult[]> {
  const tag = `${opts.label}-${runIndex}-${randomUUID().slice(0, 6)}`;
  const h = await seedArchetype(a, tag);
  opts.log(`  seeded ${h.tenantName} (${h.email})`);
  const findings = await resolveFindings(h, a.expected.findings);
  const raw = await readBasis(h, []);
  const plantedFixed = await readBasis(h, plantedOverlay(findings));
  opts.log(`  basis: ${raw.stage}, $${raw.freeCash}/mo free; with the planted fixes: ${plantedFixed.stage}, $${plantedFixed.freeCash}/mo`);

  const results: WriteResult[] = [];
  {
    const since = new Date();
    const t0 = Date.now();
    const status = await writeSystemPlanIfDue(h.tenantId);
    const latest = await readSystemLatest(h.tenantId);
    const def = await readScenarioIdentity(h.tenantId, h.userId, 'default');
    const ready = def ? await readLatestReady(def.id) : null;
    const plan = status === 'written' ? planOf(latest?.stored ?? null) : null;
    results.push(await finish({ archetype: a.key, holdout: a.holdout === true, run: runIndex, kind: 'default', household: h, scenarioText: null, planId: def?.id ?? null, version: ready?.version ?? null, status, wallMs: Date.now() - t0, raw, plantedFixed, plan, transcript: takeTranscript(h.tenantId, 'financial-plan') }, a, findings, since, opts));
    opts.log(`  default: ${status} in ${Math.round((Date.now() - t0) / 1000)}s`);

    if (opts.scenarios && a.scenario && def && ready) {
      const since2 = new Date();
      const t1 = Date.now();
      const created = await createUserScenario({
        tenantId: h.tenantId, userId: h.userId, scenario: a.scenario.text, title: titleFromScenario(a.scenario.text),
        forkedFrom: { planId: def.id, version: ready.version }, reason: 'first',
      });
      const out = await runScenarioWrite({ tenantId: h.tenantId, userId: h.userId, planId: created.planId, version: created.version, startedAt: created.startedAt.toISOString() });
      const row = await readVersion(created.planId, created.version);
      results.push(await finish({
        archetype: a.key, holdout: a.holdout === true, run: runIndex, kind: 'scenario', household: h, scenarioText: a.scenario.text, planId: created.planId, version: created.version,
        status: out === 'ready' ? 'written' : `failed: ${row?.error ?? 'unknown'}`, wallMs: Date.now() - t1, raw, plantedFixed,
        plan: out === 'ready' ? planOf(row?.stored ?? null) : null, transcript: takeTranscript(h.tenantId, 'scenario'),
      }, a, findings, since2, opts));
      opts.log(`  scenario: ${out} in ${Math.round((Date.now() - t1) / 1000)}s`);
    }
  }
  return results;
}

/** The basis as seeded and with the planted fixes applied, for --seed-only. */
export async function readBasisFor(h: SeededHousehold, a: Archetype): Promise<{ raw: Basis; fixed: Basis }> {
  const findings = await resolveFindings(h, a.expected.findings);
  return { raw: await readBasis(h, []), fixed: await readBasis(h, plantedOverlay(findings)) };
}
