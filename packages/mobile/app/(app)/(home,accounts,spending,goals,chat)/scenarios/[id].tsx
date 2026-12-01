import { useLocalSearchParams } from "expo-router";
import ScenarioDetailScreen from "@/screens/ScenarioDetailScreen";

/** One financial scenario (/scenarios/:id, the Default at /scenarios/default). `v` shows an older version. */
export default function ScenarioRoute() {
  const { id, v } = useLocalSearchParams<{ id: string; v?: string }>();
  return <ScenarioDetailScreen key={id} id={id} version={v ? Number(v) : undefined} />;
}
