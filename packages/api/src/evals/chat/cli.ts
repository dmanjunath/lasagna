/**
 * The chat eval harness (development only).
 *
 *   pnpm -F @lasagna/api eval:chat [--archetype a,b] [--case id,id] [--runs n] [--model sonnet|opus]
 *     [--grader-model sonnet] [--label name] [--baseline <dir>] [--no-rubric] [--concurrency n]
 *   pnpm -F @lasagna/api eval:chat --list       the archetypes and the cases each gets
 *   pnpm -F @lasagna/api eval:chat --cleanup    delete the chat eval households (never the plan harness's)
 *
 * Seeds the plan harness's synthetic households in the LOCAL database, plants a
 * synthetic identity on each (a full name, account masks, property addresses)
 * for the PII checks, writes each one's Default plan with the real writer, then
 * asks each case's conversation of real chat (its system prompt, tools,
 * context and scrubbing) through the developer's Claude Code CLI (their
 * subscription, no API credit). Grades every turn in code and every
 * conversation with a rubric, and leaves a report in packages/api/_evals/chat/.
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

/** A small worker pool. */
async function pool<T>(items: readonly T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  process.env.DATABASE_URL = hostDatabaseUrl(args);
  // The Default plan through the developer's CLI, as the plan harness writes it.
  process.env.PLAN_WRITER_AGENT = 'on';
  process.env.PLAN_LLM_PROVIDER = 'claude-cli';
  process.env.SUGGESTIONS_MODE = 'apply-then-tell';
  // No paid model call can start from this process (the CLI child never gets ANTHROPIC_API_KEY either).
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.SAIL_RESEARCH_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.INFERENCE_PROVIDER = 'openrouter';

  const { assertLocalDatabase, deleteEvalHouseholds } = await import('../plan-writer/seed.js');
  assertLocalDatabase();
  const { assertDevOnly, cliModel } = await import('../../lib/dev/claude-cli.js');
  assertDevOnly();
  const { listArchetypes, archetype, archetypeProblems } = await import('../plan-writer/archetypes.js');
  const { casesFor, caseProblems, listCases } = await import('./cases.js');

  const problems = caseProblems(listArchetypes());
  if (problems.length > 0) throw new Error(problems.join('. '));
  const only = typeof args.case === 'string' ? args.case.split(',').map((x) => x.trim()) : undefined;
  if (only) for (const id of only) if (!listCases().some((c) => c.id === id)) throw new Error(`Unknown case "${id}". Known: ${listCases().map((c) => c.id).join(', ')}`);

  if (args.list) {
    for (const c of listCases()) console.log(`${c.id.padEnd(26)} ${c.category.padEnd(14)} ${c.title} (${c.turns.length} turn${c.turns.length > 1 ? 's' : ''})`);
    console.log('');
    for (const a of listArchetypes()) console.log(`${a.key.padEnd(24)} ${casesFor(a).map((c) => c.id).join(', ')}`);
    return;
  }
  if (args.cleanup) {
    // Only the chat harness's own households (run.ts tags them "-chat-"), never the plan harness's.
    console.log(`Deleted ${await deleteEvalHouseholds((name) => name.includes('-chat-'))} chat eval household(s).`);
    return;
  }

  const all = listArchetypes();
  const chosen = (typeof args.archetype === 'string' ? args.archetype.split(',').map((k) => archetype(k.trim())) : all).filter((a) => casesFor(a, only).length > 0);
  for (const a of chosen) {
    const p = archetypeProblems(a);
    if (p.length > 0) throw new Error(`${a.key}: ${p.join('. ')}`);
  }
  if (chosen.length === 0) throw new Error('No archetype gets the chosen cases.');

  const runs = Math.max(1, Number(args.runs ?? 1));
  const label = typeof args.label === 'string' ? args.label.replace(/[^a-z0-9-]/gi, '-') : 'run';
  const model = typeof args.model === 'string' ? args.model : 'sonnet';
  const graderModel = typeof args['grader-model'] === 'string' ? args['grader-model'] : 'sonnet';
  const concurrency = Math.max(1, Number(args.concurrency ?? 3));
  const { prepareHousehold, runCase } = await import('./run.js');
  const { summarize, diffAgainst, renderReport, shortSummary } = await import('./report.js');

  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = resolve(fileURLToPath(new URL('../../../_evals/chat', import.meta.url)), `${stamp}-${label}`);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  const log = (line: string) => console.log(line);
  log(`Chat eval "${label}": ${chosen.length} archetype(s) x ${runs} run(s), chat ${model}, grader ${graderModel}, Default plans ${cliModel()}. Output ${dir}`);

  // 1. The households, each with its Default plan.
  const prepared: Awaited<ReturnType<typeof prepareHousehold>>[] = [];
  const households = chosen.flatMap((a) => Array.from({ length: runs }, (_, r) => ({ a, r: r + 1 })));
  await pool(households, concurrency, async ({ a, r }) => {
    try {
      prepared.push(await prepareHousehold(a, all.indexOf(a), r, label, (l) => log(`[${a.key} #${r}]${l}`)));
    } catch (e) {
      log(`[${a.key} #${r}] seeding failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    }
  });

  // 2. Every case's conversation on its household.
  const jobs = prepared.flatMap((p) => casesFor(p.archetype, only).map((c) => ({ p, c })));
  log(`${jobs.length} conversation(s).`);
  const convs: Awaited<ReturnType<typeof runCase>>[] = [];
  // The subscription's session limit fails every call after it: stop asking, and leave those cases out.
  let limitHit: string | null = null;
  await pool(jobs, concurrency, async ({ p, c }) => {
    const tag = `[${p.archetype.key} #${p.run} ${c.id}]`;
    if (limitHit) return;
    try {
      const out = await runCase(p, c, { model, graderModel, rubric: !args['no-rubric'], log: (l) => log(`${tag}${l}`) });
      const hit = out.turns.map((t) => t.transcript.error).find((e) => e && /session limit|usage limit|rate limit/i.test(e));
      if (hit) {
        limitHit ??= hit;
        log(`${tag} hit the subscription limit, left out of the report: ${hit.slice(0, 160)}`);
        return;
      }
      convs.push(out);
      writeFileSync(join(dir, 'transcripts', `${out.archetype}-${out.caseId}-${out.run}.json`), JSON.stringify(out, null, 2));
      log(`${tag} code ${Math.round(out.score * 100)}%, rubric ${out.rubric?.mean ?? 'n/a'}`);
    } catch (e) {
      log(`${tag} failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    }
  });

  // Set inside the workers, so TypeScript cannot see it change.
  const stopped = limitHit as string | null;
  if (stopped) log(`Stopped early at the subscription limit. ${jobs.length - convs.length} case(s) left out. ${stopped.slice(0, 200)}`);
  convs.sort((x, y) => x.archetype.localeCompare(y.archetype) || x.caseId.localeCompare(y.caseId) || x.run - y.run);
  const summary = summarize(
    convs,
    { label, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), model, graderModel, planModel: cliModel(), runs, archetypes: chosen.map((a) => a.key), cases: [...new Set(jobs.map((j) => j.c.id))] },
    prepared.map((p) => ({ archetype: p.archetype.key, run: p.run, tenantName: p.household.tenantName, defaultPlan: p.facts.defaultPlan.status, planSec: Math.round(p.planMs / 1000) })),
  );
  let diff = null;
  if (typeof args.baseline === 'string') {
    const baseDir = resolve(args.baseline);
    diff = diffAgainst(summary, JSON.parse(readFileSync(join(baseDir, 'results.json'), 'utf8')), baseDir.split('/').pop()!);
  }
  // results.json without the transcripts (they are in transcripts/), so a baseline stays small.
  writeFileSync(join(dir, 'results.json'), JSON.stringify({
    ...summary,
    conversations: summary.conversations.map((c) => ({ ...c, turns: c.turns.map(({ transcript: t, ...rest }) => ({ ...rest, answer: t.text, toolCalls: t.toolCalls.map((x) => x.name), numTurns: t.numTurns, ms: t.totalMs, error: t.error })) })),
  }, null, 2));
  writeFileSync(join(dir, 'report.md'), renderReport(summary, diff));
  console.log(`\n${shortSummary(summary, dir)}`);
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exit(1);
  });
