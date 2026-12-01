/**
 * The plan writer agent's run state (spec §2.2, §3.2). Pure.
 *
 * The model never sees a uuid: every row a tool returns is named by a ref
 * issued in this run (t3 a transaction, c2 a category, cg1 a category group,
 * a4 an account, g1 a goal, s1 a scenario, h1 a holding). The map lives here only, so a ref the model
 * never saw cannot resolve. Every number a tool returned joins `figures`,
 * which a dollar figure in the model's words must come from (§6).
 */

export type RefEntity = 'transaction' | 'category' | 'category_group' | 'account' | 'goal' | 'scenario' | 'holding';

const PREFIX: Record<RefEntity, string> = {
  transaction: 't',
  category: 'c',
  category_group: 'cg',
  account: 'a',
  goal: 'g',
  scenario: 's',
  holding: 'h',
};
const BY_PREFIX = new Map(Object.entries(PREFIX).map(([entity, prefix]) => [prefix, entity as RefEntity]));

/** A ref in the model's text, which no text the household reads may carry. */
export const REF_RE = /\b(?:cg|t|c|a|g|s|h)\d+\b/;

const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export class RunState {
  private readonly toRef = new Map<string, string>();
  private readonly fromRef = new Map<string, { entity: RefEntity; id: string }>();
  private readonly counts = new Map<RefEntity, number>();
  /** Every number a tool result carried this run (absolute values). */
  readonly figures = new Set<number>();
  steps = 0;
  calls = 0;
  costUsd = 0;
  cachedInputTokens = 0;

  ref(entity: RefEntity, id: string): string {
    const key = `${entity}:${id}`;
    const seen = this.toRef.get(key);
    if (seen) return seen;
    const n = (this.counts.get(entity) ?? 0) + 1;
    this.counts.set(entity, n);
    const ref = `${PREFIX[entity]}${n}`;
    this.toRef.set(key, ref);
    this.fromRef.set(ref, { entity, id });
    return ref;
  }

  resolve(ref: string): { entity: RefEntity; id: string } | null {
    const hit = this.fromRef.get(ref);
    if (!hit) return null;
    const prefix = ref.replace(/\d+$/, '');
    return BY_PREFIX.get(prefix) === hit.entity ? hit : null;
  }

  /** The id behind a ref of one of these kinds, or null. */
  resolveAs(ref: string, kinds: readonly RefEntity[]): string | null {
    const hit = this.resolve(ref);
    return hit && kinds.includes(hit.entity) ? hit.id : null;
  }
}

/** Any uuid a tool result still carries, replaced. A tool should never return one; this is the backstop. */
export function stripUuids<T>(value: T): T {
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.replace(UUID_G, '[id]')
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value) as T;
}

/** The result's longest array, at any depth, with its parent and key. */
function longestArray(value: unknown): { parent: Record<string, unknown>; key: string; list: unknown[] } | null {
  let best: { parent: Record<string, unknown>; key: string; list: unknown[] } | null = null;
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(walk);
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(x) && (!best || x.length > best.list.length)) best = { parent: v as Record<string, unknown>, key: k, list: x };
      walk(x);
    }
  };
  walk(value);
  return best;
}

/**
 * A tool result cut to at most `maxChars` of JSON (about a quarter as many
 * tokens): the longest list loses rows from its end, and its parent says how
 * many with `truncated`. A result with no list to cut is returned as is.
 */
export function capResult(value: unknown, maxChars: number): unknown {
  if (JSON.stringify(value).length <= maxChars) return value;
  const copy = JSON.parse(JSON.stringify(value)) as unknown;
  for (let guard = 0; guard < 64 && JSON.stringify(copy).length > maxChars; guard++) {
    const hit = longestArray(copy);
    if (!hit || hit.list.length === 0) break;
    const total = hit.list.length + (typeof hit.parent.truncated === 'number' ? hit.parent.truncated : 0);
    const over = JSON.stringify(copy).length - maxChars;
    const perRow = JSON.stringify(hit.list).length / hit.list.length;
    const keep = Math.max(0, hit.list.length - Math.ceil(over / Math.max(1, perRow)) - 1);
    hit.parent[hit.key] = hit.list.slice(0, keep);
    hit.parent.truncated = total - keep;
  }
  return copy;
}

/** Every finite number in a value, as absolute values, added to `into`. */
export function collectFigures(value: unknown, into: Set<number>): void {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) into.add(Math.abs(value));
  } else if (Array.isArray(value)) {
    for (const v of value) collectFigures(v, into);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectFigures(v, into);
  }
}
