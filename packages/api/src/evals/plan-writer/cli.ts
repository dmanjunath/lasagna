/**
 * The plan writer eval harness (development only).
 *
 *   pnpm -F @lasagna/api eval:plans [--archetype a,b] [--runs n] [--model opus|sonnet]
 *     [--grader-model sonnet] [--label name] [--baseline <dir>] [--no-rubric]
 *     [--no-scenario] [--concurrency n]
 *   pnpm -F @lasagna/api eval:plans --list          the archetypes
 *   pnpm -F @lasagna/api eval:plans --seed-only     seed and print each basis, no model call
 *   pnpm -F @lasagna/api eval:plans --cleanup       delete every eval household
 *
 * Seeds synthetic households in the LOCAL database, writes each one's Default
 * plan (and its scenario) with the real writer through the developer's Claude
 * Code CLI (PLAN_LLM_PROVIDER=claude-cli, their subscription, no API credit),
 * grades every write, and leaves a report in packages/api/_evals/.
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

/** The host's view of the compose database: .env points the API container at db:5432, which docker-compose.yml publishes on localhost:5439. */
function hostDatabaseUrl(args: Args): string {
  const given = (typeof args['database-url'] === 'string' && args['database-url']) || process.env.EVAL_DATABASE_URL || process.env.DATABASE_URL || '';
  return given.replace('@db:5432/', '@localhost:5439/');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  process.env.DATABASE_URL = hostDatabaseUrl(args);
  // The writer through the developer's CLI, the agent on, suggestions counted as in production.
  process.env.PLAN_WRITER_AGENT = 'on';
  process.env.PLAN_LLM_PROVIDER = 'claude-cli';
  process.env.SUGGESTIONS_MODE = 'apply-then-tell';
  if (typeof args.model === 'string') process.env.CLAUDE_CLI_MODEL = args.model;
  // No paid model call can start from this process: the retirement part's
  // strategy section (an OpenRouter call) fails fast and is left out (it never throws).
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.SAIL_RESEARCH_API_KEY;
  process.env.INFERENCE_PROVIDER = 'openrouter';

  const { assertLocalDatabase, deleteEvalHouseholds, seedArchetype } = await import('./seed.js');
  assertLocalDatabase();
  const { listAllArchetypes: listArchetypes, archetype, archetypeProblems } = await import('./archetypes.js');

  if (args.list) {
    for (const a of listArchetypes()) console.log(`${a.key.padEnd(24)} ${a.title}${a.scenario ? ` [scenario: ${a.scenario.text}]` : ''}`);
    return;
  }
  if (args.cleanup) {
    console.log(`Deleted ${await deleteEvalHouseholds()} eval household(s).`);
    return;
  }

  const chosen = typeof args.archetype === 'string' ? args.archetype.split(',').map((k) => archetype(k.trim())) : listArchetypes();
  for (const a of chosen) {
    const problems = archetypeProblems(a);
    if (problems.length > 0) throw new Error(`${a.key}: ${problems.join('. ')}`);
  }
  const { readBasisFor, runArchetype } = await import('./run.js');

  if (args['seed-only']) {
    for (const a of chosen) {
      const h = await seedArchetype(a, `seed-${Date.now().toString(36)}`);
      const b = await readBasisFor(h, a);
      console.log(`${a.key}: ${h.email}\n  as seeded: ${JSON.stringify(b.raw)}\n  with the planted fixes: ${JSON.stringify(b.fixed)}\n  expected stage: ${a.expected.stage}${b.fixed.stage === a.expected.stage ? '' : '  <-- MISMATCH'}`);
    }
    return;
  }

  const runs = Math.max(1, Number(args.runs ?? 1));
  const label = typeof args.label === 'string' ? args.label.replace(/[^a-z0-9-]/gi, '-') : 'run';
  const graderModel = typeof args['grader-model'] === 'string' ? args['grader-model'] : 'sonnet';
  const concurrency = Math.max(1, Number(args.concurrency ?? 2));
  const { cliModel } = await import('../../lib/dev/claude-cli.js');
  const { summarize, diffAgainst, renderReport, shortSummary } = await import('./report.js');

  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = resolve(fileURLToPath(new URL('../../../_evals', import.meta.url)), `${stamp}-${label}`);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  const log = (line: string) => console.log(line);
  log(`Plan eval "${label}": ${chosen.length} archetype(s) x ${runs} run(s), writer ${cliModel()}, grader ${graderModel}. Output ${dir}`);

  const jobs = chosen.flatMap((a) => Array.from({ length: runs }, (_, r) => ({ a, r: r + 1 })));
  const writes: Awaited<ReturnType<typeof runArchetype>> = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (next < jobs.length) {
        const { a, r } = jobs[next++]!;
        log(`[${a.key} #${r}]`);
        try {
          const out = await runArchetype(a, r, { runs, label, graderModel, rubric: !args['no-rubric'], scenarios: !args['no-scenario'], log: (l) => log(`[${a.key} #${r}]${l}`) });
          for (const w of out) {
            writes.push(w);
            writeFileSync(join(dir, 'transcripts', `${w.archetype}-${w.run}-${w.kind}.json`), JSON.stringify({ transcript: w.transcript, plan: w.plan, suggestions: w.suggestions, observations: w.observations, grades: w.grades, rubric: w.rubric }, null, 2));
          }
        } catch (e) {
          log(`[${a.key} #${r}] failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
        }
      }
    }),
  );

  writes.sort((x, y) => x.archetype.localeCompare(y.archetype) || x.run - y.run || x.kind.localeCompare(y.kind));
  const summary = summarize(writes, { label, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), model: cliModel(), graderModel, runs, archetypes: chosen.map((a) => a.key) });
  let diff = null;
  if (typeof args.baseline === 'string') {
    const baseDir = resolve(args.baseline);
    diff = diffAgainst(summary, JSON.parse(readFileSync(join(baseDir, 'results.json'), 'utf8')), baseDir.split('/').pop()!);
  }
  writeFileSync(join(dir, 'results.json'), JSON.stringify({ ...summary, writes: summary.writes.map(({ transcript: _t, ...w }) => w) }, null, 2));
  writeFileSync(join(dir, 'report.md'), renderReport(summary, diff));
  console.log(`\n${shortSummary(summary, dir)}`);
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exit(1);
  });
