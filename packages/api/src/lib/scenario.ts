import { createHash } from 'node:crypto';
import { z } from 'zod';
import { NEW_GOAL_PREFIX, purposeKind, storedPlanSchema, type StoredFinancialPlan } from './financial-plan.js';
import { PROTECTION_COPY, PROTECTION_ITEMS } from './protection.js';
import { PROTECTION_PREFIX } from './action-keys.js';
import { cautiousLastsToAge, moneyLastsTo, taxedRunOutAge } from './plan-computed.js';
import type { RetirementReadinessSection } from '../services/retirement-readiness.js';
import type { ScheduleSection } from '../services/retirement-schedule.js';
import type { StrategySection } from '../services/strategy-section.js';
import type { Lever } from '../services/what-if-section.js';
import type { SimInputs } from '../services/retirement-sim.js';
import type { PlanAssumptions } from '../services/plan-assumptions-overrides.js';

/**
 * A financial scenario's version document (spec §12), pure. Two parts: the
 * monthly split ("Each month", the plan writer's answer, lib/financial-plan.ts)
 * and the drawdown ("In retirement", the retirement report engine's sections).
 * Migrated retirement reports keep their old document under `legacy`, mapped
 * here on read. The store is lib/scenario-store.ts, the API's view
 * lib/scenario-view.ts.
 */

export interface RetirementPart {
  /** What the scenario changed in the simulation. Null on the Default. */
  assumptions: (PlanAssumptions & { monthlySavings?: number }) | null;
  /** The figures the "Assumes" line states, from the inputs the projection ran on. */
  assumes: { retirementAge: number; monthlySpend: number } | null;
  readiness: RetirementReadinessSection;
  schedule: ScheduleSection | null;
  strategy: StrategySection | null;
  /** retirementFingerprint of the inputs it ran on. The Default rebuilds only when it moves. */
  fingerprint: string;
  builtAt: string;
  /** The scenario has a one-time purchase, which the simulation is not told about (lib/scenario-retirement.ts). */
  leavesOutOneTimePurchases?: boolean;
  /** "What moves your odds" (slice 7e): the engine rerun with one change each. Absent on parts built before them. */
  levers?: Lever[];
}

export interface LegacyDocument {
  sections?: { retirement?: RetirementReadinessSection; schedule?: ScheduleSection; strategy?: StrategySection } & Record<string, unknown>;
  freeform?: { status?: string; html?: string } & Record<string, unknown>;
}

export interface ScenarioDocument {
  schema: 2;
  monthly: StoredFinancialPlan | null;
  retirement: RetirementPart | null;
  legacy?: LegacyDocument | null;
}

export const retirementPartSchema = z
  .object({
    readiness: z.object({ section: z.literal('retirement'), computed: z.boolean() }).passthrough(),
    fingerprint: z.string(),
  })
  .passthrough();

/** A stored document as this module reads it. A part that does not read is null, never a throw. */
export function readScenarioDocument(raw: unknown): ScenarioDocument {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const monthly = storedPlanSchema.safeParse(o.monthly);
  const retirement = retirementPartSchema.safeParse(o.retirement);
  const legacy = o.legacy && typeof o.legacy === 'object' ? (o.legacy as LegacyDocument) : undefined;
  return {
    schema: 2,
    monthly: monthly.success ? monthly.data : null,
    retirement: retirement.success ? (retirement.data as unknown as RetirementPart) : null,
    ...(legacy ? { legacy } : {}),
  };
}

/**
 * The two parts as the page shows them. A structured report's retirement,
 * schedule and strategy sections become the retirement part. A freeform
 * report has no structured part, its html is shown as it is.
 */
export function documentParts(
  doc: ScenarioDocument,
  legacyAssumptions: PlanAssumptions | null,
): { monthly: StoredFinancialPlan | null; retirement: RetirementPart | null; legacyHtml: string | null } {
  if (doc.retirement || !doc.legacy) return { monthly: doc.monthly, retirement: doc.retirement, legacyHtml: null };
  const s = doc.legacy.sections;
  if (s?.retirement) {
    return {
      monthly: doc.monthly,
      retirement: {
        assumptions: legacyAssumptions,
        assumes: legacyAssumptions?.retirementAge
          ? { retirementAge: legacyAssumptions.retirementAge, monthlySpend: legacyAssumptions.monthlySpend ?? 0 }
          : null,
        readiness: s.retirement,
        schedule: s.schedule ?? null,
        strategy: s.strategy ?? null,
        fingerprint: '',
        builtAt: s.retirement.generatedAt,
      },
      legacyHtml: null,
    };
  }
  const html = doc.legacy.freeform?.html;
  return { monthly: doc.monthly, retirement: null, legacyHtml: html ? html : null };
}

