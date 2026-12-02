jest.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ user: null }) }));
import { featureAccess } from "../feature-access";
import { drawerSections } from "@/shell/drawer-nav";

const labels = (admin: boolean) => drawerSections(featureAccess({ isAdmin: admin })).flatMap((s) => s.items.map((i) => i.label));

test("a non-admin sees neither scenarios nor suggestions", () => {
  expect(featureAccess({ isAdmin: false })).toEqual({ canSeeScenarios: false, canSeeSuggestions: false });
  expect(featureAccess(null)).toEqual({ canSeeScenarios: false, canSeeSuggestions: false });
});

test("an admin sees both", () => {
  expect(featureAccess({ isAdmin: true })).toEqual({ canSeeScenarios: true, canSeeSuggestions: true });
});

test("the drawer hides Suggestions and Financial scenarios from a non-admin", () => {
  expect(labels(false)).toContain("Financial journey");
  expect(labels(false)).not.toContain("Suggestions");
  expect(labels(false)).not.toContain("Financial scenarios");
});

test("the drawer keeps both for an admin", () => {
  expect(labels(true)).toEqual(expect.arrayContaining(["Suggestions", "Financial scenarios"]));
});
