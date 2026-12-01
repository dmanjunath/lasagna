import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every query over financial_plans outside the system plan's own store is a
 * retirement plan query, and must scope by kind. The household's system
 * financial plan belongs to its owner, so a select, update or delete without
 * the kind filter can show, change or remove it as if it were a retirement
 * plan. A new query that forgets the filter fails here, in any file.
 *
 * Inserts are not checked: the column default writes 'retirement'.
 */

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
// The one module that reads and writes the system plan itself, by kind 'financial'.
const EXEMPT = new Set([
  "lib/financial-plan-store.ts",
  // Scenarios are scoped by source and author, not kind (spec §12).
  "lib/scenario-store.ts",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : sourceFiles(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path] : [];
  });
}

/** Each `.from/.update/.delete(financialPlans)` query, from that call to the end of its statement. */
function planQueries(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.(from|update|delete)\(financialPlans\)/g)) {
    // The whole statement: back to where it starts, on to where it ends.
    const start = Math.max(text.lastIndexOf(";", m.index), text.lastIndexOf("{\n", m.index)) + 1;
    const end = text.indexOf(";", m.index);
    out.push(text.slice(start, end === -1 ? undefined : end));
  }
  return out;
}

const files = sourceFiles(SRC)
  .map((path) => ({ file: relative(SRC, path), text: readFileSync(path, "utf8") }))
  .filter(({ file, text }) => !EXEMPT.has(file) && text.includes("financialPlans"));

describe("retirement plan readers never see a financial plan", () => {
  it("finds the known readers", () => {
    expect(files.map((f) => f.file)).toEqual(
      expect.arrayContaining([
        "routes/financial-plans.ts",
        "routes/threads.ts",
      ]),
    );
  });

  for (const { file, text } of files) {
    it(`${file} scopes every financial_plans query by kind`, () => {
      const missing = planQueries(text).filter((q) => !q.includes("financialPlans.kind"));
      expect(missing).toEqual([]);
    });
  }

  it("the scan sees a query that leaves the filter out", () => {
    const text = `const rows = await db\n  .select({ id: financialPlans.id })\n  .from(financialPlans)\n  .where(eq(financialPlans.userId, userId));`;
    expect(planQueries(text)).toHaveLength(1);
    expect(planQueries(text)[0]).not.toContain("financialPlans.kind");
  });
});
