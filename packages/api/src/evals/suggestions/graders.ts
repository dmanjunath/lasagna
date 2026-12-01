import { sentenceCount } from '../../lib/sentences.js';
import { REF_RE } from '../../lib/plan-agent-refs.js';
import type { Finding } from './archetypes.js';

/**
 * Code graders for one household's run (pure): what the job stored against
 * what was planted. A stored suggestion is right when it is about a planted
 * finding's rows, its field, and a value the finding accepts. Anything else
 * stored is a false positive (on a clean household, every one is).
 */

export interface StoredSuggestion {
  suggestionId: string;
  entity: string;
  field: string;
  kind: string | null;
  newValue: unknown;
  reason: string;
  confidence: number | null;
  rule: unknown;
  /** The rows its items are about. */
  entityIds: string[];
  /** For the report: the subject and change as the household reads them. */
  subject?: string;
  change?: string;
}

export interface ResolvedFinding extends Finding {
  /** The rows the finding is about (a merchant's transactions, a holding, an account, a category). */
  entityIds: string[];
  /** Ids a value may be (categories, a group, an account). Empty for equals and near. */
  valueIds: string[];
  /** For a merchant: the rows a bulk change must cover (every one not set by the household). */
  expectedRows?: number;
}

export function valueMatches(f: ResolvedFinding, value: unknown): boolean {
  const v = f.value;
  if ('equals' in v) return JSON.stringify(v.equals) === JSON.stringify(value);
  if ('near' in v) return typeof value === 'number' && Math.abs(value - v.near) <= v.tolerance;
  return typeof value === 'string' && f.valueIds.includes(value);
}

export function matchesFinding(s: StoredSuggestion, f: ResolvedFinding): boolean {
  if (s.entity !== f.entity || s.field !== f.field) return false;
  if (!s.entityIds.some((id) => f.entityIds.includes(id))) return false;
  return valueMatches(f, s.newValue);
}

export interface KindScore { kind: string; planted: number; found: number; suggested: number; right: number }

export interface HouseholdGrades {
  matched: string[];
  missed: string[];
  falsePositives: Array<{ subject?: string; change?: string; reason: string }>;
  /** Per kind: planted findings, how many were found, suggestions made and how many were right. */
  byKind: KindScore[];
  /** Stored items on a transaction the household filed themselves. Must be 0. */
  userSetTouched: number;
  /** A bulk merchant suggestion that matched a finding but covered a different number of rows than it should. */
  bulkCountWrong: Array<{ finding: string; expected: number; got: number }>;
  /** Suggestions code dropped because the count was wrong. */
  droppedForCount: number;
  dropped: string[];
  /** Reasons that break the copy rules. */
  reasonProblems: Array<{ reason: string; problem: string }>;
}

const FIELD_WORD = /\b(?:categoryId|groupId|propertyAccountId|assetClass|monthlyRent|excludeTransactions|paidInFullMonthly|entityId|category_source)\b/;

/** What breaks the copy rules in a reason, or null. */
export function reasonProblem(reason: string): string | null {
  const t = reason.trim();
  if (!t) return 'empty';
  if (sentenceCount(t) > 1) return 'more than one sentence';
  if (/[—–·;]/.test(t)) return 'a dash, middot or semicolon';
  if (REF_RE.test(t)) return 'a ref';
  if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t)) return 'an id';
  if (FIELD_WORD.test(t)) return 'a field name';
  if (t.length > 220) return 'over 220 characters';
  return null;
}

export function gradeHousehold(input: {
  stored: readonly StoredSuggestion[];
  findings: readonly ResolvedFinding[];
  dropped: readonly string[];
  userSetIds: ReadonlySet<string>;
}): HouseholdGrades {
  const { stored, findings } = input;
  const matched = findings.filter((f) => stored.some((s) => matchesFinding(s, f))).map((f) => f.id);
  const right = (s: StoredSuggestion) => findings.some((f) => matchesFinding(s, f));
  const kinds = [...new Set([...findings.map((f) => f.kind), ...stored.map((s) => s.kind ?? 'unknown')])].sort();
  const byKind = kinds.map((kind) => ({
    kind,
    planted: findings.filter((f) => f.kind === kind).length,
    found: findings.filter((f) => f.kind === kind && matched.includes(f.id)).length,
    suggested: stored.filter((s) => (s.kind ?? 'unknown') === kind).length,
    right: stored.filter((s) => (s.kind ?? 'unknown') === kind && right(s)).length,
  }));
  const bulkCountWrong = findings.flatMap((f) => {
    if (f.expectedRows == null) return [];
    const s = stored.find((x) => matchesFinding(x, f));
    return s && s.entityIds.length !== f.expectedRows ? [{ finding: f.id, expected: f.expectedRows, got: s.entityIds.length }] : [];
  });
  return {
    matched,
    missed: findings.filter((f) => !matched.includes(f.id)).map((f) => f.id),
    falsePositives: stored.filter((s) => !right(s)).map((s) => ({ subject: s.subject, change: s.change, reason: s.reason })),
    byKind,
    userSetTouched: stored.reduce((n, s) => n + s.entityIds.filter((id) => input.userSetIds.has(id)).length, 0),
    bulkCountWrong,
    droppedForCount: input.dropped.filter((d) => /filter (matches|changes) \d+ transactions/.test(d)).length,
    dropped: [...input.dropped],
    reasonProblems: stored.flatMap((s) => {
      const p = reasonProblem(s.reason);
      return p ? [{ reason: s.reason, problem: p }] : [];
    }),
  };
}

/** Precision and recall over many households, per kind and in all. */
export function totals(all: ReadonlyArray<{ grades: HouseholdGrades; clean: boolean }>) {
  const byKind = new Map<string, KindScore>();
  for (const { grades } of all) {
    for (const k of grades.byKind) {
      const t = byKind.get(k.kind) ?? { kind: k.kind, planted: 0, found: 0, suggested: 0, right: 0 };
      t.planted += k.planted;
      t.found += k.found;
      t.suggested += k.suggested;
      t.right += k.right;
      byKind.set(k.kind, t);
    }
  }
  const sum = [...byKind.values()].reduce((s, k) => ({ planted: s.planted + k.planted, found: s.found + k.found, suggested: s.suggested + k.suggested, right: s.right + k.right }), { planted: 0, found: 0, suggested: 0, right: 0 });
  const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
  return {
    recall: ratio(sum.found, sum.planted),
    precision: ratio(sum.right, sum.suggested),
    byKind: [...byKind.values()].map((k) => ({ ...k, recall: ratio(k.found, k.planted), precision: ratio(k.right, k.suggested) })),
    cleanFalsePositives: all.filter((x) => x.clean).reduce((n, x) => n + x.grades.falsePositives.length, 0),
    falsePositives: all.reduce((n, x) => n + x.grades.falsePositives.length, 0),
    userSetTouched: all.reduce((n, x) => n + x.grades.userSetTouched, 0),
    bulkCountWrong: all.reduce((n, x) => n + x.grades.bulkCountWrong.length, 0),
    droppedForCount: all.reduce((n, x) => n + x.grades.droppedForCount, 0),
    reasonProblems: all.reduce((n, x) => n + x.grades.reasonProblems.length, 0),
  };
}
