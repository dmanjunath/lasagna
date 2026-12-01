import { RUBRIC_DIMENSIONS } from './rubric.js';
import type { WriteResult } from './run.js';

/**
 * Aggregates, the markdown report and the diff against a baseline run (pure).
 */

export interface Aggregate {
  writes: number;
  passedFirst: number;
  passedRetry: number;
  failed: number;
  codeScore: number | null;
  findingRecall: number | null;
  findingPrecision: number | null;
  unexpectedSuggestions: number;
  /** Suggestions code dropped as invalid (counted as misses in precision). */
  droppedSuggestions: number;
  /** Suggestions code dropped as redundant (not counted against precision). */
  redundantSuggestions: number;
  /** Failed writes only: what their final answers proposed. */
  proposedRecall: number | null;
  proposedPrecision: number | null;
  journeyOk: number | null;
  observationsMissing: number;
  plainLanguageIssues: number;
  sentenceIssues: number;
  unassignedIssues: number;
  reconcileIssues: number;
  mustNotHits: number;
  propertiesOk: number | null;
  toolCalls: number | null;
  toolErrors: number;
  latencySec: number | null;
  rubric: Record<string, number | null>;
}

const mean = (xs: ReadonlyArray<number | null | undefined>): number | null => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length > 0 ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 100) / 100 : null;
};

export function aggregate(writes: readonly WriteResult[]): Aggregate {
  const g = writes.map((w) => w.grades);
  const props = g.flatMap((x) => x.properties);
  return {
    writes: writes.length,
    passedFirst: g.filter((x) => x.checks === 'passed-first').length,
    passedRetry: g.filter((x) => x.checks === 'passed-retry').length,
    failed: g.filter((x) => x.checks === 'failed').length,
    codeScore: mean(g.map((x) => x.score)),
    findingRecall: mean(g.map((x) => x.findings.recall)),
    findingPrecision: mean(g.map((x) => x.findings.precision)),
    unexpectedSuggestions: g.reduce((s, x) => s + x.findings.unexpected.length, 0),
    droppedSuggestions: g.reduce((s, x) => s + (x.proposedFindings ?? x.findings).dropped.length, 0),
    redundantSuggestions: g.reduce((s, x) => s + ((x.proposedFindings ?? x.findings).redundant?.length ?? 0), 0),
    proposedRecall: mean(g.map((x) => x.proposedFindings?.recall)),
    proposedPrecision: mean(g.map((x) => x.proposedFindings?.precision)),
    journeyOk: mean(g.map((x) => (x.journey.actual == null ? null : x.journey.ok ? 1 : 0))),
    observationsMissing: g.reduce((s, x) => s + x.observations.missing.length, 0),
    plainLanguageIssues: g.reduce((s, x) => s + x.plainLanguage.length, 0),
    sentenceIssues: g.reduce((s, x) => s + x.sentences.length, 0),
    unassignedIssues: g.reduce((s, x) => s + x.unassigned.length, 0),
    reconcileIssues: g.reduce((s, x) => s + x.reconcile.length, 0),
    mustNotHits: g.reduce((s, x) => s + x.mustNot.length, 0),
    propertiesOk: props.length > 0 ? mean(props.map((p) => (p.ok ? 1 : 0))) : null,
    toolCalls: mean(g.map((x) => x.tools.calls)),
    toolErrors: g.reduce((s, x) => s + x.tools.errors, 0),
    latencySec: mean(writes.map((w) => w.wallMs / 1000)),
    rubric: Object.fromEntries([...RUBRIC_DIMENSIONS.map((d) => [d, mean(writes.map((w) => w.rubric?.scores[d].score))]), ['mean', mean(writes.map((w) => w.rubric?.mean))]]),
  };
}

