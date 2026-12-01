import type { WriteMode } from "@web/lib/scenarios";
import { pushInTab } from "./navigation";

// The Financial scenarios sheets, opened inside the current tab's stack.

/** New scenario, Fork (from `id` at `version`, named `title`) or Update with feedback (`id`). */
export function openScenarioWrite(mode: WriteMode, id?: string, version?: number, title?: string) {
  const q = [`mode=${mode}`, id ? `id=${encodeURIComponent(id)}` : "", version ? `version=${version}` : "", title ? `title=${encodeURIComponent(title)}` : ""].filter(Boolean).join("&");
  pushInTab(`/scenario-write?${q}`);
}

/** A scenario's versions, the one on screen checked. */
export function openScenarioVersions(id: string, shown: number) {
  pushInTab(`/scenario-versions?id=${encodeURIComponent(id)}&shown=${shown}`);
}

// A version picked in the versions sheet: the scenario's page, under the sheet, shows it when in view again.
// Null is the latest.
const picked = new Map<string, number | null>();
export const pickVersion = (id: string, version: number | null) => void picked.set(id, version);
export function takePickedVersion(id: string): { version: number | null } | null {
  if (!picked.has(id)) return null;
  const version = picked.get(id) ?? null;
  picked.delete(id);
  return { version };
}
