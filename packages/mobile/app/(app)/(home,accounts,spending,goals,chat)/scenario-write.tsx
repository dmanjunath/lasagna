import { useLocalSearchParams } from "expo-router";
import ScenarioWriteSheet from "@/screens/ScenarioWriteSheet";
import type { WriteMode } from "@web/lib/scenarios";

/** New scenario, Fork (from `id` at `version`, named `title`) and Update with feedback (`id`), as one sheet. */
export default function ScenarioWriteRoute() {
  const { mode, id, version, title } = useLocalSearchParams<{ mode?: WriteMode; id?: string; version?: string; title?: string }>();
  return <ScenarioWriteSheet mode={mode ?? "new"} id={id} version={version ? Number(version) : undefined} title={title} />;
}
