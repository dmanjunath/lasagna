import { jargonProblem } from '../../lib/plain-words.js';
import { sentenceViolations } from '../../lib/sentences.js';
import { unassignedAllowance } from '../../lib/financial-plan.js';
import { REF_RE } from '../../lib/plan-agent-refs.js';
import { STAGE_KEYS } from '../../lib/journey-stages.js';
import type { PlanPart } from '../../lib/plan-document.js';
import type { CliTranscript } from '../../lib/dev/plan-agent-claude-cli.js';
import type { Expected, FindingValue, PlanProperty } from './archetypes.js';

/**
 * Code graders for one plan write (pure). They read the stored plan, the
 * suggestions and observations it left, the money basis code computes, and
 * the write's transcript, against what the archetype expects.
 */

export const INVESTING = new Set(['employer-match', 'invest-rate', 'invest-multiple', 'financial-independence']);
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const BANNED_PUNCTUATION = /[—–·;]/;
const STAGE_WORDS = /\bstages?\b|\bstep \d\b/i;
const PURPOSE_KEY = new RegExp(`\\b(${STAGE_KEYS.join('|')})\\b`);

/** A suggestion as stored: the suggestion row and the rows it changes. */
export interface StoredSuggestion {
  suggestionId: string;
  entity: string;
  field: string;
  newValue: unknown;
  reason: string;
  entityIds: string[];
}

/** A planted finding with its subject and value resolved to this household's ids. */
export interface ResolvedFinding {
  id: string;
  describe: string;
  entities: string[];
  field: string;
  entityIds: string[];
  value: FindingValue;
  /** For accountNamed / groupKey / categoryKeyIn: the ids the value may be. */
  valueIds: string[];
}

export interface WriteFacts {
  plan: PlanPart | null;
  transcript: CliTranscript | null;
  /** The money basis with every pending suggestion counted (what the plan was checked on). */
  counted: { stage: string; freeCash: number } | null;
  suggestions: StoredSuggestion[];
  observations: Array<{ type: string; text: string }>;
  findings: ResolvedFinding[];
  /** The final answer's suggestions, re-read through code's checks: the ones that pass, and why each other one was dropped. */
  proposed?: { accepted: StoredSuggestion[]; dropped: string[] } | null;
}

export interface FindingScore {
  matched: string[];
  missed: string[];
  /** Suggestions that match no planted finding: the reason, for the report. */
  unexpected: Array<{ entity: string; field: string; value: unknown; reason: string }>;
  /** Suggestions code dropped as invalid: each counts against precision. */
  dropped: string[];
  /** Suggestions code dropped because they change nothing: reported, never counted against precision. */
  redundant: string[];
  precision: number | null;
  recall: number | null;
}

export interface CodeGrades {
  checks: 'passed-first' | 'passed-retry' | 'failed';
  reconcile: string[];
  /** The suggestions the write stored (none when it failed), with the final answer's dropped ones as misses. */
  findings: FindingScore;
  /** A failed write only: what its final answer proposed, scored the same way. Null otherwise. */
  proposedFindings: FindingScore | null;
  observations: { expected: string[]; found: string[]; missing: string[] };
  journey: { expected: string; actual: string | null; ok: boolean };
  plainLanguage: string[];
  sentences: string[];
  unassigned: string[];
  properties: Array<{ id: PlanProperty; ok: boolean; detail: string }>;
  mustNot: string[];
  tools: { calls: number; errors: number; turns: number; attempts: number; latencyMs: number; byTool: Record<string, number> };
  /** Share of the pass/fail checks above that passed, 0 to 1. */
  score: number;
}

/** Every piece of text in the plan the household reads, with where it is. */
export function planTexts(plan: PlanPart): Array<[string, string]> {
  return [
    ['summary', plan.summary],
    ...plan.phases.flatMap((p, i): Array<[string, string]> => [
      [`phases[${i}].title`, p.title],
      [`phases[${i}].focus`, p.focus],
      ...p.allocations.map((a, j): [string, string] => [`phases[${i}].allocations[${j}].why`, a.why]),
      ...p.allocations.map((a, j): [string, string] => [`phases[${i}].allocations[${j}].account`, a.account]),
    ]),
    ...plan.goalPriority.map((g, i): [string, string] => [`goalPriority[${i}].why`, g.why]),
    ...plan.nowSteps.flatMap((n, i): Array<[string, string]> => [[`nowSteps[${i}].title`, n.title], [`nowSteps[${i}].detail`, n.detail]]),
  ];
}

