import { describe, it, expect } from "vitest";
import { systemPrompt } from "../agent.js";

// The chat prompt's rules that the chat eval (src/evals/chat) found broken in its baseline.
describe("the chat system prompt", () => {
  it("follows its own copy rules: no em or en dashes, middots or semicolons", () => {
    expect(systemPrompt).not.toMatch(/[—–·;]/);
  });

  it("never tells the model to lead with a stage", () => {
    expect(systemPrompt).not.toMatch(/lead with the stage/i);
    expect(systemPrompt).toMatch(/never say "stage"/i);
  });

  it("answers plan questions from the Default scenario's What to do now steps", () => {
    expect(systemPrompt).toContain('get_financial_scenario with id "default"');
    expect(systemPrompt).toContain("whatToDoNow");
  });

  it("redirects every plan change, in any turn, to Financial scenarios", () => {
    expect(systemPrompt).toMatch(/in any turn/i);
    expect(systemPrompt).toContain("Financial scenarios");
    expect(systemPrompt).toContain("Update with feedback");
    expect(systemPrompt).toContain("Fork");
  });

  it("sets a word budget by question type and keeps every figure traceable", () => {
    expect(systemPrompt).toMatch(/80 words/);
    expect(systemPrompt).toMatch(/120 words/);
    expect(systemPrompt).toMatch(/180 words/);
    expect(systemPrompt).toMatch(/every dollar figure/i);
  });

  it("checks non-plan answers against the Default plan and names both figures when the plan counts a pending correction", () => {
    expect(systemPrompt).toMatch(/how the answer fits their plan/i);
    expect(systemPrompt).toContain("pendingSuggestions");
    expect(systemPrompt).toMatch(/give both/i);
  });

  it("covers every item of a kind, shows an affordability trade-off in numbers, and falls back when there is no plan", () => {
    expect(systemPrompt).toMatch(/every account of that kind/i);
    expect(systemPrompt).toMatch(/trade-off in numbers/i);
    expect(systemPrompt).toMatch(/not written yet/i);
  });
});
