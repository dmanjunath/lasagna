import { AsyncLocalStorage } from "node:async_hooks";
import { createDb } from "@lasagna/core";
import { env } from "./env.js";

const base = createDb(env.DATABASE_URL);
type Database = typeof base;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

// The transaction the current async call chain runs in, when one was opened
// by `inTransaction` or `withRolledBack` below.
const scope = new AsyncLocalStorage<Tx>();

/**
 * The database. Every call goes to the transaction of the enclosing
 * `inTransaction` / `withRolledBack`, if there is one, and to the pool
 * otherwise. So code that imports `db` (every read and every edit in
 * lib/edits) can be run inside one transaction without being passed a handle.
 */
export const db: Database = new Proxy(base, {
  get(target, prop) {
    const current = (scope.getStore() ?? target) as Database;
    const value = Reflect.get(current, prop, current) as unknown;
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(current) : value;
  },
});

/** Run `fn` with every `db` call in one transaction, committed when it returns. */
export function inTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const current = scope.getStore();
  if (current) return fn();
  return base.transaction((tx) => scope.run(tx, fn));
}

const ROLLBACK = Symbol("rollback");

/**
 * Run `fn` with every `db` call in one transaction, then roll it back: what
 * `fn` writes, `fn` reads, and nothing else ever sees it. The plan overlay
 * (lib/plan-overlay.ts) applies pending suggestions through their edit code
 * here and reads the money basis on top. `fn` must not call a model or start
 * work that outlives it.
 */
export async function withRolledBack<T>(fn: () => Promise<T>): Promise<T> {
  let out!: T;
  // Inside another scope, a savepoint of its transaction, so the outer writes stay seen.
  const outer = scope.getStore();
  try {
    await (outer ?? base).transaction(async (tx) => {
      out = await scope.run(tx as Tx, fn);
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return out;
}