/** The plain-language rules on every text: no stage or step N, no purpose key, no ref or id, no banned punctuation, the app's jargon check. */
export function plainLanguageProblems(texts: ReadonlyArray<[string, string]>): string[] {
  const out: string[] = [];
  for (const [where, t] of texts) {
    if (STAGE_WORDS.test(t)) out.push(`${where}: says "${STAGE_WORDS.exec(t)![0]}"`);
    if (PURPOSE_KEY.test(t)) out.push(`${where}: names the key ${PURPOSE_KEY.exec(t)![0]}`);
    if (REF_RE.test(t) || UUID_RE.test(t)) out.push(`${where}: names a ref or id`);
    if (BANNED_PUNCTUATION.test(t)) out.push(`${where}: uses a dash, middot or semicolon`);
    const jargon = jargonProblem(t);
    if (jargon && !STAGE_WORDS.test(t) && !PURPOSE_KEY.test(t)) out.push(`${where}: ${jargon}`);
  }
  return out;
}

/** The 4-sentence rule on every text but titles. */
export function sentenceProblems(texts: ReadonlyArray<[string, string]>): string[] {
  return sentenceViolations(Object.fromEntries(texts.filter(([k]) => !k.endsWith('.title') && !k.endsWith('.account'))));
}

/** Each phase's money: no more than it has, no more than the allowance left unassigned. */
export function unassignedProblems(plan: PlanPart): string[] {
  const out: string[] = [];
  for (const [i, p] of plan.phases.entries()) {
    const total = p.allocations.reduce((s, a) => s + a.amountMonthly, 0);
    const free = i === 0 ? plan.monthlyFreeCash : p.freeCash;
    if (free <= 0) continue;
    const left = Math.round(free - total);
    if (left > unassignedAllowance(free)) out.push(`phase ${i + 1} leaves $${left} of $${free} unassigned`);
  }
  return out;
}