// ── Headline figures ─────────────────────────────────────────────────────────

export interface ScenarioHeadline {
  /** What the monthly part puts to work. Null with no monthly part. */
  putToWorkMonthly: number | null;
  monthlyFreeCash: number | null;
  /** 0..100. Null when the projection was not computed. */
  successRate: number | null;
  /**
   * The first age the MEDIAN path runs out, from the same simulation run as
   * the odds (RetirementReadinessSection.medianLastsToAge), so the two never
   * disagree. Null when it lasts through planThroughAge (shown "95+").
   */
  moneyLastsToAge: number | null;
  planThroughAge: number | null;
  /** The projection's median balance at the retirement age. Null when it was not computed or has no point there. */
  balanceAtRetirement: number | null;
  /**
   * "Money lasts to" on the plan document: the more cautious of the weak-markets
   * age and the taxed year-by-year age (owner decision 2026-12-01). Null when it
   * lasts or was not computed.
   */
  cautiousLastsToAge: number | null;
  /** The first age the 25th percentile path runs out (weak markets, tax left out): the fan chart's marker. */
  weakMarketsLastsToAge: number | null;
}

export function scenarioHeadline(doc: ScenarioDocument, legacyAssumptions: PlanAssumptions | null = null): ScenarioHeadline {
  const { monthly, retirement } = documentParts(doc, legacyAssumptions);
  const r = retirement?.readiness;
  const computed = !!r && r.computed;
  const atRetirement = computed ? r!.growth?.find((g) => g.age === r!.retirementAge) : undefined;
  return {
    putToWorkMonthly: monthly ? monthly.allocations.reduce((sum, x) => sum + x.amountMonthly, 0) : null,
    monthlyFreeCash: monthly ? monthly.monthlyFreeCash : null,
    successRate: computed ? r!.successRate : null,
    moneyLastsToAge: computed ? r!.medianLastsToAge : null,
    planThroughAge: computed ? r!.planThroughAge : null,
    balanceAtRetirement: atRetirement ? Math.round(atRetirement.median) : null,
    cautiousLastsToAge: computed ? moneyLastsTo(cautiousLastsToAge(r!), taxedRunOutAge(retirement!.schedule)) : null,
    weakMarketsLastsToAge: computed ? cautiousLastsToAge(r!) : null,
  };
}

// ── What changed (code, never a model) ──────────────────────────────────────

const MAX_CHANGES = 6;

function usd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

/** "2029-03" as "March 2029". Anything else as it is. */
export function monthName(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** "91", or "95+" when the median path lasts through the plan. */
export function lastsToLabel(age: number | null, planThroughAge: number): string {
  return age === null ? `${planThroughAge}+` : String(age);
}

function purposeTitle(purpose: string, name: string | undefined, titles: (purpose: string) => string | null): string | null {
  const kind = purposeKind(purpose);
  if (kind === 'new-goal') return name ?? null;
  if (kind === 'protection') {
    const item = purpose.slice(PROTECTION_PREFIX.length) as (typeof PROTECTION_ITEMS)[number];
    return PROTECTION_COPY[item].title;
  }
  return kind ? titles(purpose) : null;
}

type ChangeAllocation = StoredFinancialPlan['allocations'][number];

/** A new goal's date and target, where both versions have it. */
export function newGoalLines(pm: readonly ChangeAllocation[], nm: readonly ChangeAllocation[]): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const n of nm.filter((x) => x.purpose.startsWith(NEW_GOAL_PREFIX))) {
    if (seen.has(n.purpose)) continue;
    seen.add(n.purpose);
    const p = pm.find((x) => x.purpose === n.purpose);
    if (!p || !n.name) continue;
    if (p.wantedBy && n.wantedBy && p.wantedBy !== n.wantedBy) lines.push(`${n.name} date: ${monthName(n.wantedBy)}, was ${monthName(p.wantedBy)}`);
    if (p.targetAmount != null && n.targetAmount != null && p.targetAmount !== n.targetAmount) {
      lines.push(`${n.name} target: ${usd(n.targetAmount)}, was ${usd(p.targetAmount)}`);
    }
  }
  return lines;
}

