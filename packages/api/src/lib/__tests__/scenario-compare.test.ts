import { describe, it, expect } from "vitest";
import { compareChoices } from "../scenario-compare.js";

// "Compare with" (UX design §2c, slice 7e): which versions a page can be compared with, and which is on first.
describe("compareChoices", () => {
  it("compares a what-if's latest version with the Default first, then its version before, then off", () => {
    expect(compareChoices({ isDefault: false, shown: 3, ready: [3, 2, 1], hasDefault: true }, undefined)).toEqual({
      options: [{ key: "default", label: "Default" }, { key: "v2", label: "Version 2" }, { key: "off", label: "Off" }],
      selected: "default",
    });
  });

  it("compares an old version with the latest first", () => {
    expect(compareChoices({ isDefault: false, shown: 1, ready: [3, 2, 1], hasDefault: true }, undefined)).toEqual({
      options: [{ key: "latest", label: "Latest" }, { key: "default", label: "Default" }, { key: "off", label: "Off" }],
      selected: "latest",
    });
    expect(compareChoices({ isDefault: true, shown: 6, ready: [7, 6], hasDefault: true }, undefined)).toEqual({
      options: [{ key: "latest", label: "Latest" }, { key: "off", label: "Off" }],
      selected: "latest",
    });
  });

  it("compares the Default's latest version with the one before it", () => {
    expect(compareChoices({ isDefault: true, shown: 7, ready: [7, 6, 2], hasDefault: true }, undefined)).toEqual({
      options: [{ key: "v6", label: "Version 6" }, { key: "off", label: "Off" }],
      selected: "v6",
    });
  });

  it("has nothing to compare with on a first version with no Default", () => {
    expect(compareChoices({ isDefault: true, shown: 1, ready: [1], hasDefault: true }, undefined)).toEqual({ options: [], selected: "off" });
    expect(compareChoices({ isDefault: false, shown: 1, ready: [1], hasDefault: false }, undefined)).toEqual({ options: [], selected: "off" });
  });

  it("takes the asked key when it is one of the options, else the first", () => {
    const what = { isDefault: false, shown: 3, ready: [3, 2], hasDefault: true };
    expect(compareChoices(what, "off").selected).toBe("off");
    expect(compareChoices(what, "v2").selected).toBe("v2");
    expect(compareChoices(what, "v9").selected).toBe("default");
    expect(compareChoices(what, "latest").selected).toBe("default");
  });
});