export interface RunSummary {
  meta: { label: string; startedAt: string; finishedAt: string; model: string; graderModel: string; runs: number; archetypes: string[] };
  overall: Aggregate;
  /** Tuned archetypes against holdouts (never used for tuning): a gap shows over-tuning. */
  bySet?: { tuned: Aggregate; holdout: Aggregate | null };
  byGroup: Record<string, Aggregate>;
  writes: WriteResult[];
}

export const groupKey = (w: Pick<WriteResult, 'archetype' | 'kind'>) => (w.kind === 'scenario' ? `${w.archetype} (scenario)` : w.archetype);

export function summarize(writes: WriteResult[], meta: RunSummary['meta']): RunSummary {
  const groups = new Map<string, WriteResult[]>();
  for (const w of writes) groups.set(groupKey(w), [...(groups.get(groupKey(w)) ?? []), w]);
  const held = writes.filter((w) => w.holdout);
  return {
    meta,
    overall: aggregate(writes),
    bySet: { tuned: aggregate(writes.filter((w) => !w.holdout)), holdout: held.length > 0 ? aggregate(held) : null },
    byGroup: Object.fromEntries([...groups].map(([k, v]) => [k, aggregate(v)])),
    writes,
  };
}

const pct = (x: number | null) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
const num = (x: number | null) => (x == null ? 'n/a' : String(x));

function scoreRow(name: string, a: Aggregate): string {
  return `| ${name} | ${a.writes} | ${a.passedFirst}/${a.passedRetry}/${a.failed} | ${pct(a.codeScore)} | ${pct(a.findingRecall)} | ${pct(a.findingPrecision)} | ${a.droppedSuggestions}/${a.redundantSuggestions} | ${pct(a.proposedRecall)} / ${pct(a.proposedPrecision)} | ${pct(a.journeyOk)} | ${a.plainLanguageIssues + a.sentenceIssues} | ${a.unassignedIssues} | ${pct(a.propertiesOk)} | ${num(a.toolCalls)} | ${num(a.latencySec)} | ${num(a.rubric.mean ?? null)} |`;
}

/** Each failed check of one write, as short lines. */
export function failures(w: WriteResult): string[] {
  const g = w.grades;
  return [
    ...(g.checks !== 'passed-first' ? [`checks: ${g.checks}${w.transcript?.attempts[0]?.checkError ? ` (first answer: ${w.transcript.attempts[0].checkError.slice(0, 240)})` : ''}`] : []),
    ...(w.status !== 'written' ? [`status: ${w.status}${w.transcript?.error ? ` (${w.transcript.error.slice(0, 200)})` : ''}`] : []),
    ...(w.transcript && w.transcript.toolsListed === false ? ['tools: the CLI never listed the MCP tools'] : []),
    ...(g.proposedFindings
      ? [`failed write's final answer: found ${g.proposedFindings.matched.join(', ') || 'none'} of the planted issues, missed ${g.proposedFindings.missed.join(', ') || 'none'}`, ...g.proposedFindings.unexpected.map((x) => `failed write's final answer, unexpected: ${x.entity}.${x.field} = ${JSON.stringify(x.value)}`)]
      : []),
    ...(g.proposedFindings ?? g.findings).dropped.map((x) => `dropped suggestion: ${x}`),
    ...((g.proposedFindings ?? g.findings).redundant ?? []).map((x) => `redundant suggestion (dropped by code): ${x}`),
    ...g.reconcile.map((x) => `reconcile: ${x}`),
    ...(!g.journey.ok ? [`journey: expected ${g.journey.expected}, counted basis is ${g.journey.actual ?? 'n/a'}`] : []),
    ...g.findings.missed.map((x) => `missed finding: ${x}`),
    ...g.findings.unexpected.map((x) => `unexpected suggestion: ${x.entity}.${x.field} = ${JSON.stringify(x.value)} (${x.reason})`),
    ...g.observations.missing.map((x) => `missing observation: ${x}`),
    ...g.plainLanguage.map((x) => `plain language: ${x}`),
    ...g.sentences.map((x) => `sentences: ${x}`),
    ...g.unassigned.map((x) => `unassigned: ${x}`),
    ...g.mustNot.map((x) => `must not: ${x}`),
    ...g.properties.filter((p) => !p.ok).map((p) => `property ${p.id}: ${p.detail}`),
  ];
}

