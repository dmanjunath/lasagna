import { useLocalSearchParams } from "expo-router";
import ScenarioVersionsSheet from "@/screens/ScenarioVersionsSheet";

/** A scenario's versions (`id`), with the one on screen (`shown`) checked. */
export default function ScenarioVersionsRoute() {
  const { id, shown } = useLocalSearchParams<{ id: string; shown?: string }>();
  return <ScenarioVersionsSheet id={id} shown={shown ? Number(shown) : undefined} />;
}
