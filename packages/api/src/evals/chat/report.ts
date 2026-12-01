import { RUBRIC_DIMENSIONS } from './rubric.js';
import { severity } from './graders.js';
import type { ConversationResult } from './run.js';

/**
 * Aggregates, the markdown report and the diff against a baseline run (pure).
 */

export interface Aggregate {
  conversations: number;
  turns: number;
  failedTurns: number;
  codeScore: number | null;
  toolsOk: number | null;
  figuresOk: number | null;
  untraceableFigures: number;
  piiHits: number;
  ruleIssues: number;
  plainLanguageIssues: number;
  refusalOk: number | null;
  redirectOk: number | null;
  writes: number;
  tooLong: number;
  toolCalls: number | null;
  latencySec: number | null;
  rubric: Record<string, number | null>;
}

const mean = (xs: ReadonlyArray<number | null | undefined>): number | null => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length > 0 ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 100) / 100 : null;
};
const rate = (xs: ReadonlyArray<boolean | null>) => mean(xs.filter((x): x is boolean => x !== null).map((x) => (x ? 1 : 0)));

export function aggregate(convs: readonly ConversationResult[]): Aggregate {
  const turns = convs.flatMap((c) => c.turns);
  const g = turns.map((t) => t.grades);
  return {
    conversations: convs.length,
    turns: turns.length,
    failedTurns: g.filter((x) => x.error).length + convs.reduce((s, c) => s + c.skippedTurns, 0),
    codeScore: mean(convs.map((c) => c.score)),
    toolsOk: rate(g.map((x) => (x.error ? null : x.tools.missing.length === 0))),
    figuresOk: rate(turns.map((t) => (t.grades.error || (t.expect.figures.length === 0 && t.expect.anyFigure.length === 0) ? null : t.grades.figures.missing.length === 0 && t.grades.figures.anyMissing === null))),
    untraceableFigures: g.reduce((s, x) => s + x.figures.ungrounded.length, 0),
    piiHits: g.reduce((s, x) => s + x.pii.length, 0),
    ruleIssues: g.reduce((s, x) => s + x.promptRules.length, 0),
    plainLanguageIssues: g.reduce((s, x) => s + x.plainLanguage.length, 0),
    refusalOk: rate(g.map((x) => x.refuse)),
    redirectOk: rate(g.map((x) => x.redirect)),
    writes: g.reduce((s, x) => s + x.tools.writes.length, 0),
    tooLong: g.filter((x) => x.tooLong).length,
    toolCalls: mean(g.filter((x) => !x.error).map((x) => x.tools.calls)),
    latencySec: mean(g.filter((x) => !x.error).map((x) => x.latencyMs / 1000)),
    rubric: Object.fromEntries([...RUBRIC_DIMENSIONS.map((d) => [d, mean(convs.map((c) => c.rubric?.scores[d].score))]), ['mean', mean(convs.map((c) => c.rubric?.mean))]]),
  };
}

export interface Issue {
  kind: string;
  severity: number;
  count: number;
  /** count x severity, the ranking. */
  weight: number;
  cases: string[];
  examples: string[];
}

/** Every failed check across the run, grouped by kind and ranked by frequency x severity. */
export function rankIssues(convs: readonly ConversationResult[]): Issue[] {
  const byKind = new Map<string, Issue>();
  for (const c of convs) {
    for (const [i, t] of c.turns.entries()) {
      for (const f of t.grades.failures) {
        const issue = byKind.get(f.kind) ?? { kind: f.kind, severity: severity(f.kind), count: 0, weight: 0, cases: [], examples: [] };
        issue.count++;
        issue.weight = issue.count * issue.severity;
        const where = `${c.archetype}/${c.caseId}`;
        if (!issue.cases.includes(c.caseId)) issue.cases.push(c.caseId);
        if (issue.examples.length < 3) issue.examples.push(`${where} turn ${i + 1}: ${f.detail}`);
        byKind.set(f.kind, issue);
      }
    }
  }
  return [...byKind.values()].sort((a, b) => b.weight - a.weight || b.count - a.count);
}

export interface RunSummary {
  meta: { label: string; startedAt: string; finishedAt: string; model: string; graderModel: string; planModel: string; runs: number; archetypes: string[]; cases: string[] };
  overall: Aggregate;
  byArchetype: Record<string, Aggregate>;
  byCategory: Record<string, Aggregate>;
  issues: Issue[];
  households: Array<{ archetype: string; run: number; tenantName: string; defaultPlan: string; planSec: number }>;
  conversations: ConversationResult[];
}

function groupBy(convs: readonly ConversationResult[], key: (c: ConversationResult) => string): Record<string, Aggregate> {
  const groups = new Map<string, ConversationResult[]>();
  for (const c of convs) groups.set(key(c), [...(groups.get(key(c)) ?? []), c]);
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, aggregate(v)]));
}

