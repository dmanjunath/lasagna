import { totals } from './graders.js';
import type { HouseholdResult } from './run.js';

/** The run's summary (results.json) and the human report (report.md). */

export interface Summary {
  label: string;
  startedAt: string;
  finishedAt: string;
  model: string;
  graderModel: string;
  tuned: ReturnType<typeof totals>;
  holdout: ReturnType<typeof totals>;
  all: ReturnType<typeof totals>;
  rubricMean: number | null;
  meanNotionalCostUsd: number;
  meanWallMs: number;
  failures: number;
  households: Array<Omit<HouseholdResult, 'transcript' | 'household'> & { tenant: string }>;
}

const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 1000) / 1000 : null);

export function summarize(results: readonly HouseholdResult[], meta: { label: string; startedAt: string; finishedAt: string; model: string; graderModel: string }): Summary {
  const pick = (f: (r: HouseholdResult) => boolean) => totals(results.filter(f).map((r) => ({ grades: r.grades, clean: r.clean })));
  const rubric = results.flatMap((r) => r.rubric?.scores.map((s) => s.usefulness) ?? []);
  return {
    ...meta,
    tuned: pick((r) => !r.holdout),
    holdout: pick((r) => r.holdout),
    all: pick(() => true),
    rubricMean: mean(rubric),
    meanNotionalCostUsd: mean(results.map((r) => r.notionalCostUsd)) ?? 0,
    meanWallMs: Math.round(mean(results.map((r) => r.wallMs)) ?? 0),
    failures: results.filter((r) => r.result === 'failed').length,
    households: results.map(({ transcript: _t, household, ...r }) => ({ ...r, tenant: household.tenantName })),
  };
}

const pct = (x: number | null) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);

function block(name: string, t: ReturnType<typeof totals>): string[] {
  return [
    `### ${name}`,
    '',
    `Recall ${pct(t.recall)}, precision ${pct(t.precision)}. False positives ${t.falsePositives} (on clean households ${t.cleanFalsePositives}). User-set rows touched ${t.userSetTouched}. Bulk counts wrong ${t.bulkCountWrong}, dropped for a wrong count ${t.droppedForCount}. Reasons breaking the copy rules ${t.reasonProblems}.`,
    '',
    '| Kind | Planted | Found | Suggested | Right | Recall | Precision |',
    '|---|---|---|---|---|---|---|',
    ...t.byKind.map((k) => `| ${k.kind} | ${k.planted} | ${k.found} | ${k.suggested} | ${k.right} | ${pct(k.recall)} | ${pct(k.precision)} |`),
    '',
  ];
}

export function renderReport(s: Summary, baseline: Summary | null): string {
  const lines = [
    `# Suggestions eval: ${s.label}`,
    '',
    `${s.startedAt} to ${s.finishedAt}. Job model ${s.model}, grader ${s.graderModel}. ${s.households.length} household run(s), ${s.failures} failed.`,
    `Mean notional cost per household run $${s.meanNotionalCostUsd.toFixed(3)} (CLI list price, before the production cache), mean wall time ${Math.round(s.meanWallMs / 1000)}s. Rubric mean usefulness of reasons ${s.rubricMean ?? 'n/a'} of 5.`,
    '',
    ...block('Tuned set', s.tuned),
    ...block('Holdout set', s.holdout),
  ];
  if (baseline) {
    lines.push('## Against the baseline', '', `| | Baseline (${baseline.label}) | This run |`, '|---|---|---|');
    for (const [name, a, b] of [['Tuned recall', baseline.tuned.recall, s.tuned.recall], ['Tuned precision', baseline.tuned.precision, s.tuned.precision], ['Holdout recall', baseline.holdout.recall, s.holdout.recall], ['Holdout precision', baseline.holdout.precision, s.holdout.precision]] as const) {
      lines.push(`| ${name} | ${pct(a)} | ${pct(b)} |`);
    }
    lines.push(`| Clean false positives | ${baseline.all.cleanFalsePositives} | ${s.all.cleanFalsePositives} |`, `| Rubric mean | ${baseline.rubricMean ?? 'n/a'} | ${s.rubricMean ?? 'n/a'} |`, `| Mean notional cost | $${baseline.meanNotionalCostUsd.toFixed(3)} | $${s.meanNotionalCostUsd.toFixed(3)} |`, '');
  }
  lines.push('## Households', '');
  for (const h of s.households) {
    lines.push(`### ${h.archetype} #${h.run}${h.holdout ? ' (holdout)' : ''}${h.clean ? ' (clean)' : ''}: ${h.result}`, '');
    lines.push(`Found ${h.grades.matched.join(', ') || 'none'}. Missed ${h.grades.missed.join(', ') || 'none'}. ${Math.round(h.wallMs / 1000)}s, ${h.toolCalls} tool calls, notional $${h.notionalCostUsd.toFixed(3)}.`, '');
    for (const st of h.stored) lines.push(`- ${st.subject ?? st.entity}: ${st.change ?? JSON.stringify(st.newValue)} (${st.kind}, ${st.confidence ?? '?'}). "${st.reason}"`);
    for (const fp of h.grades.falsePositives) lines.push(`- FALSE POSITIVE: ${fp.subject}: ${fp.change}`);
    for (const d of h.grades.dropped) lines.push(`- dropped: ${d}`);
    for (const p of h.grades.reasonProblems) lines.push(`- reason problem (${p.problem}): ${p.reason}`);
    if (h.rubric) lines.push(`- rubric mean ${h.rubric.mean}, worst: ${h.rubric.worst}`);
    if (h.rubricError) lines.push(`- rubric failed: ${h.rubricError}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function shortSummary(s: Summary, dir: string): string {
  return `Tuned recall ${pct(s.tuned.recall)} precision ${pct(s.tuned.precision)}. Holdout recall ${pct(s.holdout.recall)} precision ${pct(s.holdout.precision)}. Clean false positives ${s.all.cleanFalsePositives}. User-set touched ${s.all.userSetTouched}. Rubric ${s.rubricMean ?? 'n/a'}. Notional $${s.meanNotionalCostUsd.toFixed(3)}/household. Report: ${dir}/report.md`;
}
