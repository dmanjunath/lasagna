/**
 * App-level watcher for scenario writes, which run in the background. The
 * user starts a write (New scenario, Fork, Update with feedback, Try again),
 * browses anywhere, and gets a toast when the version lands. The watch list
 * lives in localStorage so it survives navigation and refreshes.
 *
 * `watchScenario` / `unwatchScenario` are called by the scenario pages. The
 * <ScenarioWatcher /> component (mounted once in App, inside ToastProvider)
 * polls only while something is watched, and skips the scenario whose page
 * is open (that page says it itself).
 */

import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { api, type ScenarioDetailResponse } from "./api.js";
import { useToast } from "../components/uikit";
import { failedToast, readyToast, scenarioHref } from "./scenarios";

const STORAGE_KEY = "lasagna:watchedScenarios";
// The old report watcher's list. Its reports are scenarios now, so it is dropped.
const OLD_STORAGE_KEY = "lasagna:watchedReports";
const POLL_MS = 10_000;

export interface WatchedScenario {
  id: string;
  version: number;
  title: string;
}

export type WatchOutcome =
  | "wait"
  | "drop"
  | { tone: "positive" | "negative"; title: string; description?: string; href: string };

/** What a watched write's latest read means: still writing, landed, failed, or gone. */
export function watchOutcome(entry: WatchedScenario, detail: ScenarioDetailResponse | "not-found"): WatchOutcome {
  if (detail === "not-found") return "drop";
  if (detail.writing?.version === entry.version) return "wait";
  const href = scenarioHref(entry.id);
  const row = detail.versions.find((x) => x.version === entry.version);
  if (row?.status === "ready") return { tone: "positive", title: readyToast(entry.version), description: entry.title, href };
  if (row?.status === "failed" || detail.failed?.version === entry.version) return { tone: "negative", title: failedToast(entry.version), href };
  return "drop";
}

function readWatched(): WatchedScenario[] {
  try {
    localStorage.removeItem(OLD_STORAGE_KEY);
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as WatchedScenario[]) : [];
  } catch {
    return [];
  }
}

function writeWatched(list: WatchedScenario[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // localStorage unavailable → watching degrades to the page's own polling
  }
}

/** Start watching a version being written (idempotent per scenario). */
export function watchScenario(id: string, version: number, title: string): void {
  writeWatched([...readWatched().filter((w) => w.id !== id), { id, version, title }]);
}

/** Stop watching (the version landed, or the scenario was deleted). */
export function unwatchScenario(id: string): void {
  writeWatched(readWatched().filter((w) => w.id !== id));
}

/**
 * Take a landed write off the list, true only for the caller that took it:
 * two ticks (or two tabs) reading the same landed write toast it once. A newer
 * write on the same scenario is left for its own landing.
 */
export function claimWatch(id: string, version: number): boolean {
  const list = readWatched();
  if (!list.some((w) => w.id === id && w.version === version)) return false;
  writeWatched(list.filter((w) => w.id !== id));
  return true;
}

/** The old report page's name for it, until that page is deleted (slice 6e). */
export function watchReport(id: string, title: string): void {
  watchScenario(id, 1, title);
}

export function ScenarioWatcher() {
  const toast = useToast();
  const [location, navigate] = useLocation();
  // Fresh location inside the interval without re-arming it every navigation.
  const locationRef = useRef(location);
  locationRef.current = location;

  useEffect(() => {
    let cancelled = false;
    // One tick at a time: a slow read must not let the next tick toast the same write.
    let running = false;

    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await check();
      } finally {
        running = false;
      }
    };

    const check = async () => {
      const watched = readWatched();
      if (watched.length === 0) return;
      for (const w of watched) {
        // The scenario's own page polls and says it, so don't fetch (or toast) while it is open.
        if (locationRef.current.startsWith(`/scenarios/${w.id}`)) continue;
        let detail: ScenarioDetailResponse | "not-found";
        try {
          detail = await api.getScenario(w.id);
        } catch (e) {
          // Gone (deleted) stops the watch. Anything else (a network blip) leaves it for the next tick.
          if ((e as { status?: number }).status !== 404) continue;
          detail = "not-found";
        }
        if (cancelled) return;
        const out = watchOutcome(w, detail);
        if (out === "wait") continue;
        if (!claimWatch(w.id, w.version) || out === "drop") continue;
        toast({
          tone: out.tone,
          title: out.title,
          description: out.description,
          action: { label: "View", onClick: () => navigate(out.href) },
          duration: 15_000,
        });
      }
    };

    void tick();
    const interval = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
