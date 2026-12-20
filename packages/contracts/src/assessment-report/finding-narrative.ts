import { RULE_DECISION_REFERENCE_TYPES } from "../assessment/agentic-runtime.ts";

/**
 * Business purpose: Keep the finding explanation readable when an agent copies citation metadata into its prose.
 * Business rules:
 * - Remove only a trailing serialized references field containing typed references. Inline citations remain meaningful.
 * Execution flow:
 * 1. Locate the boundary between the quoted rationale and the trailing references field.
 * 2. Remove an optional closing wrapper brace without rescanning whitespace.
 * 3. Validate the suffix as an array of evidence or fact references before removing it.
 * Failure cases:
 * - Unrecognized or malformed suffixes preserve the original wording.
 * Side effects:
 * - Pure display transformation. Authoritative evidence links and stored decisions are preserved.
 */
export function stripSerializedFindingReferences(text: string): string {
  // Only inspect an array appended after a closing rationale quote.
  const boundary = /",\s*"references"\s*:\s*(?=\[)/u.exec(text);
  if (!boundary) return text;

  try {
    // Parse the copied array so a discussion of references in normal prose stays visible.
    const suffix = text.slice(boundary.index + boundary[0].length).trim();
    // Check the last character before trimming wrapper whitespace to avoid
    // retrying the same whitespace run when the closing brace is absent.
    const referencesJson = suffix.endsWith("}")
      ? suffix.slice(0, -1).trimEnd()
      : suffix;
    const references: unknown = JSON.parse(referencesJson);
    if (
      Array.isArray(references) &&
      references.every(
        (reference) =>
          typeof reference?.id === "string" &&
          (reference.type ===
            RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE ||
            reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT),
      )
    ) {
      return text.slice(0, boundary.index).trimEnd();
    }
  } catch {
    // If the suffix is not structured metadata, keep the original explanation.
  }
  return text;
}
