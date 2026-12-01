/**
 * The owner's text-length rule (content design, 2026-11-28): each piece of
 * model-written text is at most 4 sentences. Pure. A refusal reads as a retry
 * message, so the writers feed it to the model's second try.
 */

// A stop that does not end a sentence: a decimal (5.5%, $1,234.56), the
// abbreviations a plan uses, and "etc." when the sentence runs on (a lower-case
// word follows). Masked before the split.
const NOT_A_STOP = /(\d)\.(\d)|\b([eE]\.g|[iI]\.e|U\.S|[vV]s)\.|\b[eE]tc\.(?=\s+[a-z])/g;

export function sentenceCount(text: string): number {
  const masked = text.replace(NOT_A_STOP, (m, a: string | undefined, b: string | undefined) => (a !== undefined ? `${a}_${b}` : m.replace(/\./g, '_')));
  // A stop may sit inside a closing quote or bracket: `."` and `.)` end a sentence too.
  return masked.split(/[.?!]+["')\]]*(?:\s+|$)/).filter((part) => part.trim().length > 0).length;
}

/** One line for each field with more than `max` sentences, or none. */
export function sentenceViolations(fields: Record<string, string>, max = 4): string[] {
  return Object.entries(fields).flatMap(([name, text]) => {
    const n = sentenceCount(text);
    return n > max ? [`${name} has ${n} sentences. Write at most ${max}.`] : [];
  });
}