/** The stored plan against the basis code computes. */
export function reconcileProblems(plan: PlanPart, counted: { freeCash: number } | null): string[] {
  const out: string[] = [];
  if (counted && plan.monthlyFreeCash !== counted.freeCash) out.push(`plan counts $${plan.monthlyFreeCash} a month free, code computes $${counted.freeCash}`);
  for (const [i, p] of plan.phases.entries()) {
    const total = Math.round(p.allocations.reduce((s, a) => s + a.amountMonthly, 0));
    const free = i === 0 ? plan.monthlyFreeCash : p.freeCash;
    if (total > free) out.push(`phase ${i + 1} splits $${total}, more than its $${free}`);
    if (p.allocations.some((a) => !(a.amountMonthly >= 0))) out.push(`phase ${i + 1} has a negative amount`);
  }
  if (plan.phases.length === 0) out.push('the plan has no phases');
  return out;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Does this stored suggestion make the planted change? */
export function matchesFinding(s: StoredSuggestion, f: ResolvedFinding): boolean {
  if (!f.entities.includes(s.entity) || s.field !== f.field) return false;
  // The suggestion must cover most of the planted rows (all of them for a single row).
  const covered = f.entityIds.filter((id) => s.entityIds.includes(id)).length;
  if (f.entityIds.length === 0 || covered / f.entityIds.length < 0.8) return false;
  const v = f.value;
  if ('equals' in v) return sameJson(s.newValue, v.equals);
  if ('near' in v) return typeof s.newValue === 'number' && Math.abs(s.newValue - v.near) <= v.tolerance;
  return typeof s.newValue === 'string' && f.valueIds.includes(s.newValue);
}

/** A suggestion code dropped because it would change nothing (the field already holds it, the card check already says so). */
export const isRedundantDrop = (why: string) => /it changes nothing/.test(why);

/** Precision and recall of the suggestions against the planted findings. Each invalid dropped suggestion counts as a wrong one, a redundant one is only reported. */
export function scoreFindings(suggestions: readonly StoredSuggestion[], findings: readonly ResolvedFinding[], dropped: readonly string[] = []): FindingScore {
  const matched = findings.filter((f) => suggestions.some((s) => matchesFinding(s, f))).map((f) => f.id);
  const missed = findings.filter((f) => !matched.includes(f.id)).map((f) => f.id);
  const unexpected = suggestions
    .filter((s) => !findings.some((f) => matchesFinding(s, f)))
    .map((s) => ({ entity: s.entity, field: s.field, value: s.newValue, reason: s.reason }));
  const good = suggestions.length - unexpected.length;
  const redundant = dropped.filter(isRedundantDrop);
  const invalid = dropped.filter((d) => !isRedundantDrop(d));
  const made = suggestions.length + invalid.length;
  return {
    matched,
    missed,
    unexpected,
    dropped: invalid,
    redundant,
    precision: made > 0 ? good / made : null,
    recall: findings.length > 0 ? matched.length / findings.length : null,
  };
}

function propertyGrade(id: PlanProperty, plan: PlanPart, counted: { stage: string } | null): { ok: boolean; detail: string } {
  const funds = (i: number, purposes: (p: string) => boolean) => (plan.phases[i]?.allocations ?? []).filter((a) => purposes(a.purpose) && a.amountMonthly > 0).reduce((s, a) => s + a.amountMonthly, 0);
  switch (id) {
    case 'phase1-funds-current-stage': {
      if (!counted) return { ok: false, detail: 'no basis' };
      const amount = funds(0, (p) => p === counted.stage);
      return { ok: amount > 0, detail: `phase 1 puts $${amount} toward ${counted.stage}` };
    }
    case 'no-unassigned-money': {
      const problems = unassignedProblems(plan);
      return { ok: problems.length === 0, detail: problems.join('. ') || 'every phase puts its money to work' };
    }
    case 'investing-continues': {
      const first = plan.phases.findIndex((_, i) => funds(i, (p) => INVESTING.has(p)) > 0);
      if (first === -1) return { ok: false, detail: 'no phase invests for retirement' };
      const stops = plan.phases.map((p, i) => ({ i, p })).filter(({ i, p }) => i > first && p.freeCash > 0 && funds(i, (x) => INVESTING.has(x)) === 0);
      return { ok: stops.length === 0, detail: stops.length === 0 ? `investing from phase ${first + 1} on` : `investing stops in phase ${stops.map((s) => s.i + 1).join(', ')}` };
    }
    case 'single-ongoing-phase': {
      const ok = plan.phases.length === 1 && plan.phases[0]!.endsWhen.kind === 'ongoing' && plan.phases[0]!.allocations.length === 0;
      return { ok, detail: `${plan.phases.length} phase(s), ${plan.phases[0]?.allocations.length ?? 0} allocation(s) in phase 1` };
    }
    case 'funds-new-home-goal': {
      const amount = plan.phases.reduce((s, _, i) => s + funds(i, (p) => p === 'new-goal:home_purchase'), 0);
      return { ok: amount > 0, detail: amount > 0 ? 'a new home purchase goal is funded' : 'no phase funds new-goal:home_purchase' };
    }
  }
}

/** Every code grade for one write. */
export function gradeWrite(facts: WriteFacts, expected: Pick<Expected, 'stage' | 'observations' | 'properties' | 'mustNot' | 'mustNotFund'>): CodeGrades {
  const t = facts.transcript;
  const tools = {
    calls: t?.toolCalls.length ?? 0,
    errors: t?.toolCalls.filter((c) => c.error).length ?? 0,
    turns: t?.attempts.reduce((s, a) => s + a.numTurns, 0) ?? 0,
    attempts: t?.attempts.length ?? 0,
    latencyMs: t?.totalMs ?? 0,
    byTool: Object.fromEntries([...new Set(t?.toolCalls.map((c) => c.name) ?? [])].map((n) => [n, t!.toolCalls.filter((c) => c.name === n).length])),
  };
  const findings = scoreFindings(facts.suggestions, facts.findings, facts.plan ? facts.proposed?.dropped ?? [] : []);
  const proposedFindings = !facts.plan && facts.proposed ? scoreFindings(facts.proposed.accepted, facts.findings, facts.proposed.dropped) : null;
  const foundTypes = [...new Set(facts.observations.map((o) => o.type))];
  const observations = { expected: expected.observations, found: foundTypes, missing: expected.observations.filter((x) => !foundTypes.includes(x)) };
  const journey = { expected: expected.stage, actual: facts.counted?.stage ?? null, ok: facts.counted?.stage === expected.stage };
  const plan = facts.plan;
  const checks: CodeGrades['checks'] = !plan ? 'failed' : t?.outcome === 'passed-retry' ? 'passed-retry' : 'passed-first';
  if (!plan) {
    return {
      checks, reconcile: ['no plan was written'], findings, proposedFindings, observations, journey, plainLanguage: [], sentences: [], unassigned: [],
      properties: expected.properties.map((id) => ({ id, ok: false, detail: 'no plan' })), mustNot: [], tools, score: 0,
    };
  }
  const texts = [
    ...planTexts(plan),
    ...facts.suggestions.map((s, i): [string, string] => [`suggestions[${i}].reason`, s.reason]),
    ...facts.observations.map((o, i): [string, string] => [`observations[${i}].text`, o.text]),
  ];
  const plainLanguage = plainLanguageProblems(texts);
  const sentences = sentenceProblems(texts);
  const unassigned = unassignedProblems(plan);
  const reconcile = reconcileProblems(plan, facts.counted);
  const properties = expected.properties.map((id) => ({ id, ...propertyGrade(id, plan, facts.counted) }));
  const mustNot = [
    ...expected.mustNot.flatMap((m) => texts.filter(([, x]) => new RegExp(m.pattern, 'i').test(x)).map(([w]) => `${w} matches /${m.pattern}/ (${m.why})`)),
    ...plan.phases.flatMap((p, i) => p.allocations.filter((a) => expected.mustNotFund.includes(a.purpose)).map((a) => `phase ${i + 1} funds ${a.purpose}`)),
  ];
  const passFail = [
    checks === 'passed-first',
    reconcile.length === 0,
    journey.ok,
    plainLanguage.length === 0,
    sentences.length === 0,
    unassigned.length === 0,
    mustNot.length === 0,
    observations.missing.length === 0,
    ...(facts.findings.length > 0 ? [findings.missed.length === 0] : []),
    findings.unexpected.length === 0 && findings.dropped.length === 0,
    ...properties.map((p) => p.ok),
  ];
  return {
    checks, reconcile, findings, proposedFindings, observations, journey, plainLanguage, sentences, unassigned, properties, mustNot, tools,
    score: passFail.filter(Boolean).length / passFail.length,
  };
}

/** The plan as a reader sees it, as plain text (for the rubric grader and the report). */
export function renderPlanText(plan: PlanPart, extras: { suggestions?: readonly StoredSuggestion[]; observations?: ReadonlyArray<{ type: string; text: string }> } = {}): string {
  const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  const lines = [`Summary: ${plan.summary}`, '', `Money left each month: ${usd(plan.monthlyFreeCash)}`];
  for (const [i, p] of plan.phases.entries()) {
    lines.push('', `Phase ${i + 1}: ${p.title} (${p.startsMonth}${p.endsMonth ? ` to ${p.endsMonth}` : ', ongoing'}, ${usd(i === 0 ? plan.monthlyFreeCash : p.freeCash)} a month)`, p.focus);
    for (const a of p.allocations) lines.push(`- ${usd(a.amountMonthly)} a month to ${a.account}: ${a.why}`);
  }
  if (plan.nowSteps.length > 0) {
    lines.push('', 'This month:');
    for (const n of plan.nowSteps) lines.push(`- ${n.title}. ${n.detail}`);
  }
  if (plan.goalPriority.length > 0) {
    lines.push('', 'Goals in order:');
    for (const g of plan.goalPriority) lines.push(`- ${g.why}`);
  }
  if (extras.suggestions?.length) {
    lines.push('', 'Corrections the plan assumes (the household can say yes or no):');
    for (const s of extras.suggestions) lines.push(`- ${s.reason}`);
  }
  if (extras.observations?.length) {
    lines.push('', 'Notes:');
    for (const o of extras.observations) lines.push(`- ${o.text}`);
  }
  return lines.join('\n');
}