export interface BaselineDiff {
  baseline: string;
  rows: Array<{ group: string; metric: string; before: number | null; after: number | null; delta: number | null }>;
}

const DIFF_METRICS: Array<[string, (a: Aggregate) => number | null]> = [
  ['codeScore', (a) => a.codeScore],
  ['passedFirstRate', (a) => (a.writes ? a.passedFirst / a.writes : null)],
  ['findingRecall', (a) => a.findingRecall],
  ['findingPrecision', (a) => a.findingPrecision],
  ['droppedSuggestions', (a) => a.droppedSuggestions],
  ['redundantSuggestions', (a) => a.redundantSuggestions ?? null],
  ['proposedRecall', (a) => a.proposedRecall],
  ['journeyOk', (a) => a.journeyOk],
  ['propertiesOk', (a) => a.propertiesOk],
  ['textIssues', (a) => a.plainLanguageIssues + a.sentenceIssues],
  ['toolCalls', (a) => a.toolCalls],
  ['latencySec', (a) => a.latencySec],
  ['rubricMean', (a) => a.rubric.mean ?? null],
];

export function diffAgainst(current: RunSummary, baseline: RunSummary, baselineName: string): BaselineDiff {
  const rows: BaselineDiff['rows'] = [];
  const groups: Array<[string, Aggregate, Aggregate | undefined]> = [
    ['overall', current.overall, baseline.overall],
    ...(current.bySet ? [['tuned', current.bySet.tuned, baseline.bySet?.tuned ?? baseline.overall] as [string, Aggregate, Aggregate | undefined]] : []),
    ...(current.bySet?.holdout ? [['holdout', current.bySet.holdout, baseline.bySet?.holdout ?? undefined] as [string, Aggregate, Aggregate | undefined]] : []),
    ...Object.entries(current.byGroup).map(([k, v]): [string, Aggregate, Aggregate | undefined] => [k, v, baseline.byGroup[k]]),
  ];
  for (const [group, after, before] of groups) {
    for (const [metric, read] of DIFF_METRICS) {
      const a = read(after);
      const b = before ? read(before) : null;
      rows.push({ group, metric, before: b, after: a, delta: a != null && b != null ? Math.round((a - b) * 100) / 100 : null });
    }
  }
  return { baseline: baselineName, rows };
}

