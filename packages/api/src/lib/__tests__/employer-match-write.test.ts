import { describe, it, expect } from "vitest";
import { matchColumns, matchTextToRead, matchBodyErrors } from "../employer-match-write.js";
import type { PersonalProfileRow } from "../profile-resolver.js";

const NOW = new Date("2026-11-27T12:00:00Z");
const READ_AT = new Date("2026-11-20T09:00:00Z");

const base: PersonalProfileRow = {
  dateOfBirth: null, annualIncome: "90000.00", employmentType: "w2", riskTolerance: null, retirementAge: null,
  employerMatch: null, workplaceContribution: null, hasHDHP: null, isPSLFEligible: null,
};
/** "50% up to 6%" as the model read it. */
const read: PersonalProfileRow = {
  ...base, employerMatch: "3.00", hasWorkplacePlan: true, employerMatchText: "50% up to 6%",
  employerMatchRate: "50.00", employerMatchLimit: "6.00", employerMatchSource: "model", employerMatchReadAt: READ_AT,
};
const userSet: PersonalProfileRow = { ...read, employerMatchSource: "user", employerMatchReadAt: null };

describe("matchTextToRead", () => {
  it("reads new text when no numbers come with it", () => {
    expect(matchTextToRead(base, { hasWorkplacePlan: true, employerMatchText: "  Half up to 6%  " })).toBe("Half up to 6%");
  });

  it("does not read the same text twice", () => {
    expect(matchTextToRead(read, { hasWorkplacePlan: true, employerMatchText: "50% up to 6%" })).toBeNull();
  });

  it("reads text that is on file but was never read (a failed read)", () => {
    expect(matchTextToRead({ ...read, employerMatchReadAt: null, employerMatchSource: null }, { hasWorkplacePlan: true })).toBe("50% up to 6%");
  });

  it("reads new words over numbers split from the old single match (the backfill)", () => {
    const backfilled: PersonalProfileRow = { ...base, employerMatch: "4.00", hasWorkplacePlan: true, employerMatchRate: "100.00", employerMatchLimit: "4.00", employerMatchSource: null };
    expect(matchTextToRead(backfilled, { hasWorkplacePlan: true, employerMatchText: "Half of what I put in, up to 6%" })).toBe("Half of what I put in, up to 6%");
    expect(matchTextToRead({ ...base, employerMatch: "4.00" }, { hasWorkplacePlan: true, employerMatchText: "Half up to 6%" })).toBe("Half up to 6%");
  });

  it("never reads over the user's own numbers, even for new text", () => {
    expect(matchTextToRead(userSet, { hasWorkplacePlan: true, employerMatchText: "dollar for dollar up to 4%" })).toBeNull();
  });

  it("does not read when the body brings numbers, or there is no plan or no text", () => {
    expect(matchTextToRead(base, { hasWorkplacePlan: true, employerMatchText: "50% up to 6%", employerMatchRatePct: 50 })).toBeNull();
    expect(matchTextToRead(base, { hasWorkplacePlan: false, employerMatchText: "50% up to 6%" })).toBeNull();
    expect(matchTextToRead(base, { hasWorkplacePlan: true, employerMatchText: "   " })).toBeNull();
    expect(matchTextToRead(base, { annualIncome: 100000 } as never)).toBeNull();
  });
});

