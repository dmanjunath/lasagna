import { randomUUID } from 'node:crypto';
import { and, eq, inArray, accounts, categories, categoryGroups, holdings, planSuggestionItems, planSuggestions, securities, transactions } from '@lasagna/core';
import { db } from '../../lib/db.js';
import { runSuggestionsForHousehold } from '../../lib/suggestions-job.js';
import { describeItems } from '../../lib/suggestion-display.js';
import { readItems } from '../../lib/plan-suggestions.js';
import { onSuggestionAgentTranscript, type SuggestionCliTranscript } from '../../lib/dev/suggestions-agent-claude-cli.js';
import type { SeededHousehold } from '../plan-writer/seed.js';
import type { SuggestionArchetype } from './archetypes.js';
import { gradeHousehold, type HouseholdGrades, type ResolvedFinding, type StoredSuggestion } from './graders.js';
import { gradeReasons, type RubricGrade } from './rubric.js';
import { seedSuggestionArchetype } from './seed.js';

export interface HouseholdResult {
  archetype: string;
  holdout: boolean;
  clean: boolean;
  run: number;
  household: SeededHousehold;
  result: string;
  wallMs: number;
  stored: StoredSuggestion[];
  grades: HouseholdGrades;
  rubric: RubricGrade | null;
  rubricError: string | null;
  transcript: SuggestionCliTranscript | null;
  /** The CLI's list-price figure for the run (what an API call would roughly cost, before caching). */
  notionalCostUsd: number;
  toolCalls: number;
}

const transcripts = new Map<string, SuggestionCliTranscript>();
onSuggestionAgentTranscript((t) => transcripts.set(t.tenantId, t));

/** The planted findings with this household's ids. */
export async function resolveFindings(h: SeededHousehold, a: SuggestionArchetype): Promise<ResolvedFinding[]> {
  const out: ResolvedFinding[] = [];
  for (const f of a.findings) {
    const s = f.subject;
    let entityIds: string[] = [];
    let expectedRows: number | undefined;
    if ('merchant' in s) {
      const rows = await db.select({ id: transactions.id, src: transactions.categorySource }).from(transactions).where(and(eq(transactions.tenantId, h.tenantId), eq(transactions.merchantName, s.merchant)));
      entityIds = rows.map((r) => r.id);
      expectedRows = rows.filter((r) => r.src !== 'manual' && r.src !== 'rule').length;
    } else if ('ticker' in s) {
      entityIds = (await db.select({ id: holdings.id }).from(holdings).innerJoin(securities, eq(holdings.securityId, securities.id)).where(and(eq(holdings.tenantId, h.tenantId), eq(securities.tickerSymbol, s.ticker)))).map((r) => r.id);
    } else if ('account' in s) {
      entityIds = (await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, h.tenantId), eq(accounts.name, s.account)))).map((r) => r.id);
    } else {
      entityIds = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), eq(categories.name, s.category)))).map((r) => r.id);
    }
    const v = f.value;
    let valueIds: string[] = [];
    if ('categoryKeyIn' in v) valueIds = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, h.tenantId), inArray(categories.systemKey, v.categoryKeyIn)))).map((r) => r.id);
    if ('groupKey' in v) valueIds = (await db.select({ id: categoryGroups.id }).from(categoryGroups).where(and(eq(categoryGroups.tenantId, h.tenantId), eq(categoryGroups.systemKey, v.groupKey)))).map((r) => r.id);
    if ('accountNamed' in v) valueIds = (await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, h.tenantId), eq(accounts.name, v.accountNamed)))).map((r) => r.id);
    out.push({ ...f, entityIds, valueIds, ...(expectedRows != null ? { expectedRows } : {}) });
  }
  return out;
}

/** What the job stored for the household, as the grader and the report read it. */
async function readStored(tenantId: string): Promise<StoredSuggestion[]> {
  const rows = await db
    .select({ id: planSuggestions.id, entity: planSuggestions.entity, field: planSuggestions.field, kind: planSuggestions.kind, newValue: planSuggestions.newValue, reason: planSuggestions.reason, confidence: planSuggestions.confidence, rule: planSuggestions.rule, itemId: planSuggestionItems.id, entityId: planSuggestionItems.entityId })
    .from(planSuggestions)
    .innerJoin(planSuggestionItems, eq(planSuggestionItems.suggestionId, planSuggestions.id))
    .where(and(eq(planSuggestions.tenantId, tenantId), eq(planSuggestions.source, 'job')));
  const firstItem = new Map<string, string>();
  const byId = new Map<string, StoredSuggestion>();
  for (const r of rows) {
    const s = byId.get(r.id) ?? { suggestionId: r.id, entity: r.entity, field: r.field, kind: r.kind, newValue: r.newValue, reason: r.reason, confidence: r.confidence, rule: r.rule, entityIds: [] };
    s.entityIds.push(r.entityId);
    byId.set(r.id, s);
    if (!firstItem.has(r.id)) firstItem.set(r.id, r.itemId);
  }
  const items = await readItems(tenantId, [...firstItem.values()]);
  const shown = await describeItems(tenantId, items);
  for (const it of items) {
    const s = byId.get(it.suggestionId);
    const d = shown.get(it.id);
    if (s && d) Object.assign(s, { subject: s.entityIds.length > 1 ? `${s.entityIds.length} rows like ${d.subject}` : d.subject, change: d.change });
  }
  return [...byId.values()];
}

export interface RunOptions { label: string; rubric: boolean; graderModel: string; log: (line: string) => void }

export async function runArchetype(a: SuggestionArchetype, runIndex: number, opts: RunOptions): Promise<HouseholdResult> {
  const tag = `${opts.label}-${runIndex}-${randomUUID().slice(0, 6)}`;
  const h = await seedSuggestionArchetype(a, tag);
  opts.log(` seeded ${h.tenantName} (${h.email})`);
  const findings = await resolveFindings(h, a);
  const t0 = Date.now();
  const r = await runSuggestionsForHousehold(h.tenantId, { force: true });
  const wallMs = Date.now() - t0;
  const transcript = transcripts.get(h.tenantId) ?? null;
  transcripts.delete(h.tenantId);
  const stored = await readStored(h.tenantId);
  const userSetIds = new Set((await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, h.tenantId), inArray(transactions.categorySource, ['manual', 'rule'])))).map((x) => x.id));
  const grades = gradeHousehold({ stored, findings, dropped: r.dropped, userSetIds });
  let rubric: RubricGrade | null = null;
  let rubricError: string | null = null;
  if (opts.rubric && stored.length > 0) {
    try {
      rubric = await gradeReasons({ tenantId: h.tenantId, model: opts.graderModel, items: stored });
    } catch (e) {
      rubricError = e instanceof Error ? e.message : String(e);
    }
  }
  const notionalCostUsd = transcript?.attempts.reduce((s, x) => s + x.notionalCostUsd, 0) ?? 0;
  opts.log(` ${r.result}: ${stored.length} stored, found ${grades.matched.length}/${findings.length}, ${grades.falsePositives.length} false positive(s), ${Math.round(wallMs / 1000)}s, notional $${notionalCostUsd.toFixed(3)}`);
  return {
    archetype: a.key, holdout: a.holdout === true, clean: a.clean === true, run: runIndex, household: h, result: r.result, wallMs,
    stored, grades, rubric, rubricError, transcript, notionalCostUsd, toolCalls: transcript?.toolCalls.length ?? 0,
  };
}
