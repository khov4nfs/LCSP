// rule-set-fingerprints.ts
import { ArtifactLifecycleState, type Prisma } from "@prisma/client";
// Use the SAME canonicalJson/sha256Hex import the activation service uses for `contentDigest`
// (see compliance-rule-set-activation.service.ts lines ~40-50) so digests are identical.
import {
  canonicalJson,
  sha256Hex,
} from "../../domain/compliance-rule-set-integrity.validator.js";
import type { RuleFingerprint } from "../../domain/rule-set-diff.js";
import { declaredMainGroup } from "../../domain/rule-group-memberships.js";

/**
 * Business purpose: Fingerprint the Assessment Rules of a candidate publication the same way activation will store them, so a preview matches the published result.
 *
 * Business rules:
 * - contentDigest is the SHA-256 of the canonical JSON of the whole authored rule, identical to `AssessmentRule.contentDigest`.
 * - Only known main groups are carried forward alongside the digest and concept.
 *
 * Execution flow:
 * 1. Hash each rule; keep its identifier, concept and declared group for display.
 *
 * Failure cases:
 * - None; pure transformation of already validated packet rules.
 *
 * Side effects:
 * - Pure; no persistence access.
 */
export function packetRuleFingerprints<
  R extends { assessmentRuleId: string; concept: string },
>(rules: readonly R[]): RuleFingerprint[] {
  return rules.map((rule) => ({
    assessmentRuleId: rule.assessmentRuleId,
    concept: rule.concept,
    contentDigest: sha256Hex(canonicalJson(rule)),
    // Use the same group validation for candidate packets and persisted rule contracts.
    mainGroup: declaredMainGroup(rule) ?? undefined,
  }));
}

/**
 * Business purpose: Read the persisted Assessment Rule identities and digests of one stored Rule Set for comparison.
 *
 * Business rules:
 * - Only the rule set named is read; lifecycle state does not matter because history stays comparable.
 * - The rule's original contract supplies its group, including rules that only exist in history.
 *
 * Execution flow:
 * 1. Select identifier, digest, concept and the stored contract for every rule of the Rule Set.
 * 2. Project the declared taxonomy group; omit it for ungrouped legacy rules.
 *
 * Failure cases:
 * - Persistence errors propagate; an unknown Rule Set yields an empty list (callers check existence first).
 *
 * Side effects:
 * - Read-only query.
 */
export async function loadRuleSetFingerprints(
  tx: Prisma.TransactionClient,
  ruleSetVersionId: string,
): Promise<RuleFingerprint[]> {
  const rows = await tx.assessmentRule.findMany({
    where: { ruleSetVersionId },
    select: {
      assessmentRuleId: true,
      contentDigest: true,
      concept: true,
      contract: true,
    },
  });
  // Keep the stored identifier and digest untouched while projecting the historical group.
  return rows.map(({ contract, ...rule }) => ({
    ...rule,
    mainGroup: declaredMainGroup(contract) ?? undefined,
  }));
}

/**
 * Business purpose: Find the single ACTIVE Rule Set and its rules so a publication can be compared with what customers use today.
 *
 * Business rules:
 * - At most one Rule Set is ACTIVE (partial unique index); none means a first publication.
 *
 * Execution flow:
 * 1. Locate the ACTIVE version. 2. Load its rule fingerprints.
 *
 * Failure cases:
 * - Returns null when nothing is ACTIVE; persistence errors propagate.
 *
 * Side effects:
 * - Read-only queries.
 */
export async function loadActiveRuleSet(tx: Prisma.TransactionClient) {
  const active = await tx.complianceRuleSetVersion.findFirst({
    where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
    select: { id: true },
  });
  if (!active) return null;
  return {
    ruleSetVersionId: active.id,
    rules: await loadRuleSetFingerprints(tx, active.id),
  };
}