describe("matchColumns", () => {
  it("writes nothing for a body with no match keys", () => {
    expect(matchColumns(read, {}, undefined, NOW)).toEqual({});
  });

  it("writes a read as the model's, with the most the employer adds", () => {
    const cols = matchColumns(base, { hasWorkplacePlan: true, employerMatchText: "50% up to 6%" }, { ratePct: 50, limitPct: 6 }, NOW);
    expect(cols).toEqual({
      hasWorkplacePlan: true, employerMatchText: "50% up to 6%", employerMatchRate: "50", employerMatchLimit: "6",
      employerMatchSource: "model", employerMatchReadAt: NOW, employerMatch: "3",
    });
  });

  it("writes a failed read as nothing read, so the next save tries again", () => {
    const cols = matchColumns(base, { hasWorkplacePlan: true, employerMatchText: "50% up to 6%" }, null, NOW);
    expect(cols).toMatchObject({ employerMatchRate: null, employerMatchLimit: null, employerMatchSource: null, employerMatchReadAt: null, employerMatch: null });
  });

  it("a failed read keeps the numbers on file and leaves the read time empty (review I2)", () => {
    const cols = matchColumns(read, { hasWorkplacePlan: true, employerMatchText: "Dollar for dollar up to 4%" }, null, NOW);
    expect(cols).toMatchObject({
      employerMatchText: "Dollar for dollar up to 4%", employerMatchRate: "50", employerMatchLimit: "6",
      employerMatchSource: "model", employerMatchReadAt: null, employerMatch: "3",
    });
    // So the next save of the same words reads them.
    expect(matchTextToRead({ ...read, employerMatchText: "Dollar for dollar up to 4%", employerMatchReadAt: null }, { hasWorkplacePlan: true, employerMatchText: "Dollar for dollar up to 4%" })).toBe("Dollar for dollar up to 4%");
  });

  it("numbers the user sets clear the read time (review M4)", () => {
    expect(matchColumns(read, { hasWorkplacePlan: true, employerMatchRatePct: 50, employerMatchLimitPct: 5 }, undefined, NOW)).toMatchObject({
      employerMatchSource: "user", employerMatchReadAt: null,
    });
  });

  it("writes a no-match read as rate 0 and a match of 0", () => {
    const cols = matchColumns(base, { hasWorkplacePlan: true, employerMatchText: "They do not match" }, { ratePct: 0, limitPct: null }, NOW);
    expect(cols).toMatchObject({ employerMatchRate: "0", employerMatchLimit: null, employerMatch: "0" });
  });

  it("writes numbers in the body as the user's", () => {
    const cols = matchColumns(read, { hasWorkplacePlan: true, employerMatchText: "50% up to 6%", employerMatchRatePct: 50, employerMatchLimitPct: 5 }, undefined, NOW);
    expect(cols).toMatchObject({ employerMatchRate: "50", employerMatchLimit: "5", employerMatchSource: "user", employerMatch: "2.5" });
  });

  it("No clears every match column, the old one and the contribution (review M5)", () => {
    expect(matchColumns(read, { hasWorkplacePlan: false }, undefined, NOW)).toEqual({
      hasWorkplacePlan: false, employerMatchText: null, employerMatchRate: null, employerMatchLimit: null,
      employerMatchSource: null, employerMatchReadAt: null, employerMatch: null, workplaceContribution: null,
    });
  });

  it("a cleared text clears the model's numbers and keeps the user's", () => {
    expect(matchColumns(read, { hasWorkplacePlan: true, employerMatchText: "" }, undefined, NOW)).toMatchObject({
      employerMatchText: null, employerMatchRate: null, employerMatchLimit: null, employerMatchSource: null, employerMatch: null,
    });
    expect(matchColumns(userSet, { hasWorkplacePlan: true, employerMatchText: "" }, undefined, NOW)).toMatchObject({
      employerMatchText: null, employerMatchRate: "50", employerMatchLimit: "6", employerMatchSource: "user", employerMatch: "3",
    });
  });

  it("maps an old client's single match to rate 100 up to it, as the user's", () => {
    expect(matchColumns(base, { employerMatchPercent: 4 }, undefined, NOW)).toMatchObject({
      hasWorkplacePlan: true, employerMatchRate: "100", employerMatchLimit: "4", employerMatchSource: "user", employerMatch: "4",
    });
    expect(matchColumns(base, { employerMatchPercent: 0 }, undefined, NOW)).toMatchObject({
      hasWorkplacePlan: true, employerMatchRate: "0", employerMatchLimit: null, employerMatch: "0",
    });
  });

  it("an old single match over 100 is a plan with numbers unknown, as the backfill", () => {
    expect(matchColumns(base, { employerMatchPercent: 150 }, undefined, NOW)).toMatchObject({
      hasWorkplacePlan: true, employerMatchRate: null, employerMatchLimit: null, employerMatch: null,
    });
  });

  it("an old client re-saving the match it was shown changes nothing", () => {
    // It shows 3% for "50% up to 6%" and sends 3 back.
    expect(matchColumns(read, { employerMatchPercent: 3 }, undefined, NOW)).toEqual({});
  });

  it("an old client clearing the match clears the numbers and keeps the plan answer", () => {
    const cols = matchColumns(read, { employerMatchPercent: null }, undefined, NOW);
    expect(cols).toMatchObject({ employerMatchRate: null, employerMatchLimit: null, employerMatchSource: null, employerMatch: null });
    expect(cols).not.toHaveProperty("hasWorkplacePlan");
  });
});

describe("matchBodyErrors", () => {
  it("accepts a valid body", () => {
    expect(matchBodyErrors({ hasWorkplacePlan: true, employerMatchText: "50% up to 6%", employerMatchRatePct: 150, employerMatchLimitPct: 6 })).toBeNull();
  });
  it("refuses text over 300 characters and numbers out of range", () => {
    expect(matchBodyErrors({ employerMatchText: "x".repeat(301) })).toBe("Describe your employer match in 300 characters or fewer.");
    expect(matchBodyErrors({ employerMatchRatePct: 201 })).toBe("The match rate must be between 0 and 200%.");
    expect(matchBodyErrors({ employerMatchLimitPct: 101 })).toBe("The match limit must be between 0 and 100% of your pay.");
    expect(matchBodyErrors({ employerMatchPercent: -1 })).toBe("Employer match must be between 0 and 100%.");
  });
});
