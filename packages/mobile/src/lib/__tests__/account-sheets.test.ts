import { openAccountEdit } from "../account-sheets";
import { pushInTab } from "../navigation";

jest.mock("../navigation", () => ({ pushInTab: jest.fn() }));

test("Edit account opens plain, or scrolled to How you pay this card", () => {
  openAccountEdit("a 1");
  expect(pushInTab).toHaveBeenLastCalledWith("/account-edit?id=a%201");
  openAccountEdit("a 1", "carry");
  expect(pushInTab).toHaveBeenLastCalledWith("/account-edit?id=a%201&focus=carry");
});
