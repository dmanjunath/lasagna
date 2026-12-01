import { useLocalSearchParams } from "expo-router";
import AccountEditSheet from "@/screens/AccountEditSheet";

/** The Edit account sheet. */
export default function AccountEditRoute() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  return <AccountEditSheet id={id} focus={focus} />;
}