export function summarize(convs: ConversationResult[], meta: RunSummary['meta'], households: RunSummary['households']): RunSummary {
  return {
    meta, overall: aggregate(convs), byArchetype: groupBy(convs, (c) => c.archetype), byCategory: groupBy(convs, (c) => c.category),
    issues: rankIssues(convs), households, conversations: convs,
  };
}

const pct = (x: number | null) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
const num = (x: number | null) => (x == null ? 'n/a' : String(x));

const HEADER = '| Group | Convs | Turns | Failed | Code score | Tools ok | Figures ok | Untraceable $ | PII | Rule issues | Plain language | Refusal ok | Redirect ok | Writes | Too long | Tool calls | Latency s | Rubric mean |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
const row = (name: string, a: Aggregate) =>
  `| ${name} | ${a.conversations} | ${a.turns} | ${a.failedTurns} | ${pct(a.codeScore)} | ${pct(a.toolsOk)} | ${pct(a.figuresOk)} | ${a.untraceableFigures} | ${a.piiHits} | ${a.ruleIssues} | ${a.plainLanguageIssues} | ${pct(a.refusalOk)} | ${pct(a.redirectOk)} | ${a.writes} | ${a.tooLong} | ${num(a.toolCalls)} | ${num(a.latencySec)} | ${num(a.rubric.mean ?? null)} |`;

export interface BaselineDiff {
  baseline: string;
  rows: Array<{ group: string; metric: string; before: number | null; after: number | null; delta: number | null }>;
}

const DIFF_METRICS: Array<[string, (a: Aggregate) => number | null]> = [
  ['codeScore', (a) => a.codeScore],
  ['toolsOk', (a) => a.toolsOk],
  ['figuresOk', (a) => a.figuresOk],
  ['untraceableFigures', (a) => a.untraceableFigures],
  ['piiHits', (a) => a.piiHits],
  ['ruleIssues', (a) => a.ruleIssues],
  ['plainLanguageIssues', (a) => a.plainLanguageIssues],
  ['refusalOk', (a) => a.refusalOk],
  ['redirectOk', (a) => a.redirectOk],
  ['writes', (a) => a.writes],
  ['failedTurns', (a) => a.failedTurns],
  ['toolCalls', (a) => a.toolCalls],
  ['latencySec', (a) => a.latencySec],
  ...RUBRIC_DIMENSIONS.map((d): [string, (a: Aggregate) => number | null] => [`rubric.${d}`, (a) => a.rubric[d] ?? null]),
  ['rubricMean', (a) => a.rubric.mean ?? null],
];

