import { useLocalSearchParams } from "expo-router";
import JourneyScreen from "@/screens/JourneyScreen";

/** The financial journey (/financial-level). `step` is the web's ?step= link to one step, `section` its ?section=protection link. */
export default function JourneyRoute() {
  const { step, section } = useLocalSearchParams<{ step?: string; section?: string }>();
  return <JourneyScreen step={step} section={section} />;
}
