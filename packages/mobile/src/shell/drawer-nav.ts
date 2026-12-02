import type { SFSymbol } from "expo-symbols";
import { Platform } from "react-native";
import type { FeatureAccess } from "@/lib/feature-access";

const ios17 = Number(Platform.Version) >= 17;

export type NavItem = { label: string; icon: SFSymbol; path: string; feature?: keyof FeatureAccess };
// No section holds a single row (owner, 2026-11-24): Spending is a tab here, so the web's "Income &
// expenses" would be Transactions alone, and it joins the everyday pages instead.
export const NAV_SECTIONS: Array<{ section: string; items: NavItem[] }> = [
  {
    section: "Day to day",
    items: [
      { label: "Transactions", icon: "arrow.left.arrow.right", path: "/transactions" },
      { label: "Actions", icon: "bolt", path: "/insights" },
      { label: "Suggestions", icon: "sparkles", path: "/suggestions", feature: "canSeeSuggestions" },
      { label: "Financial journey", icon: "square.3.layers.3d", path: "/financial-level" },
      { label: "Financial scenarios", icon: "list.bullet.clipboard", path: "/scenarios", feature: "canSeeScenarios" },
    ],
  },
  {
    section: "Advanced",
    items: [
      { label: "Retirement", icon: "chart.line.uptrend.xyaxis", path: "/retirement" },
      { label: "Portfolio", icon: "chart.pie", path: "/portfolio" },
      { label: "Tax", icon: ios17 ? "receipt" : "doc.text", path: "/tax" },
      { label: "Debt", icon: "exclamationmark.circle", path: "/debt" },
    ],
  },
];

/** The drawer's sections with only the rows this user may see (lib/feature-access). */
export function drawerSections(access: FeatureAccess) {
  return NAV_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => !i.feature || access[i.feature]) }));
}
