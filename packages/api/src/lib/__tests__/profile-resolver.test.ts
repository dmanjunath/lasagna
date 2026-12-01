import { describe, it, expect } from "vitest";
import {
  resolveProfile,
  maxEmployerAddPct,
  splitProfileInput,
  isAdultOn,
  HOUSEHOLD_FIELDS,
  PERSONAL_FIELDS,
  type HouseholdProfileRow,
  type PersonalProfileRow,
} from "../profile-resolver.js";

// A household row carries the tenant-shared fields (+ bookkeeping we ignore here).
const household: HouseholdProfileRow = {
  filingStatus: "married_joint",
  stateOfResidence: "CA",
  dependentCount: 2,
};

// A personal row carries the per-user fields.
const personal: PersonalProfileRow = {
  dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
  annualIncome: "120000.00",
  employmentType: "w2",
  riskTolerance: "moderate",
  retirementAge: 65,
  employerMatch: "4.00",
  workplaceContribution: "6.00",
  hasHDHP: true,
  isPSLFEligible: false,
};

describe("resolveProfile", () => {
  it("merges household + personal into the GET /financial-profile response shape", () => {
    const resolved = resolveProfile(household, personal);
    // Personal fields come from `personal`
    expect(resolved.dateOfBirth).toEqual(personal.dateOfBirth);
    expect(resolved.annualIncome).toBe(120000);
    expect(resolved.employmentType).toBe("w2");
    expect(resolved.riskTolerance).toBe("moderate");
    expect(resolved.retirementAge).toBe(65);
    expect(resolved.employerMatchPercent).toBe(4);
    expect(resolved.workplaceContributionPercent).toBe(6);
    expect(resolved.hasHDHP).toBe(true);
    expect(resolved.isPSLFEligible).toBe(false);
    // Household fields come from `household`
    expect(resolved.filingStatus).toBe("married_joint");
    expect(resolved.stateOfResidence).toBe("CA");
    expect(resolved.dependentCount).toBe(2);
  });

  it("derives age from the personal dateOfBirth", () => {
    // 30 years + a small buffer so the 365.25-day production formula lands
    // cleanly on 30 rather than 29 due to leap-day fractions.
    const dob = new Date(Date.now() - 30.5 * 365.25 * 24 * 60 * 60 * 1000);
    const resolved = resolveProfile(household, { ...personal, dateOfBirth: dob });
    expect(resolved.age).toBe(30);
  });

  it("returns null age when no dateOfBirth", () => {
    const resolved = resolveProfile(household, { ...personal, dateOfBirth: null });
    expect(resolved.age).toBeNull();
    expect(resolved.dateOfBirth).toBeNull();
  });

  it("nulls out personal fields when the personal row is missing", () => {
    const resolved = resolveProfile(household, null);
    expect(resolved.dateOfBirth).toBeNull();
    expect(resolved.age).toBeNull();
    expect(resolved.annualIncome).toBeNull();
    expect(resolved.employmentType).toBeNull();
    expect(resolved.riskTolerance).toBeNull();
    expect(resolved.retirementAge).toBeNull();
    expect(resolved.employerMatchPercent).toBeNull();
    expect(resolved.workplaceContributionPercent).toBeNull();
    expect(resolved.hasHDHP).toBeNull();
    expect(resolved.isPSLFEligible).toBeNull();
    // Household fields still resolve
    expect(resolved.filingStatus).toBe("married_joint");
    expect(resolved.stateOfResidence).toBe("CA");
    expect(resolved.dependentCount).toBe(2);
  });

  it("nulls out household fields when the household row is missing", () => {
    const resolved = resolveProfile(null, personal);
    expect(resolved.filingStatus).toBeNull();
    expect(resolved.stateOfResidence).toBeNull();
    expect(resolved.dependentCount).toBeNull();
    // Personal still resolves
    expect(resolved.annualIncome).toBe(120000);
  });
});

