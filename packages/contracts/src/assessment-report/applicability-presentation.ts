/**
 * Business purpose: Keep authored applicability notes readable in customer reports.
 * Business rules:
 * - Generated requirement guidance is agent input. Customer reports show its structured conditions, qualifiers and exceptions separately.
 * - Historical free-text guidance remains visible.
 * Execution flow:
 * 1. Trim surrounding whitespace.
 * 2. Omit empty text or a generated requirement block and return other text as written.
 * Failure cases:
 * - Missing guidance yields no note.
 * Side effects:
 * - Pure display projection. Persisted reports, legal bindings and agent inputs are preserved.
 */
export function reportApplicabilityNote(guidance: string | undefined): string {
  const note = guidance?.trim() ?? "";
  return note.startsWith("LegalRequirement:") ? "" : note;
}
