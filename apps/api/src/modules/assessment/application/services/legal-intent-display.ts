/**
 * Business purpose: Show a customer the legal duty of a rule without the internal requirement identifier that the platform prefixes to a derived legal intent.
 *
 * Business rules:
 * - Only a line that starts with `<id>: ` for one of the rule's own legal requirement IDs is stripped; matching is exact, never pattern-based, so authored text is never altered.
 * - When several IDs match a line the longest wins; stripped propositions are joined with "; ", and text with no stripped line is returned unchanged (trimmed) so authored line breaks survive.
 * - The stored legal intent and any digest built from it are never changed; this is a display projection only.
 * - The display text is never empty when the rule has a legal intent: if cleaning would leave nothing (blank text, or every line is only a bare `<id>: `), the original legal intent is returned unchanged so the catalog summary stays valid.
 *
 * Execution flow:
 * 1. Order the known requirement IDs longest first.
 * 2. For each line, strip the first matching `<id>: ` prefix and trim the rest.
 * 3. If at least one prefix was stripped, drop empty lines and join with "; "; otherwise use the trimmed original.
 * 4. If the cleaned text is empty, return the original legal intent unchanged.
 *
 * Failure cases:
 * - Empty input returns an empty string because there is nothing to fall back to; blank or all-empty-proposition input returns the original text instead of an empty summary; an unknown prefix leaves the line as written; nothing throws.
 *
 * Side effects:
 * - Pure: returns a new string and persists nothing.
 */
export function legalIntentForDisplay(
  legalIntent: string,
  legalRequirementIds: readonly string[],
): string {
  const ids = [...legalRequirementIds].sort((a, b) => b.length - a.length);
  let stripped = false;
  const lines = legalIntent.split("\n").map((line) => {
    const id = ids.find((candidate) => line.startsWith(`${candidate}: `));
    if (id === undefined) return line.trim();
    stripped = true;
    return line.slice(id.length + 2).trim();
  });
  const cleaned = stripped
    ? lines.filter((line) => line.length > 0).join("; ")
    : legalIntent.trim();
  // Never turn a non-empty intent into an empty summary (the catalog requires min length 1).
  return cleaned.length > 0 ? cleaned : legalIntent;
}
