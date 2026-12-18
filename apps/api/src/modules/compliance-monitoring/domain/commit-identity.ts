/**
 * Business purpose: Compare an observed commit with another commit (usually the baseline) so a moved branch head is
 * recognised as a change.
 * Business rules:
 * - Commit identifiers are compared case-insensitively; a different commit means the code moved.
 * Execution flow:
 * 1. Lower-case both identifiers and compare.
 * Failure cases:
 * - None; two identifiers either match or they do not.
 * Side effects:
 * - Pure; no persistence.
 */
export function sameCommit(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
