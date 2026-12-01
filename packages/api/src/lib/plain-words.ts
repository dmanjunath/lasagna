import { STAGE_KEYS } from './journey-stages.js';

/**
 * Words the household would not know (owner, 2026-11-29: "dont mention stages
 * because people wont remember what they are"): "stage", a numbered step, and
 * the plan's own purpose keys. Model text that uses one is sent back with the
 * plain-words rule (the existing retry), and code-written text never uses one.
 */
const KEYS = [...STAGE_KEYS].sort((a, b) => b.length - a.length).map((k) => k.replace(/-/g, '\\-'));
const JARGON = new RegExp(`\\b(stages?)\\b|\\b(steps? \\d+)\\b|\\b(${KEYS.join('|')})\\b|\\b((?:goal|protection|new-goal):[\\w-]+)`, 'i');

/** What jargon a piece of text uses, as the retry says it, or null. */
export function jargonProblem(text: string): string | null {
  const m = JARGON.exec(text);
  if (!m) return null;
  return `it says "${m[0]}", which the household will not know. Name the thing itself in plain words, such as "your emergency savings", "paying off your 24.99% card" or "investing for retirement".`;
}
