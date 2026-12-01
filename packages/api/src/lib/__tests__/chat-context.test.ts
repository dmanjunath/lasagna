import { describe, it, expect, vi } from "vitest";

vi.mock("../db.js", () => ({ db: {} }));
// Synthetic names only.
vi.mock("../../services/plan-grounding.js", () => ({
  resolvePlanGrounding: async () => ({
    title: "Plan for Delphine Arkwright",
    planId: "00000000-0000-4000-8000-000000000001",
    accounts: [{ name: "Joint Checking", balance: 6800 }, { name: "Harbor Point Brokerage", balance: 12000 }],
    note: "Most of it sits in Joint Checking.",
  }),
}));

import { chatContextPrefix } from "../chat-context.js";

const aliasMap = {
  forward: new Map([["Joint Checking", "Account 1"], ["Harbor Point Brokerage", "Account 2"], ["Delphine Arkwright", "Person A"]]),
  reverse: new Map([["Account 1", "Joint Checking"], ["Account 2", "Harbor Point Brokerage"], ["Person A", "Delphine Arkwright"]]),
};

describe("chatContextPrefix", () => {
  it("scrubs the plan grounding as data before it is written into the message, so a generic account name that is a whole value is aliased", async () => {
    const prefix = await chatContextPrefix("t", "u", "plan-1", "[User is viewing the Debt page.]\n\n", aliasMap);
    expect(prefix).toContain('"name":"Account 1"');
    expect(prefix).toContain('"name":"Account 2"');
    expect(prefix).toContain('"Plan for Person A"');
    expect(prefix).not.toContain("Harbor Point");
    expect(prefix).not.toContain("Delphine");
    // Inside prose a generic name names the kind of account, as the scrubber leaves it.
    expect(prefix).toContain("Most of it sits in Joint Checking.");
    expect(prefix.endsWith("[User is viewing the Debt page.]\n\n")).toBe(true);
  });

  it("is only the page context on a thread with no plan", async () => {
    expect(await chatContextPrefix("t", "u", null, "[page]", aliasMap)).toBe("[page]");
  });
});
