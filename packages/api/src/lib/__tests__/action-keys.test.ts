import { describe, it, expect } from "vitest";
import { actionKeyOrNull, actionKeyRank, isActionKey, unlockedActionGoals } from "../action-keys.js";

const LIVE = new Set(["00000000-0000-4000-8000-0000000000a1"]);

describe("isActionKey", () => {
  it("takes the 8 stage keys, a live goal and a protection item", () => {
    expect(isActionKey("emergency-fund", LIVE)).toBe(true);
    expect(isActionKey("goal:00000000-0000-4000-8000-0000000000a1", LIVE)).toBe(true);
    expect(isActionKey("protection:term-life", LIVE)).toBe(true);
  });
  it("refuses a dead goal, an unknown item, an old path key, a bare prefix and nothing", () => {
    expect(isActionKey("goal:00000000-0000-4000-8000-0000000000ff", LIVE)).toBe(false);
    expect(isActionKey("goal:", LIVE)).toBe(false);
    expect(isActionKey("protection:pet-insurance", LIVE)).toBe(false);
    expect(isActionKey("debt:abc", LIVE)).toBe(false);
    expect(isActionKey("none", LIVE)).toBe(false);
    expect(isActionKey(null, LIVE)).toBe(false);
    expect(actionKeyOrNull("debt:abc", LIVE)).toBeNull();
    expect(actionKeyOrNull("protection:will", LIVE)).toBe("protection:will");
  });
  it("takes a deep dive's key, and only for a dive kind", () => {
    expect(isActionKey("dive:bridge", LIVE)).toBe(true);
    expect(isActionKey("dive:yacht", LIVE)).toBe(false);
    expect(isActionKey("dive:", LIVE)).toBe(false);
  });
});

describe("actionKeyRank", () => {
  it("orders stages by position, then goals, then protection, then no key", () => {
    const keys = [null, "protection:will", "goal:x", "invest-rate", "starter-fund"];
    expect([...keys].sort((a, b) => actionKeyRank(a) - actionKeyRank(b))).toEqual([
      "starter-fund", "invest-rate", "goal:x", "protection:will", null,
    ]);
  });
  it("puts a dive after the goals and before protection", () => {
    const keys = ["protection:will", "dive:bridge", "goal:x"];
    expect([...keys].sort((a, b) => actionKeyRank(a) - actionKeyRank(b))).toEqual(["goal:x", "dive:bridge", "protection:will"]);
  });
  it("puts the current phase's keys first, in the phase's order", () => {
    const phase = ["emergency-fund", "goal:x", "protection:will"];
    const keys = ["starter-fund", "protection:will", null, "goal:x", "invest-rate", "emergency-fund"];
    expect([...keys].sort((a, b) => actionKeyRank(a, phase) - actionKeyRank(b, phase))).toEqual([
      "emergency-fund", "goal:x", "protection:will", "starter-fund", "invest-rate", null,
    ]);
  });
});

describe("unlockedActionGoals", () => {
  const NOW = new Date("2026-11-26T12:00:00.000Z");
  const near = { id: "near", name: "Synthetic car", deadline: new Date("2028-06-01T00:00:00.000Z") };
  const far = { id: "far", name: "Synthetic boat", deadline: null };

  it("keeps only the goals unlocked on the stage they stand on (spec §5)", () => {
    expect(unlockedActionGoals([near, far], { currentStageKey: "starter-fund" }, NOW)).toEqual([]);
    expect(unlockedActionGoals([near, far], { currentStageKey: "emergency-fund" }, NOW).map((g) => g.id)).toEqual(["near"]);
    expect(unlockedActionGoals([near, far], { currentStageKey: "invest-rate" }, NOW).map((g) => g.id)).toEqual(["near", "far"]);
  });

  it("names no goal when the journey could not be read", () => {
    expect(unlockedActionGoals([near, far], null, NOW)).toEqual([]);
  });
});
