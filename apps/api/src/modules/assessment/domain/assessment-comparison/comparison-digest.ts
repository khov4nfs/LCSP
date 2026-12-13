import { ASSESSMENT_COMPARISON_SCHEMA_VERSION } from "@lcsp/contracts/assessment-domain";
import { canonicalJson, sha256Hex } from "../domain-ids.js";
import type { LineageEdge } from "./types.js";

export const COMPARISON_ENGINE_VERSION = "1" as const;

/**
 * Business purpose: Pin the ordered report pair and its reviewed lineage to a verifiable comparison identity.
 * Business rules:
 * - Both report hashes come from the original artifacts. Schema and engine changes produce a distinct digest.
 * Execution flow:
 * 1. Canonicalize the report and lineage pins with both versions.
 * 2. Hash the canonical bytes.
 * Failure cases:
 * - Report digests are validated by the comparison contract before the result is returned.
 * Side effects:
 * - Pure derivation without persistence.
 */
export function computeComparisonDigest(input: {
  baseReportDigest: string;
  targetReportDigest: string;
  lineageDigest: string;
}): string {
  return sha256Hex(
    canonicalJson({
      schemaVersion: ASSESSMENT_COMPARISON_SCHEMA_VERSION,
      engineVersion: COMPARISON_ENGINE_VERSION,
      ...input,
    }),
  );
}

/**
 * Business purpose: Detect changes to the rule links or their verification decisions.
 * Business rules:
 * - Storage order and administrative metadata do not change the lineage identity.
 * Execution flow:
 * 1. Canonicalize effective edge fields and sort them in a locale-independent order.
 * 2. Hash the ordered collection.
 * Failure cases:
 * - A same-version pair uses the digest of an empty collection.
 * Side effects:
 * - Pure derivation without persistence.
 */
export function computeLineageDigest(edges: readonly LineageEdge[]): string {
  const sorted = edges
    .map(
      ({
        sourceRuleId,
        targetRuleId,
        groupId,
        relationship,
        verificationState,
      }) =>
        canonicalJson({
          sourceRuleId,
          targetRuleId,
          groupId,
          relationship,
          verificationState,
        }),
    )
    .sort();
  return sha256Hex(canonicalJson(sorted));
}
