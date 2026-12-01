import { describe, it, expect } from "vitest";
import { descrub, isGenericAccountName, scrub, scrubPersonWords, type AliasMap } from "../pii-scrubber.js";

/**
 * An account named only for its kind ("Roth IRA", "Workplace 401(k)", "Joint
 * Checking") names no person, bank or number. Scrubbing every mention of it
 * replaced the CONCEPT in prompts and prose: the plan eval (2026-11-29) saw
 * "Put $500 a month into a Account 3, a retirement account" for a household
 * whose Roth IRA account is named "Roth IRA". Such a name is now aliased only
 * where it stands as a whole value (an account's own name field), so the
 * model can still tell accounts apart, and generic prose keeps its words.
 */

const map: AliasMap = {
  forward: new Map([
    ["Roth IRA", "Account 3"],
    ["Workplace 401(k)", "Account 4"],
    ["CREDIT CARD", "credit card 1"],
    ["Harbor Checking", "Account 5"],
    ["Jordan Roth IRA", "Account 6"],
    ["4321", ""],
  ]),
  reverse: new Map([
    ["Account 3", "Roth IRA"],
    ["Account 4", "Workplace 401(k)"],
    ["credit card 1", "CREDIT CARD"],
    ["Account 5", "Harbor Checking"],
    ["Account 6", "Jordan Roth IRA"],
  ]),
};

describe("generic account names", () => {
  it("recognises names that are only an account kind", () => {
    for (const n of ["Roth IRA", "ROTH IRA", "Workplace 401(k)", "Joint Checking", "Home Mortgage", "Car Loan", "Health Savings Account", "High Yield Savings", "CREDIT CARD", "Traditional IRA"]) {
      expect(isGenericAccountName(n), n).toBe(true);
    }
    expect(isGenericAccountName("529")).toBe(false);
    for (const n of ["Harbor Checking", "Jordan Roth IRA", "Northwind Rewards Visa", "Chase Sapphire", "Rental 2 Mortgage", "Maplewood Ct Mortgage"]) {
      expect(isGenericAccountName(n), n).toBe(false);
    }
  });

  it("leaves the kind words in prose, and still aliases the name as a whole value", () => {
    const out = scrub(
      {
        system: 'Name a kind of account: "a Roth IRA", "your workplace 401(k)". Good: "Put $500 a month into a Roth IRA."',
        accounts: [{ name: "Roth IRA" }, { name: "Workplace 401(k)" }, { name: "CREDIT CARD" }],
      },
      map,
    ) as { system: string; accounts: Array<{ name: string }> };
    expect(out.system).toContain("a Roth IRA");
    expect(out.system).not.toContain("Account 3");
    expect(out.accounts.map((a) => a.name)).toEqual(["Account 3", "Account 4", "credit card 1"]);
  });

  it("still scrubs a distinctive name everywhere, and masks as before", () => {
    const text = "Move money from Harbor Checking 4321 into the Jordan Roth IRA, then open a Roth IRA.";
    expect(scrub(text, map)).toBe("Move money from Account 5  into the Account 6, then open a Roth IRA.");
    expect(scrubPersonWords(text, map)).toContain("Account 5");
    expect(scrubPersonWords(text, map)).not.toContain("Harbor");
  });

  it("descrub still restores an alias, and never turns the kind into an account name", () => {
    expect(descrub("Pay into Account 3 each month.", map)).toBe("Pay into Roth IRA each month.");
    expect(descrub("Open a Roth IRA.", map)).toBe("Open a Roth IRA.");
  });
});
