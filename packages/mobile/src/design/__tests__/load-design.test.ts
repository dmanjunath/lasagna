import AsyncStorage from "@react-native-async-storage/async-storage";
import { DEFAULT_THEME_ID } from "@lasagna/design";
import { activeTheme, loadDesign } from "../store";

// Classic is no longer offered: a phone that saved it opens in the default.
test("a saved Classic loads as the default design", async () => {
  await AsyncStorage.setItem("lf_design", "classic");
  await loadDesign();
  expect(activeTheme().meta.id).toBe(DEFAULT_THEME_ID);
});
