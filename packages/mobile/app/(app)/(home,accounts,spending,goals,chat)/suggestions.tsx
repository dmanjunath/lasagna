import { Redirect } from "expo-router";
import { useFeatureAccess } from "@/lib/feature-access";
import SuggestionsScreen from "@/screens/SuggestionsScreen";

/** Every suggestion, from the drawer and the Actions row. */
export default function SuggestionsRoute() {
  if (!useFeatureAccess().canSeeSuggestions) return <Redirect href="/" />;
  return <SuggestionsScreen />;
}
