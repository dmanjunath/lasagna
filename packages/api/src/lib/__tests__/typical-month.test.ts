import { describe, it, expect } from "vitest";
import { typicalMonth } from "../monthly-spend.js";

describe("typicalMonth", () => {
  it("drops the highest and the lowest month and averages the rest, so one burst does not set it", () => {
    // A $14,000 renovation in one of six $3,000 months.
    expect(typicalMonth([3000, 3000, 17000, 3000, 3000, 3000])).toBe(3000);
    expect(typicalMonth([1000, 2000, 3000, 4000, 5000, 60000])).toBe(3500);
  });

  it("is the middle month of three", () => {
    expect(typicalMonth([900, 1500, 1200])).toBe(1200);
  });

  it("is the plain average of one or two months", () => {
    expect(typicalMonth([1000, 2000])).toBe(1500);
    expect(typicalMonth([700])).toBe(700);
  });

  it("is null with no month of history", () => {
    expect(typicalMonth([])).toBeNull();
  });

  it("keeps a third paycheck month in the average rather than reading every month as a two-paycheck month", () => {
    // Biweekly pay of $2,000: two months of the six carry three paychecks.
    expect(typicalMonth([4000, 6000, 4000, 4000, 6000, 4000])).toBe(4500);
  });
});
