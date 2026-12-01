/**
 * The suggestions job eval harness (development only).
 *
 *   pnpm -F @lasagna/api eval:suggestions [--set tuned|holdout|all] [--archetype a,b] [--runs n]
 *     [--model sonnet] [--grader-model sonnet] [--label name] [--baseline <dir>] [--no-rubric] [--concurrency 1|2] [--keep]
 *   pnpm -F @lasagna/api eval:suggestions --list
 *   pnpm -F @lasagna/api eval:suggestions --cleanup     delete every "-sugg-" eval household
 *
 * Seeds synthetic households (eval-<key>-sugg-…, owner password123 at
 * @eval.lasagna.local) in the LOCAL database, runs the real suggestions job on
 * each through the developer's Claude Code CLI (PLAN_LLM_PROVIDER=claude-cli,
 * their subscription, no API credit), grades what it stored, and writes a
 * report to packages/api/_evals/suggestions/. Households are deleted at the
 * end unless --keep.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Args = Record<string, string | boolean>;
function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] && !argv[i + 1]!.startsWith('--')) out[k] = argv[++i]!;
    else out[k] = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const given = (typeof args['database-url'] === 'string' && args['database-url']) || process.env.EVAL_DATABASE_URL || process.env.DATABASE_URL || '';
  process.env.DATABASE_URL = given.replace('@db:5432/', '@localhost:5439/');
  process.env.PLAN_LLM_PROVIDER = 'claude-cli';
  process.env.SUGGESTIONS_JOB = 'on';
  if (typeof args.model === 'string') process.env.SUGGESTIONS_CLI_MODEL = args.model;
  // No paid model call can start from this process.
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.SAIL_RESEARCH_API_KEY;

  const { deleteSuggestionHouseholds } = await import('./seed.js');
  const { assertLocalDatabase } = await import('../plan-writer/seed.js');
  assertLocalDatabase();
  const { archetype, archetypeProblems, listAllArchetypes } = await import('./archetypes.js');
  if (args.list) {
    for (const a of listAllArchetypes()) console.log(`${a.key.padEnd(24)} ${a.holdout ? '[holdout] ' : ''}${a.clean ? '[clean] ' : ''}${a.title}`);
    return;
  }
  if (args.cleanup) {
    console.log(`Deleted ${await deleteSuggestionHouseholds()} suggestions eval household(s).`);
    return;
  }
  const set = typeof args.set === 'string' ? args.set : 'all';
  const chosen = typeof args.archetype === 'string'
    ? args.archetype.split(',').map((k) => archetype(k.trim()))
    : listAllArchetypes().filter((a) => set === 'all' || (set === 'holdout') === (a.holdout === true));
  for (const a of chosen) {
    const p = archetypeProblems(a);
    if (p.length) throw new Error(`${a.key}: ${p.join('. ')}`);
  }
  const runs = Math.max(1, Number(args.runs ?? 1));
  const label = typeof args.label === 'string' ? args.label.replace(/[^a-z0-9-]/gi, '-') : 'run';
  const graderModel = typeof args['grader-model'] === 'string' ? args['grader-model'] : 'sonnet';
  // The machine is memory-constrained: never more than 2 CLI processes at once.
  const concurrency = Math.min(2, Math.max(1, Number(args.concurrency ?? 2)));
  const { runArchetype } = await import('./run.js');
  const { summarize, renderReport, shortSummary } = await import('./report.js');
  const { cliSuggestionModel } = await import('../../lib/dev/suggestions-agent-claude-cli.js');

  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = resolve(fileURLToPath(new URL('../../../_evals/suggestions', import.meta.url)), `${stamp}-${label}`);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  console.log(`Suggestions eval "${label}": ${chosen.length} archetype(s) x ${runs} run(s), job ${cliSuggestionModel()}, grader ${graderModel}, ${concurrency} at a time. Output ${dir}`);

  const jobs = chosen.flatMap((a) => Array.from({ length: runs }, (_, r) => ({ a, r: r + 1 })));
  const results: Awaited<ReturnType<typeof runArchetype>>[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const { a, r } = jobs[next++]!;
      try {
        const out = await runArchetype(a, r, { label, rubric: !args['no-rubric'], graderModel, log: (l) => console.log(`[${a.key} #${r}]${l}`) });
        results.push(out);
        writeFileSync(join(dir, 'transcripts', `${a.key}-${r}.json`), JSON.stringify({ transcript: out.transcript, stored: out.stored, grades: out.grades, rubric: out.rubric }, null, 2));
      } catch (e) {
        console.log(`[${a.key} #${r}] failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      }
    }
  }));
  results.sort((x, y) => x.archetype.localeCompare(y.archetype) || x.run - y.run);
  const summary = summarize(results, { label, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), model: cliSuggestionModel(), graderModel });
  const baseline = typeof args.baseline === 'string' ? (JSON.parse(readFileSync(join(resolve(args.baseline), 'results.json'), 'utf8')) as typeof summary) : null;
  writeFileSync(join(dir, 'results.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(dir, 'report.md'), renderReport(summary, baseline));
  if (!args.keep) console.log(`Cleaned up ${await deleteSuggestionHouseholds()} eval household(s).`);
  console.log(`\n${shortSummary(summary, dir)}`);
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exit(1);
  });
