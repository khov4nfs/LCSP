import type {
  AssessmentSummary,
  AssessmentVersionGroup,
} from "../types/workspace.types";

// Legacy marker kept for older rows; new reassessments use ` - v<N>`.
const REASSESSMENT_NAME_SUFFIX = " (reassessment)";
const VERSION_SUFFIX_PATTERN = /\s+-\s+v\d+$/iu;

/**
 * Business purpose: Show one assessment with its reassessment versions nested beneath it.
 * Business rules:
 * - Versions group by `root_assessment_id`; rows without lineage are standalone version-1 groups.
 * - Group order follows the first appearance in the (already sorted) input so the user's sort
 *   and filter choices still decide which assessment is first.
 * - Versions sort ascending by version number; the newest loaded version is the group's `latest`.
 * Execution flow:
 * 1. Bucket rows by root id, preserving first-seen order.
 * 2. Sort each bucket by version number (ties by created_at).
 * 3. Title the group from the root row, else the earliest loaded version without the marker.
 * Failure cases:
 * - A root missing from the loaded page (pagination/deletion) still renders its loaded versions.
 * Side effects:
 * - Pure; no persistence or state mutation.
 */
export function groupAssessmentVersions(
  assessments: AssessmentSummary[],
): AssessmentVersionGroup[] {
  const buckets = new Map<string, AssessmentSummary[]>();
  for (const assessment of assessments) {
    const rootId = assessment.root_assessment_id ?? assessment.id;
    buckets.set(rootId, [...(buckets.get(rootId) ?? []), assessment]);
  }

  return [...buckets.entries()].map(([rootId, members]) => {
    const versions = [...members].sort(
      (left, right) =>
        (left.version_number ?? 1) - (right.version_number ?? 1) ||
        left.created_at.localeCompare(right.created_at),
    );
    const root = versions.find((version) => version.id === rootId);
    const earliest = versions[0] as AssessmentSummary;
    return {
      rootId,
      title: stripReassessmentSuffix((root ?? earliest).name),
      versions,
      latest: versions[versions.length - 1] as AssessmentSummary,
    };
  });
}

/**
 * Business purpose: Remove trailing reassessment or version markers so version names collapse to the original assessment title.
 * Business rules:
 * - Strips repeated ` (reassessment)` and ` - v<N>` suffixes from the end of the trimmed name without altering inner text.
 * Execution flow:
 * 1. Trim the input string.
 * 2. Loop while the string ends with a legacy reassessment suffix or `- v<N>` and slice it off.
 * Failure cases:
 * - None; strings without the suffix are returned trimmed.
 * Side effects:
 * - Pure string helper; no persistence or state mutation.
 */
export function stripReassessmentSuffix(name: string): string {
  let result = name.trim();
  while (
    result.endsWith(REASSESSMENT_NAME_SUFFIX) ||
    VERSION_SUFFIX_PATTERN.test(result)
  ) {
    result = result.endsWith(REASSESSMENT_NAME_SUFFIX)
      ? result.slice(0, -REASSESSMENT_NAME_SUFFIX.length).trimEnd()
      : result.replace(VERSION_SUFFIX_PATTERN, "").trimEnd();
  }
  return result;
}
