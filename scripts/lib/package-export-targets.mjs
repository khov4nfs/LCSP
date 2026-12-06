/**
 * Business purpose: Inspect package export targets across all runtime conditions for release validation.
 * Business rules:
 * - Every nested condition and fallback is checked; null explicitly blocks an export.
 * - Invalid scalar or empty mappings remain visible to the caller instead of silently passing.
 * Execution flow:
 * 1. Traverse condition objects and fallback arrays recursively.
 * 2. Return leaf targets for the caller's existing file-existence checks.
 * Failure cases:
 * - Invalid leaves are returned unchanged so validation fails with their exact value.
 * Side effects:
 * - Pure traversal; does not resolve modules or execute exported code.
 */
export function packageExportTargets(target) {
  // Conditions are packaging metadata, not a reason to skip validating a server-only export.
  if (target === null) return [];
  if (typeof target === "object") {
    const children = Object.values(target);
    return children.length ? children.flatMap(packageExportTargets) : [target];
  }
  return [target];
}
