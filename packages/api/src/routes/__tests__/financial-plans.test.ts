import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

// ── Core mock: identity-ish query builders + table markers ──
vi.mock("@lasagna/core", () => ({
  eq: (...args: unknown[]) => ["eq", ...args],
  ne: (...args: unknown[]) => ["ne", ...args],
  and: (...args: unknown[]) => ["and", ...args],
  desc: (...args: unknown[]) => ["desc", ...args],
  financialPlans: {
    _table: "financialPlans",
    id: "financialPlans.id",
    tenantId: "financialPlans.tenantId",
    userId: "financialPlans.userId",
    kind: "financialPlans.kind",
    title: "financialPlans.title",
    document: "financialPlans.document",
    status: "financialPlans.status",
    createdAt: "financialPlans.createdAt",
    updatedAt: "financialPlans.updatedAt",
  },
}));

interface PlanRow {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  document: string | null;
  status: string;
  kind?: string;
}
let planTable: PlanRow[] = [];
const insertValues = vi.fn();
/** Which handle each insert went through: the db, or the transaction it opened. */
const insertedVia: string[] = [];
/** The handle db.transaction hands its callback. */
const TX_MARK = "tx";
const updateSet = vi.fn();

function extractEqualities(where: unknown): {
  eqs: Record<string, unknown>;
  nes: Record<string, unknown>;
} {
  const eqs: Record<string, unknown> = {};
  const nes: Record<string, unknown> = {};
  const visit = (node: unknown) => {
    if (!Array.isArray(node)) return;
    const [op, ...rest] = node;
    if (op === "eq") eqs[String(rest[0])] = rest[1];
    else if (op === "ne") nes[String(rest[0])] = rest[1];
    else if (op === "and") for (const child of rest) visit(child);
  };
  visit(where);
  return { eqs, nes };
}

function matchPlans(where: unknown): PlanRow[] {
  const { eqs, nes } = extractEqualities(where);
  return planTable.filter((row) => {
    if ("financialPlans.id" in eqs && row.id !== eqs["financialPlans.id"]) return false;
    if ("financialPlans.tenantId" in eqs && row.tenantId !== eqs["financialPlans.tenantId"]) return false;
    if ("financialPlans.userId" in eqs && row.userId !== eqs["financialPlans.userId"]) return false;
    if ("financialPlans.kind" in eqs && (row.kind ?? "retirement") !== eqs["financialPlans.kind"]) return false;
    if (nes["financialPlans.status"] != null && row.status === nes["financialPlans.status"]) return false;
    return true;
  });
}

function fakeDb(via: string) {
  return {
    select: (_proj?: unknown) => ({
      from: (_table: unknown) => ({
        where: (where: unknown) => {
          const rows = matchPlans(where);
          const result = Promise.resolve(rows) as Promise<PlanRow[]> & {
            orderBy: (o?: unknown) => Promise<PlanRow[]>;
          };
          result.orderBy = () => Promise.resolve(rows);
          return result;
        },
      }),
    }),
    insert: (_table: unknown) => ({
      values: (vals: Record<string, unknown>) => {
        insertValues(vals);
        insertedVia.push(via);
        const row = { id: "plan-new", ...vals } as unknown as PlanRow;
        planTable.push(row);
        return { returning: async () => [row] };
      },
    }),
    update: (_table: unknown) => ({
      set: (vals: Record<string, unknown>) => {
        updateSet(vals);
        return {
          where: (where: unknown) => {
            for (const row of matchPlans(where)) Object.assign(row, vals);
            return Promise.resolve();
          },
        };
      },
    }),
  };
}

vi.mock("../../lib/db.js", () => ({
  db: {
    ...fakeDb("db"),
    // The callback's result is the transaction's. A throw rolls back: the
    // rows it inserted are taken out again.
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const before = planTable.length;
      try {
        return await fn({ ...fakeDb(TX_MARK), mark: TX_MARK });
      } catch (e) {
        planTable.length = before;
        throw e;
      }
    },
  },
}));

import type { AuthEnv } from "../../middleware/auth.js";
import type { SessionPayload } from "../../lib/session.js";
import { financialPlansRouter } from "../financial-plans.js";

