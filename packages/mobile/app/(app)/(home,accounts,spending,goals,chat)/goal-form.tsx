import { useLocalSearchParams } from "expo-router";
import GoalFormSheet from "@/screens/GoalFormSheet";
import { goalPrefill } from "@web/lib/goal-prefill";

/** The New goal sheet (`kind` opens it on that kind's fields, `name`, `monthly`, `target` and `by` fill them in) and the Edit goal sheet (`id`, `focus`). */
export default function GoalFormRoute() {
  const { id, kind, focus, name, monthly, target, by } = useLocalSearchParams<{ id?: string; kind?: string; focus?: "monthly" | "accounts" | "date"; name?: string; monthly?: string; target?: string; by?: string }>();
  // Read as the web form reads its query, so a bad amount, date or an overlong name is dropped the same way.
  const q = { kind, name, monthly, target, by };
  const prefill = goalPrefill(new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString());
  return <GoalFormSheet id={id} kind={kind} focus={focus} prefill={prefill} />;
}