describe("the employer match (spec §11)", () => {
  const plan = { ...personal, employerMatch: "3.00", hasWorkplacePlan: true, employerMatchText: "50% up to 6%" };

  it("reads the rate, the limit and where they came from, and the most the employer adds", () => {
    const r = resolveProfile(null, { ...plan, employerMatchRate: "50.00", employerMatchLimit: "6.00", employerMatchSource: "model", employerMatchReadAt: new Date("2026-11-27T10:00:00Z") });
    expect(r.hasWorkplacePlan).toBe(true);
    expect(r.employerMatchText).toBe("50% up to 6%");
    expect(r.employerMatchRatePct).toBe(50);
    expect(r.employerMatchLimitPct).toBe(6);
    expect(r.employerMatchSource).toBe("model");
    expect(r.employerMatchReadAt).toBe("2026-11-27T10:00:00.000Z");
    expect(r.employerMatchPercent).toBe(3);
  });

  it("is 0 for a plan that matches nothing, and unknown while a number is missing", () => {
    expect(resolveProfile(null, { ...plan, employerMatchRate: "0.00", employerMatchLimit: null }).employerMatchPercent).toBe(0);
    expect(resolveProfile(null, { ...plan, employerMatchRate: "50.00", employerMatchLimit: null }).employerMatchPercent).toBeNull();
    expect(resolveProfile(null, { ...plan, employerMatchRate: null, employerMatchLimit: "6.00" }).employerMatchPercent).toBeNull();
  });

  it("reads a row with only the old single match as the migration's backfill does", () => {
    const r = resolveProfile(null, { ...personal, employerMatch: "4.00" });
    // Our split of their single answer, not numbers they set: words they write later are read.
    expect(r).toMatchObject({ hasWorkplacePlan: true, employerMatchRatePct: 100, employerMatchLimitPct: 4, employerMatchSource: null, employerMatchPercent: 4 });
    const none = resolveProfile(null, { ...personal, employerMatch: "0.00" });
    expect(none).toMatchObject({ hasWorkplacePlan: true, employerMatchRatePct: 0, employerMatchLimitPct: null, employerMatchPercent: 0 });
    const blank = resolveProfile(null, { ...personal, employerMatch: null, workplaceContribution: null });
    expect(blank).toMatchObject({ hasWorkplacePlan: null, employerMatchRatePct: null, employerMatchPercent: null });
  });

  it("no plan has no match", () => {
    const r = resolveProfile(null, { ...personal, employerMatch: null, hasWorkplacePlan: false });
    expect(r).toMatchObject({ hasWorkplacePlan: false, employerMatchPercent: null, employerMatchRatePct: null });
  });

  it("caps the most the employer adds at 25% of pay (review M2)", () => {
    expect(maxEmployerAddPct(200, 100)).toBe(25);
    expect(resolveProfile(null, { ...plan, employerMatchRate: "200.00", employerMatchLimit: "50.00" }).employerMatchPercent).toBe(25);
  });

  it("reads an old single match over 100 as a plan with no numbers (review M3)", () => {
    expect(resolveProfile(null, { ...personal, employerMatch: "150.00" })).toMatchObject({
      hasWorkplacePlan: true, employerMatchRatePct: null, employerMatchLimitPct: null, employerMatchPercent: null,
    });
  });

  it("maxEmployerAddPct is rate x limit / 100", () => {
    expect(maxEmployerAddPct(50, 6)).toBe(3);
    expect(maxEmployerAddPct(100, 4)).toBe(4);
    expect(maxEmployerAddPct(50, 5)).toBe(2.5);
    expect(maxEmployerAddPct(0, null)).toBe(0);
    expect(maxEmployerAddPct(50, null)).toBeNull();
    expect(maxEmployerAddPct(null, 6)).toBeNull();
  });
});

