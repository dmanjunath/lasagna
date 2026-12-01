/**
 * Refresh packages/core/src/rules/financial-rules.json for a year from the IRS
 * and SSA pages (lib/rules-refresh.ts). No database: it reads and writes the
 * file only.
 *
 *   pnpm -F @lasagna/api rules:refresh [--year 2027] [--extractor claude-cli|openrouter] [--dry-run] [--summary-out <path>]
 *
 * --extractor claude-cli (the default) uses your Claude Code login and is for
 * development only. openrouter needs OPENROUTER_API_KEY (this repo's
 * .github/workflows/rules-refresh.yml uses it).
 *
 * It writes passing rules under years["<year>"] in the grouped file and adds
 * or updates their source under sources.
 *
 * lib/llm.ts meters each call with an activity_events row. That write is
 * fire-and-forget (lib/activity.ts catches and logs its error), so a missing or
 * unreachable DATABASE_URL prints one error line per call and nothing else.
 * The process exits explicitly so a pending connection attempt cannot hold it.
 *
 * Exit code 0 when it ran, even when nothing changed or some rules failed
 * their checks (the summary lists them). Non-zero only on a crash.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { claudeCliExtractor, openRouterExtractor, refreshRules } from '../lib/rules-refresh.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      year: { type: 'string' },
      extractor: { type: 'string', default: 'claude-cli' },
      'dry-run': { type: 'boolean', default: false },
      'summary-out': { type: 'string' },
    },
  });
  const year = values.year === undefined ? undefined : Number(values.year);
  if (year !== undefined && !(Number.isInteger(year) && year >= 2000 && year <= 2100)) throw new Error(`--year must be a year, got ${values.year}`);
  if (values.extractor !== 'claude-cli' && values.extractor !== 'openrouter') throw new Error(`--extractor must be claude-cli or openrouter, got ${values.extractor}`);

  const res = await refreshRules({
    year,
    dryRun: values['dry-run'],
    extractor: values.extractor === 'openrouter' ? openRouterExtractor() : claudeCliExtractor(),
  });
  console.log(res.text);
  if (values['summary-out']) writeFileSync(values['summary-out'], res.markdown);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