function appWithSession(session: SessionPayload) {
  const app = new Hono<AuthEnv>();
  app.use("*", async (c, next) => {
    c.set("session", session);
    await next();
  });
  app.route("/api/financial-plans", financialPlansRouter);
  return app;
}

const userA: SessionPayload = {
  userId: "user-a",
  tenantId: "tenant-1",
  role: "member",
  isDemo: false,
  isAdmin: false,
};
const otherTenant: SessionPayload = { ...userA, tenantId: "tenant-2" };
const otherUser: SessionPayload = { ...userA, userId: "user-b" };

const SNAPSHOT = {
  section: "snapshot" as const,
  totalAssets: 100,
  totalDebt: 40,
  netWorth: 60,
  monthlySpend: 25,
  age: 40,
  annualIncome: 120000,
  breakdown: [{ kind: "asset" as const, type: "depository", value: 100 }],
  generatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  planTable = [];
  insertedVia.length = 0;
});

describe("GET /api/financial-plans", () => {
  it("lists only the caller's non-archived plans", async () => {
    planTable = [
      { id: "p1", tenantId: "tenant-1", userId: "user-a", title: "A", document: "{}", status: "draft" },
      { id: "p2", tenantId: "tenant-1", userId: "user-a", title: "Archived", document: "{}", status: "archived" },
      { id: "p3", tenantId: "tenant-2", userId: "user-a", title: "Other tenant", document: "{}", status: "draft" },
      { id: "p4", tenantId: "tenant-1", userId: "user-b", title: "Other user", document: "{}", status: "draft" },
    ];
    const app = appWithSession(userA);
    const res = await app.request("/api/financial-plans");
    const body = (await res.json()) as { plans: Array<{ id: string }> };
    expect(body.plans.map((p) => p.id)).toEqual(["p1"]);
  });

  // The list derives freshness scalars from the document blob but must never
  // ship the blob itself.
  type SummaryRow = {
    id: string;
    generatedAt: string | null;
    reportStatus: string | null;
    document?: unknown;
  };
  const listRows = async (): Promise<SummaryRow[]> => {
    const res = await appWithSession(userA).request("/api/financial-plans");
    return ((await res.json()) as { plans: SummaryRow[] }).plans;
  };

  it("derives generatedAt and a ready status from a freeform document", async () => {
    planTable = [
      {
        id: "p1",
        tenantId: "tenant-1",
        userId: "user-a",
        title: "A",
        document: JSON.stringify({
          freeform: { html: "<h1>x</h1>", generatedAt: "2026-03-01T00:00:00.000Z" },
        }),
        status: "draft",
      },
    ];
    const [row] = await listRows();
    expect(row.generatedAt).toBe("2026-03-01T00:00:00.000Z");
    // Pre-async freeform documents carry no status — they are already written.
    expect(row.reportStatus).toBe("ready");
    expect(row).not.toHaveProperty("document");
  });

  it("reports an in-flight freeform run as generating", async () => {
    planTable = [
      {
        id: "p1",
        tenantId: "tenant-1",
        userId: "user-a",
        title: "A",
        document: JSON.stringify({
          freeform: { status: "generating", html: "", generatedAt: "2026-03-01T00:00:00.000Z" },
        }),
        status: "draft",
      },
    ];
    const [row] = await listRows();
    expect(row.reportStatus).toBe("generating");
  });

  it("falls back to the snapshot's generatedAt for a legacy structured plan", async () => {
    planTable = [
      {
        id: "p1",
        tenantId: "tenant-1",
        userId: "user-a",
        title: "A",
        document: JSON.stringify({ sections: { snapshot: SNAPSHOT } }),
        status: "draft",
      },
    ];
    const [row] = await listRows();
    expect(row.generatedAt).toBe(SNAPSHOT.generatedAt);
    // No freeform run has ever happened on a structured plan.
    expect(row.reportStatus).toBeNull();
  });

  it("nulls both scalars for a missing or malformed document, without throwing", async () => {
    planTable = [
      { id: "p1", tenantId: "tenant-1", userId: "user-a", title: "A", document: null, status: "draft" },
      { id: "p2", tenantId: "tenant-1", userId: "user-a", title: "B", document: "{not json", status: "draft" },
    ];
    const rows = await listRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.generatedAt).toBeNull();
      expect(row.reportStatus).toBeNull();
    }
  });
});