describe("splitProfileInput", () => {
  it("routes household fields to householdValues and personal fields to personalValues", () => {
    const { householdValues, personalValues } = splitProfileInput({
      dateOfBirth: "1990-01-01",
      annualIncome: 100000,
      filingStatus: "single",
      stateOfResidence: "NY",
      employmentType: "self_employed",
      riskTolerance: "aggressive",
      retirementAge: 60,
      employerMatchPercent: 3,
      dependentCount: 1,
      hasHDHP: false,
      isPSLFEligible: true,
    });

    // Household table gets exactly the three household fields.
    expect(householdValues.filingStatus).toBe("single");
    expect(householdValues.stateOfResidence).toBe("NY");
    expect(householdValues.dependentCount).toBe(1);
    expect(householdValues).not.toHaveProperty("annualIncome");
    expect(householdValues).not.toHaveProperty("dateOfBirth");

    // Personal table gets everything else (in db-column form).
    expect(personalValues.dateOfBirth).toEqual(new Date("1990-01-01"));
    expect(personalValues.annualIncome).toBe("100000");
    expect(personalValues.employmentType).toBe("self_employed");
    expect(personalValues.riskTolerance).toBe("aggressive");
    expect(personalValues.retirementAge).toBe(60);
    expect(personalValues.employerMatch).toBe("3");
    expect(personalValues.hasHDHP).toBe(false);
    expect(personalValues.isPSLFEligible).toBe(true);
    expect(personalValues).not.toHaveProperty("filingStatus");
  });

  it("carries the workplace plan contribution as a personal field, null kept and absence skipped", () => {
    expect(splitProfileInput({ workplaceContributionPercent: 6 }).personalValues).toEqual({ workplaceContribution: "6" });
    expect(splitProfileInput({ workplaceContributionPercent: null }).personalValues).toEqual({ workplaceContribution: null });
    expect(splitProfileInput({ employerMatchPercent: 4 }).personalValues).not.toHaveProperty("workplaceContribution");
  });

  it("only includes fields present in the body (undefined is skipped, null kept)", () => {
    const { householdValues, personalValues } = splitProfileInput({
      annualIncome: null,
      filingStatus: null,
    });
    expect(personalValues).toHaveProperty("annualIncome", null);
    expect(householdValues).toHaveProperty("filingStatus", null);
    expect(personalValues).not.toHaveProperty("dateOfBirth");
    expect(householdValues).not.toHaveProperty("stateOfResidence");
  });

  it("HOUSEHOLD_FIELDS and PERSONAL_FIELDS are the fixed, disjoint classification", () => {
    expect([...HOUSEHOLD_FIELDS].sort()).toEqual(
      ["dependentCount", "filingStatus", "stateOfResidence"].sort(),
    );
    expect([...PERSONAL_FIELDS].sort()).toEqual(
      [
        "annualIncome",
        "dateOfBirth",
        "employerMatch",
        "employerMatchLimit",
        "employerMatchRate",
        "employerMatchReadAt",
        "employerMatchSource",
        "employerMatchText",
        "employmentType",
        "hasWorkplacePlan",
        "hasHDHP",
        "isPSLFEligible",
        "retirementAge",
        "riskTolerance",
        "workplaceContribution",
      ].sort(),
    );
  });
});

describe("isAdultOn", () => {
  const today = new Date("2026-10-29T12:00:00Z");
  it("is true from the 18th birthday on", () => {
    expect(isAdultOn("2008-10-29", today)).toBe(true);
    expect(isAdultOn("2008-10-28", today)).toBe(true);
    expect(isAdultOn("1990-04-12", today)).toBe(true);
  });
  it("is false the day before the 18th birthday", () => {
    expect(isAdultOn("2008-10-30", today)).toBe(false);
    expect(isAdultOn("2010-01-01", today)).toBe(false);
  });
  it("turns a Feb 29 birthday 18 on Mar 1 in a non-leap year", () => {
    expect(isAdultOn("2008-02-29", new Date("2026-02-28T12:00:00Z"))).toBe(false);
    expect(isAdultOn("2008-02-29", new Date("2026-03-01T12:00:00Z"))).toBe(true);
  });
});