export function renderReport(s: RunSummary, diff: BaselineDiff | null): string {
  const out: string[] = [];
  out.push(`# Plan writer eval: ${s.meta.label}`, '');
  out.push(`Started ${s.meta.startedAt}, finished ${s.meta.finishedAt}. Writer model: ${s.meta.model}. Grader model: ${s.meta.graderModel}. Runs per archetype: ${s.meta.runs}.`, '');
  out.push('Synthetic eval households only. Costs are the CLI\'s list-price figures, not billed on a subscription.', '');
  out.push('## Scorecard', '');
  out.push('| Archetype | Writes | Checks first/retry/failed | Code score | Finding recall | Finding precision | Dropped invalid/redundant | Failed writes: proposed recall / precision | Journey ok | Text issues | Unassigned | Properties ok | Tool calls | Latency s | Rubric mean |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [k, a] of Object.entries(s.byGroup)) out.push(scoreRow(k, a));
  out.push(scoreRow('**overall**', s.overall));
  if (s.bySet) {
    out.push(scoreRow('**tuned**', s.bySet.tuned));
    if (s.bySet.holdout) out.push(scoreRow('**holdout**', s.bySet.holdout));
  }
  out.push('');
  out.push('### Rubric (1 to 5)', '');
  out.push(`| Archetype | ${RUBRIC_DIMENSIONS.join(' | ')} |`, `|---|${RUBRIC_DIMENSIONS.map(() => '---').join('|')}|`);
  for (const [k, a] of [...Object.entries(s.byGroup), ['**overall**', s.overall] as const]) out.push(`| ${k} | ${RUBRIC_DIMENSIONS.map((d) => num(a.rubric[d] ?? null)).join(' | ')} |`);
  out.push('');
  const notional = s.writes.reduce((sum, w) => sum + (w.transcript?.attempts.reduce((x, a) => x + a.notionalCostUsd, 0) ?? 0), 0);
  out.push(`Writer list-price total (not billed): $${notional.toFixed(2)}.`, '');

  if (diff) {
    out.push(`## Against baseline ${diff.baseline}`, '', '| Group | Metric | Before | After | Delta |', '|---|---|---|---|---|');
    for (const r of diff.rows.filter((r) => r.delta !== 0)) out.push(`| ${r.group} | ${r.metric} | ${num(r.before)} | ${num(r.after)} | ${r.delta == null ? 'n/a' : (r.delta > 0 ? '+' : '') + r.delta} |`);
    out.push('');
  }

  out.push('## Worst examples', '');
  const worst = [...s.writes].sort((x, y) => x.grades.score + (x.rubric?.mean ?? 5) / 5 - (y.grades.score + (y.rubric?.mean ?? 5) / 5)).slice(0, 3);
  for (const w of worst) {
    out.push(`### ${groupKey(w)} run ${w.run}: code ${pct(w.grades.score)}, rubric ${num(w.rubric?.mean ?? null)}`, '');
    out.push(`Household ${w.household.tenantName} (${w.household.email}).`, '');
    const f = failures(w);
    if (f.length > 0) out.push(...f.slice(0, 12).map((x) => `- ${x}`), '');
    if (w.rubric) out.push(`Rubric's weakest point: ${w.rubric.worst}`, '');
    if (w.planText) out.push('```', w.planText.split('\n').slice(0, 24).join('\n'), '```', '');
  }

  out.push('## Every write', '');
  for (const w of s.writes) {
    const f = failures(w);
    out.push(`- ${groupKey(w)} run ${w.run}: ${w.status}, code ${pct(w.grades.score)}, rubric ${num(w.rubric?.mean ?? null)}, ${w.grades.tools.calls} tool calls, ${Math.round(w.wallMs / 1000)}s${f.length ? `. ${f.length} issue(s)` : ''}`);
  }
  out.push('');
  return out.join('\n');
}

/** A few lines for stdout. */
export function shortSummary(s: RunSummary, dir: string): string {
  const o = s.overall;
  return [
    `Plan eval "${s.meta.label}": ${o.writes} writes, checks first/retry/failed ${o.passedFirst}/${o.passedRetry}/${o.failed}`,
    ...(s.bySet ? [`tuned: code ${pct(s.bySet.tuned.codeScore)}, first-try ${s.bySet.tuned.passedFirst}/${s.bySet.tuned.writes}, rubric ${num(s.bySet.tuned.rubric.mean ?? null)}${s.bySet.holdout ? ` | holdout: code ${pct(s.bySet.holdout.codeScore)}, first-try ${s.bySet.holdout.passedFirst}/${s.bySet.holdout.writes}, rubric ${num(s.bySet.holdout.rubric.mean ?? null)}` : ''}`] : []),
    `code score ${pct(o.codeScore)}, finding recall ${pct(o.findingRecall)}, precision ${pct(o.findingPrecision)}, journey ok ${pct(o.journeyOk)}, rubric mean ${num(o.rubric.mean ?? null)}`,
    ...Object.entries(s.byGroup).map(([k, a]) => `  ${k}: code ${pct(a.codeScore)}, rubric ${num(a.rubric.mean ?? null)}, ${num(a.toolCalls)} tool calls, ${num(a.latencySec)}s`),
    `Report: ${dir}/report.md`,
  ].join('\n');
}
