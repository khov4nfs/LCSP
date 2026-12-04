/**
 * Business purpose: Propose a short sequential catalog name ("Danh mục 1", "Danh mục 2", ...) that will not collide with an existing catalog.
 *
 * Business rules:
 * - The prefix is the localized word for "catalog" supplied by the caller, so the stored default name reads naturally in the Admin's language.
 * - The API requires every live catalog name to be unique across the whole system, so the suggestion avoids every name currently listed.
 * - Numbering starts at 1 and reuses the lowest free number, so a deleted catalog's number can be taken again.
 * - It is only a suggestion: the Admin may overwrite it, and the API remains the authority on uniqueness.
 *
 * Execution flow:
 * 1. Collect the names already in use.
 * 2. Return the first `<prefix> <n>` (n starting at 1) that no existing catalog uses.
 *
 * Failure cases:
 * - None; a concurrent creation that takes the suggested name is still rejected by the API with VERSION_EXISTS.
 *
 * Side effects:
 * - Pure computation; reads no state and writes nothing.
 */
export function suggestCatalogVersionName(
  prefix: string,
  existingNames: readonly string[],
): string {
  const taken = new Set(existingNames);
  let next = 1;
  while (taken.has(`${prefix} ${next}`)) next += 1;
  return `${prefix} ${next}`;
}