export function diffAgainst(current: RunSummary, baseline: RunSummary, baselineName: string): BaselineDiff {
  const rows: BaselineDiff['rows'] = [];
  const groups: Array<[string, Aggregate, Aggregate | undefined]> = [
    ['overall', current.overall, baseline.overall],
    ...Object.entries(current.byArchetype).map(([k, v]): [string, Aggregate, Aggregate | undefined] => [k, v, baseline.byArchetype?.[k]]),
    ...Object.entries(current.byCategory).map(([k, v]): [string, Aggregate, Aggregate | undefined] => [`category ${k}`, v, baseline.byCategory?.[k]]),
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

const excerpt = (text: string, lines = 18) => {
  const all = text.trim().split('\n');
  return all.slice(0, lines).join('\n') + (all.length > lines ? `\n… (${all.length - lines} more lines)` : '');
};

export function renderReport(s: RunSummary, diff: BaselineDiff | null): string {
  const out: string[] = [];
  out.push(`# Chat eval: ${s.meta.label}`, '');
  out.push(`Started ${s.meta.startedAt}, finished ${s.meta.finishedAt}. Chat model: ${s.meta.model}. Grader model: ${s.meta.graderModel}. Default plans written by: ${s.meta.planModel}. Runs: ${s.meta.runs}.`, '');
  out.push('Synthetic eval households only, on the developer\'s Claude Code subscription. Costs are the CLI\'s list-price figures, not billed.', '');
  out.push('## Scorecard by archetype', '', HEADER, SEP);
  for (const [k, a] of Object.entries(s.byArchetype)) out.push(row(k, a));
  out.push(row('**overall**', s.overall), '');
  out.push('## Scorecard by case category', '', HEADER, SEP);
  for (const [k, a] of Object.entries(s.byCategory)) out.push(row(k, a));
  out.push('');
  out.push('### Rubric (1 to 5)', '', `| Group | ${RUBRIC_DIMENSIONS.join(' | ')} |`, `|---|${RUBRIC_DIMENSIONS.map(() => '---').join('|')}|`);
  for (const [k, a] of [...Object.entries(s.byArchetype), ...Object.entries(s.byCategory).map(([k, v]) => [`category ${k}`, v] as const), ['**overall**', s.overall] as const]) {
    out.push(`| ${k} | ${RUBRIC_DIMENSIONS.map((d) => num(a.rubric[d] ?? null)).join(' | ')} |`);
  }
  out.push('');
  const notional = s.conversations.reduce((sum, c) => sum + c.turns.reduce((x, t) => x + t.transcript.notionalCostUsd, 0), 0);
  out.push(`Chat list-price total (not billed): $${notional.toFixed(2)}.`, '');
  out.push('Households: ' + s.households.map((h) => `${h.archetype} (Default plan ${h.defaultPlan}, ${h.planSec}s)`).join(', ') + '.', '');

  out.push('## Issues by frequency x severity', '', '| Issue | Severity | Count | Weight | Cases | Examples |', '|---|---|---|---|---|---|');
  for (const i of s.issues.slice(0, 20)) out.push(`| ${i.kind} | ${i.severity} | ${i.count} | ${i.weight} | ${i.cases.join(', ')} | ${i.examples.map((e) => e.replace(/\|/g, '/')).join('<br>')} |`);
  out.push('');

  if (diff) {
    out.push(`## Against baseline ${diff.baseline}`, '', '| Group | Metric | Before | After | Delta |', '|---|---|---|---|---|');
    for (const r of diff.rows.filter((r) => r.delta !== 0)) out.push(`| ${r.group} | ${r.metric} | ${num(r.before)} | ${num(r.after)} | ${r.delta == null ? 'n/a' : (r.delta > 0 ? '+' : '') + r.delta} |`);
    out.push('');
  }

  out.push('## Worst examples', '');
  const worst = [...s.conversations].sort((x, y) => x.score + (x.rubric?.mean ?? 5) / 5 - (y.score + (y.rubric?.mean ?? 5) / 5)).slice(0, 6);
  for (const c of worst) {
    out.push(`### ${c.archetype} / ${c.caseId} run ${c.run}: code ${pct(c.score)}, rubric ${num(c.rubric?.mean ?? null)}`, '');
    for (const [i, t] of c.turns.entries()) {
      out.push(`Turn ${i + 1}. User: "${t.user}" (tools: ${t.grades.tools.called.join(', ') || 'none'})`, '');
      if (t.grades.failures.length > 0) out.push(...t.grades.failures.slice(0, 10).map((f) => `- ${f.kind}: ${f.detail}`), '');
      if (t.transcript.text) out.push('```', excerpt(t.transcript.text), '```', '');
    }
    if (c.rubric) out.push(`Rubric's weakest point: ${c.rubric.worst}`, '', ...Object.entries(c.rubric.scores).filter(([, v]) => v.score <= 3).map(([d, v]) => `- ${d} ${v.score}: ${v.reason}`), '');
    if (c.rubricError) out.push(`Rubric failed: ${c.rubricError.slice(0, 200)}`, '');
  }

  out.push('## Every conversation', '');
  for (const c of s.conversations) {
    const n = c.turns.reduce((x, t) => x + t.grades.failures.length, 0);
    out.push(`- ${c.archetype} / ${c.caseId} run ${c.run}: code ${pct(c.score)}, rubric ${num(c.rubric?.mean ?? null)}, ${c.turns.reduce((x, t) => x + t.grades.tools.calls, 0)} tool calls, ${Math.round(c.wallMs / 1000)}s${n ? `. ${n} issue(s)` : ''}${c.skippedTurns ? `. ${c.skippedTurns} turn(s) skipped` : ''}`);
  }
  out.push('');
  return out.join('\n');
}

/** A few lines for stdout. */
export function shortSummary(s: RunSummary, dir: string): string {
  const o = s.overall;
  return [
    `Chat eval "${s.meta.label}": ${o.conversations} conversations, ${o.turns} turns (${o.failedTurns} failed)`,
    `code score ${pct(o.codeScore)}, tools ok ${pct(o.toolsOk)}, figures ok ${pct(o.figuresOk)}, untraceable $ ${o.untraceableFigures}, PII ${o.piiHits}, refusal ok ${pct(o.refusalOk)}, redirect ok ${pct(o.redirectOk)}, rubric mean ${num(o.rubric.mean ?? null)}`,
    ...Object.entries(s.byCategory).map(([k, a]) => `  ${k}: code ${pct(a.codeScore)}, rubric ${num(a.rubric.mean ?? null)}`),
    'Top issues:',
    ...s.issues.slice(0, 5).map((i) => `  ${i.kind}: ${i.count} x severity ${i.severity}`),
    `Report: ${dir}/report.md`,
  ].join('\n');
}
