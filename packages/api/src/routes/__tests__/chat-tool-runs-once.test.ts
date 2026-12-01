import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import { tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { z } from "zod";

// The REAL AI SDK runs here, against a mock model that asks for one tool and
// then answers. The SDK runs any tool that carries `execute` inside its own
// step, and chat's loop runs it again, so every chat tool used to run twice.

vi.mock("@lasagna/core", () => ({
  eq: (...args: unknown[]) => ["eq", ...args],
  and: (...args: unknown[]) => ["and", ...args],
  chatThreads: { _table: "chatThreads", id: "id", tenantId: "tenantId", userId: "userId", title: "title" },
  messages: { _table: "messages", threadId: "threadId", createdAt: "createdAt" },
  FREE_MODEL_LEVEL: "free",
}));

const THREAD_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
vi.mock("../../lib/db.js", () => ({
  db: {
    select: () => ({
      from: (table: { _table?: string }) => ({
        where: () => {
          const rows = table._table === "chatThreads"
            ? [{ id: THREAD_ID, tenantId: "tenant-1", userId: "user-a", title: "Titled" }]
            : [];
          const result = Promise.resolve(rows);
          (result as unknown as { orderBy: () => Promise<unknown[]> }).orderBy = () => Promise.resolve([]);
          return result;
        },
      }),
    }),
    insert: () => ({ values: async () => undefined }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
}));

const executed = vi.fn(async (_input: { year: number }) => ({ balance: 100 }));
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
let model: MockLanguageModelV3;

vi.mock("../../agent/index.js", () => ({
  getModel: () => model,
  getModelSlug: () => "stub-model",
  createAgentTools: () => ({
    get_balance: tool({
      description: "Read the balance",
      inputSchema: z.object({ year: z.number() }),
      execute: executed,
    }),
  }),
  systemPrompt: "stub",
  MODEL_LEVELS: ["free", "fast", "medium", "quality", "frontier"],
  CHAT_MODEL_CATALOG: { openrouter: [], sail: [] },
  isAllowedModel: () => false,
}));
vi.mock("../../lib/pii-scrubber.js", () => ({
  buildAliasMap: async () => ({ forward: new Map(), reverse: new Map() }),
  scrub: (x: unknown) => x,
  descrub: (x: unknown) => x,
  descrubObject: (x: unknown) => x,
  PII_DEBUG: false,
}));
vi.mock("../../services/plan-grounding.js", () => ({ resolvePlanGrounding: async () => null }));
vi.mock("../../lib/billing.js", () => ({ resolveTenantPlan: async () => "free" }));
vi.mock("../../lib/model-gate.js", () => ({ resolveModelLevel: () => "free" }));
vi.mock("../../lib/activity.js", () => ({ logLlmUsage: () => {}, actualLlmCostUsd: () => undefined }));

import type { AuthEnv } from "../../middleware/auth.js";
import { chatRouter } from "../chat.js";

beforeEach(() => {
  executed.mockClear();
  // A function, not an array: the mock indexes an array by the call count
  // AFTER recording the call, so an array skips its first entry.
  const turns = [
      {
        content: [{ type: "tool-call", toolCallId: "call-1", toolName: "get_balance", input: JSON.stringify({ year: 2026 }) }],
        finishReason: { unified: "tool-calls", raw: "tool_use" },
        usage,
        warnings: [],
      },
      {
        content: [{ type: "text", text: "Your balance is 100." }],
        finishReason: { unified: "stop", raw: "end_turn" },
        usage,
        warnings: [],
      },
  ];
  let turn = 0;
  model = new MockLanguageModelV3({ doGenerate: async () => turns[turn++] as never });
});

describe("POST /api/chat runs each requested tool once", () => {
  it("executes a tool exactly once per tool call", async () => {
    const app = new Hono<AuthEnv>();
    app.use("*", async (c, next) => {
      c.set("session", { userId: "user-a", tenantId: "tenant-1", role: "member", isDemo: false, isAdmin: false });
      await next();
    });
    app.route("/api/chat", chatRouter);

    const res = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId: THREAD_ID, message: "What is my balance?" }),
    });
    const body = (await res.json()) as { response: { chat: string } };

    expect(body.response.chat).toBe("Your balance is 100.");
    expect(executed).toHaveBeenCalledTimes(1);
    expect(executed.mock.calls[0]![0]).toEqual({ year: 2026 });
    // The model still got the tool's schema, and the loop sent its result back.
    expect(model.doGenerateCalls[0]!.tools?.map((t) => t.name)).toEqual(["get_balance"]);
    const toolMsg = model.doGenerateCalls[1]!.prompt.find((m) => m.role === "tool");
    expect(JSON.stringify(toolMsg)).toContain('{\\"balance\\":100}');
  });
});
