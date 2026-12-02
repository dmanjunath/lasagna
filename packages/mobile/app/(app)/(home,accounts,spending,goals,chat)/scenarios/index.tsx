import { Redirect } from "expo-router";
import { useFeatureAccess } from "@/lib/feature-access";
import ScenariosScreen from "@/screens/ScenariosScreen";

/** Financial scenarios. Hidden from who lib/feature-access says, so a link lands on Home. */
export default function ScenariosRoute() {
  if (!useFeatureAccess().canSeeScenarios) return <Redirect href="/" />;
  return <ScenariosScreen />;
}