describe("GET /api/financial-plans/:id", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    planTable = [
      { id: uuid, tenantId: "tenant-1", userId: "user-a", title: "A", document: JSON.stringify({ sections: { snapshot: SNAPSHOT } }), status: "draft" },
    ];
  });

  it("returns the plan with a parsed document for the owner", async () => {
    const res = await appWithSession(userA).request(`/api/financial-plans/${uuid}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { document: { sections: { snapshot: unknown } } };
    expect(body.document.sections.snapshot).toEqual(SNAPSHOT);
  });

  it("404s for another tenant", async () => {
    const res = await appWithSession(otherTenant).request(`/api/financial-plans/${uuid}`);
    expect(res.status).toBe(404);
  });

  it("404s for another user in the same tenant", async () => {
    const res = await appWithSession(otherUser).request(`/api/financial-plans/${uuid}`);
    expect(res.status).toBe(404);
  });

  it("404s for an archived plan", async () => {
    planTable[0]!.status = "archived";
    const res = await appWithSession(userA).request(`/api/financial-plans/${uuid}`);
    expect(res.status).toBe(404);
  });

  it("serves a freeform report as it is stored, with no run to converge", async () => {
    const freeform = { status: "generating", startedAt: "2026-01-01T00:00:00.000Z", html: "" };
    planTable[0]!.document = JSON.stringify({ freeform });
    const res = await appWithSession(userA).request(`/api/financial-plans/${uuid}`);
    expect(((await res.json()) as { document: { freeform: unknown } }).document.freeform).toEqual(freeform);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("400s on a malformed id", async () => {
    const res = await appWithSession(userA).request("/api/financial-plans/not-a-uuid");
    expect(res.status).toBe(400);
  });
});

describe("the legacy write routes are gone (spec §12)", () => {
  const uuid = "33333333-3333-4333-8333-333333333333";
  const json = { "Content-Type": "application/json" };
  const GONE = { error: "Retirement plans are financial scenarios now. Open Financial scenarios." };
  const writes: Array<[string, string, unknown?]> = [
    ["POST", "", { type: "freeform" }],
    ["PATCH", `/${uuid}`, { title: "Renamed" }],
    ["DELETE", `/${uuid}`],
    ["POST", `/${uuid}/feedback`, { feedback: "More travel" }],
    ["POST", `/${uuid}/regenerate`],
    ["PATCH", `/${uuid}/assumptions`, { includeSocialSecurity: false }],
  ];
  beforeEach(() => {
    planTable = [
      { id: uuid, tenantId: "tenant-1", userId: "user-a", title: "A", document: JSON.stringify({ sections: { snapshot: SNAPSHOT } }), status: "draft" },
    ];
  });

  for (const [method, path, body] of writes) {
    it(`${method} ${path || "/"} answers 410 and changes nothing`, async () => {
      const before = structuredClone(planTable);
      const res = await appWithSession(userA).request(`/api/financial-plans${path}`, {
        method,
        ...(body ? { headers: json, body: JSON.stringify(body) } : {}),
      });
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual(GONE);
      expect(insertValues).not.toHaveBeenCalled();
      expect(updateSet).not.toHaveBeenCalled();
      expect(planTable).toEqual(before);
    });
  }
});

describe("the household's financial plan is not a retirement plan", () => {
  const SYSTEM = "22222222-2222-4222-8222-222222222222";
  beforeEach(() => {
    planTable = [
      { id: "p1", tenantId: "tenant-1", userId: "user-a", title: "Retirement", document: "{}", status: "draft" },
      { id: SYSTEM, tenantId: "tenant-1", userId: "user-a", title: "Your plan", document: "{}", status: "active", kind: "financial" },
    ];
  });

  it("is not listed", async () => {
    const res = await appWithSession(userA).request("/api/financial-plans");
    const body = (await res.json()) as { plans: Array<{ id: string }> };
    expect(body.plans.map((p) => p.id)).toEqual(["p1"]);
  });

  it("is not served by id", async () => {
    expect((await appWithSession(userA).request(`/api/financial-plans/${SYSTEM}`)).status).toBe(404);
  });
});
