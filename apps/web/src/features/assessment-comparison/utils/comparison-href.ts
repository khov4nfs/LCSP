// Encode each ID as a separate path segment. API downloads and page links keep the pair order.
/**
 * Business purpose: Address the ordered comparison through the BFF.
 * Business rules:
 * - Encode both IDs as separate path segments.
 * Execution flow:
 * 1. Assemble the same-origin API URL.
 * Failure cases:
 * - Invalid IDs are rejected by the normal API guards.
 * Side effects:
 * - Returns a URL without a network request.
 */
export const assessmentComparisonApiHref = (baseId: string, targetId: string) =>
  "/api/assessments/" +
  encodeURIComponent(baseId) +
  "/comparison/" +
  encodeURIComponent(targetId);

/**
 * Business purpose: Link a reassessment to its comparison workspace.
 * Business rules:
 * - The first ID names the previous assessment.
 * Execution flow:
 * 1. Assemble the workspace route with both encoded IDs.
 * Failure cases:
 * - The target page handles unavailable reports.
 * Side effects:
 * - Returns a URL without navigation.
 */
export const assessmentComparisonHref = (baseId: string, targetId: string) =>
  "/assessments/" +
  encodeURIComponent(baseId) +
  "/compare/" +
  encodeURIComponent(targetId);

/**
 * Business purpose: Address the download of the current comparison pair.
 * Business rules:
 * - Preserve the same pair order as the data read.
 * Execution flow:
 * 1. Append the export suffix to the pair API route.
 * Failure cases:
 * - Upstream enforces authorization and report availability.
 * Side effects:
 * - Returns a URL without starting a download.
 */
export const assessmentComparisonExportHref = (
  baseId: string,
  targetId: string,
) => assessmentComparisonApiHref(baseId, targetId) + "/export";