/** Each purpose whose monthly money moved, biggest move first. */
export function moneyLines(pm: readonly ChangeAllocation[], nm: readonly ChangeAllocation[], titles: (purpose: string) => string | null): string[] {
  const totals = (list: readonly ChangeAllocation[]) => {
    const m = new Map<string, { total: number; name?: string }>();
    for (const x of list) {
      const t = m.get(x.purpose) ?? { total: 0, name: x.name };
      t.total += x.amountMonthly;
      m.set(x.purpose, t);
    }
    return m;
  };
  const before = totals(pm);
  const after = totals(nm);
  const moved: Array<{ size: number; line: string }> = [];
  for (const purpose of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(purpose);
    const n = after.get(purpose);
    const title = purposeTitle(purpose, n?.name ?? b?.name, titles);
    if (!title) continue;
    const was = b?.total ?? 0;
    const now = n?.total ?? 0;
    if (was === now) continue;
    const line = !b ? `${title}: ${usd(now)} a month, new` : !n || now === 0 ? `${title}: none, was ${usd(was)} a month` : `${title}: ${usd(now)} a month, was ${usd(was)}`;
    moved.push({ size: Math.abs(now - was), line });
  }
  moved.sort((x, y) => y.size - x.size);
  return moved.map((m) => m.line);
}

/** The retirement age, the odds, and how long the money lasts on the cautious path (the figure the page shows). */
export function retirementLines(
  prev: Pick<RetirementPart, 'readiness' | 'schedule'> | null | undefined,
  next: Pick<RetirementPart, 'readiness' | 'schedule'> | null | undefined,
): string[] {
  const pr = prev?.readiness;
  const nr = next?.readiness;
  if (!pr?.computed || !nr?.computed) return [];
  const lines: string[] = [];
  if (pr.retirementAge !== nr.retirementAge) lines.push(`Retirement age: ${nr.retirementAge}, was ${pr.retirementAge}`);
  if (pr.successRate !== nr.successRate) lines.push(`Retirement odds: ${nr.successRate}%, was ${pr.successRate}%`);
  // A part stored without a projection path (old rows) reads as lasting.
  const was = moneyLastsTo(cautiousLastsToAge({ ...pr, growth: pr.growth ?? [] }), taxedRunOutAge(prev!.schedule));
  const now = moneyLastsTo(cautiousLastsToAge({ ...nr, growth: nr.growth ?? [] }), taxedRunOutAge(next!.schedule));
  if (was !== now) lines.push(`Money lasts to: ${lastsToLabel(now, nr.planThroughAge)}, was ${lastsToLabel(was, pr.planThroughAge)}`);
  return lines;
}

/**
 * The 0 to 6 lines that say how `next` differs from `prev` (the version it was
 * written from), in this order: a new goal's date and target, then each
 * purpose whose monthly money moved (biggest move first), then the retirement
 * age, the odds and how long the money lasts. `titles` names a stage or a
 * live goal as the journey and the page name it. Schema 3 writes use
 * planChanges (lib/plan-changes.ts), which adds the goal, phase and risk lines.
 */
export function scenarioChanges(
  prev: ScenarioDocument | null,
  next: ScenarioDocument,
  titles: (purpose: string) => string | null,
): string[] {
  if (!prev) return [];
  const pm = prev.monthly?.allocations ?? [];
  const nm = next.monthly?.allocations ?? [];
  return [
    ...newGoalLines(pm, nm),
    ...moneyLines(pm, nm, titles),
    ...retirementLines(documentParts(prev, null).retirement, next.retirement),
  ].slice(0, MAX_CHANGES);
}

// ── Titles ───────────────────────────────────────────────────────────────────

const TITLE_MAX = 80;

/** A scenario's title from its description when the writer gave none: the first line, cut at a word. */
export function titleFromScenario(text: string): string {
  const first = text.trim().split(/\r?\n/)[0]!.trim();
  if (first.length <= TITLE_MAX) return first;
  const cut = first.slice(0, TITLE_MAX - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > 20 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

// ── When the Default's "In retirement" is rebuilt ───────────────────────────

/**
 * The digest of the simulation inputs that make the Default's drawdown out of
 * date (spec §12: refreshed only on big changes to retirement inputs, to
 * control cost). Coarse on purpose: balances in 10% steps, spending and saving
 * in $250 steps, Social Security in $100 steps, ages exact. Market drift moves
 * the balance step a few times a year at most.
 */
export function retirementFingerprint(inputs: SimInputs): string {
  const facts = {
    age: inputs.currentAge,
    retire: inputs.retirementAge,
    through: inputs.planThroughAge,
    balance: inputs.startingBalance > 0 ? Math.round(Math.log(inputs.startingBalance) / Math.log(1.1)) : 0,
    spend: Math.round(inputs.monthlySpend / 250),
    save: Math.round(inputs.monthlySavings / 250),
    ss: Math.round(inputs.ssMonthly / 100),
    ssAge: inputs.ssClaimAge,
    other: Math.round(inputs.otherMonthly / 100),
  };
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}
