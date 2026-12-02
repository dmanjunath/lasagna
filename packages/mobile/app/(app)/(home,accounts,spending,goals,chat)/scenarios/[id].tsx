import { Redirect, useLocalSearchParams } from "expo-router";
import { useFeatureAccess } from "@/lib/feature-access";
import ScenarioDetailScreen from "@/screens/ScenarioDetailScreen";

/** One financial scenario (/scenarios/:id, the Default at /scenarios/default). `v` shows an older version. */
export default function ScenarioRoute() {
  const { id, v } = useLocalSearchParams<{ id: string; v?: string }>();
  if (!useFeatureAccess().canSeeScenarios) return <Redirect href="/" />;
  return <ScenarioDetailScreen key={id} id={id} version={v ? Number(v) : undefined} />;
}
