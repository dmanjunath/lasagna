// This package has no Node types: just the calls this test makes.
declare const __dirname: string;
declare function require(id: "fs"): { readFileSync(p: string, encoding: "utf8"): string };
declare function require(id: "path"): { join(...p: string[]): string };
const { readFileSync } = require("fs");
const { join } = require("path");

// useDiscardGuard's `leave` closes without asking (it is for after a save).
// Cancel must go out the normal way so the guard can ask before typed text is thrown away.
describe("ScenarioWriteSheet", () => {
  it("asks before Cancel discards typed text", () => {
    const src = readFileSync(join(__dirname, "../../screens/ScenarioWriteSheet.tsx"), "utf8");
    const cancel = src.match(/left=\{\{ title: "Cancel", onPress: ([^,]+),/);
    expect(cancel?.[1]).toBe("() => router.back()");
  });
});
