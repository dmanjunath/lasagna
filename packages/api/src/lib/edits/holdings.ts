import { and, eq, inArray, holdings, securities, ASSET_CLASSES, getTickerCategoryWithFallback, type AssetClass } from "@lasagna/core";
import { loadSecurityClassifications } from "../security-classifier.js";
import { db } from "../db.js";
import { UUID_RE } from "../taxonomy.js";

/**
 * The asset class a household sets on one of its positions (holdings.asset_class),
 * shared by PATCH /api/portfolio/holdings/:id and the suggestion registry. Null
 * puts the position back on the app's own class.
 */

/** A body's assetClass: one of the portfolio's classes, or null. */
export function parseAssetClass(value: unknown): { ok: AssetClass | null } | { error: string } {
  if (value === null) return { ok: null };
  if (typeof value === "string" && (ASSET_CLASSES as readonly string[]).includes(value)) return { ok: value as AssetClass };
  return { error: `assetClass must be one of ${ASSET_CLASSES.join(", ")}, or null` };
}

/** The tenant's own holdings among `ids`, with the class set on each (null: the app's own). */
export async function readHoldingClasses(tenantId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  const valid = [...new Set(ids.filter((id) => UUID_RE.test(id)))];
  if (valid.length === 0) return new Map();
  const rows = await db
    .select({ id: holdings.id, assetClass: holdings.assetClass })
    .from(holdings)
    .where(and(eq(holdings.tenantId, tenantId), inArray(holdings.id, valid)));
  return new Map(rows.map((r) => [r.id, r.assetClass ?? null]));
}

export async function applyHoldingClass(tenantId: string, ids: readonly string[], value: AssetClass | null): Promise<void> {
  const valid = [...new Set(ids.filter((id) => UUID_RE.test(id)))];
  if (valid.length === 0) return;
  await db.update(holdings).set({ assetClass: value }).where(and(eq(holdings.tenantId, tenantId), inArray(holdings.id, valid)));
}

/** Where a position's class comes from, as the household reads it. */
export type ClassSource = 'set by you' | 'ticker list' | 'looked up' | 'guessed from type' | 'unknown';

/**
 * The class each of these positions shows in now, and where it came from:
 * what the household set, else the app's own (portfolio-aggregator.ts order).
 */
export async function holdingClassesWithSource(tenantId: string, ids?: readonly string[]): Promise<Map<string, { assetClass: AssetClass; category: string; source: ClassSource; ticker: string; name: string; type: string | null }>> {
  const rows = await db
    .select({ id: holdings.id, set: holdings.assetClass, ticker: securities.tickerSymbol, name: securities.name, type: securities.type })
    .from(holdings)
    .innerJoin(securities, eq(holdings.securityId, securities.id))
    .where(and(eq(holdings.tenantId, tenantId), ...(ids ? [inArray(holdings.id, ids.length ? [...ids] : ['00000000-0000-0000-0000-000000000000'])] : [])));
  const looked = await loadSecurityClassifications(rows.map((r) => r.ticker ?? 'UNKNOWN'));
  const out = new Map<string, { assetClass: AssetClass; category: string; source: ClassSource; ticker: string; name: string; type: string | null }>();
  for (const r of rows) {
    const ticker = r.ticker ?? 'UNKNOWN';
    const cached = looked.get(ticker.toUpperCase());
    const own = getTickerCategoryWithFallback(ticker, r.type ?? undefined, cached);
    const plain = getTickerCategoryWithFallback(ticker, undefined, undefined);
    const typed = getTickerCategoryWithFallback(ticker, r.type ?? undefined, undefined);
    const source: ClassSource = r.set
      ? 'set by you'
      : plain.category !== 'Unknown' && plain.assetClass !== 'Other' ? 'ticker list'
        : cached && cached.assetClass !== 'Other' ? 'looked up'
          : typed.assetClass !== 'Other' ? 'guessed from type' : 'unknown';
    const set = parseAssetClass(r.set ?? null);
    out.set(r.id, { assetClass: ('ok' in set && set.ok) || own.assetClass, category: own.category, source, ticker, name: r.name ?? ticker, type: r.type });
  }
  return out;
}

/** The class each position shows in now (what the household set, else the app's own). */
export async function effectiveHoldingClasses(tenantId: string, ids: readonly string[]): Promise<Map<string, AssetClass>> {
  if (ids.length === 0) return new Map();
  return new Map([...(await holdingClassesWithSource(tenantId, ids))].map(([id, v]) => [id, v.assetClass]));
}
