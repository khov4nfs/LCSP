import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  type DecisionTechnicalManifest,
} from "@lcsp/contracts/assessment-domain";
import { buildDecisionTechnicalManifest } from "../../domain/decision-technical-manifest.js";

@Injectable()
export class DecisionTechnicalManifestLoader {
  /**
   * Business purpose: Give reassessment impact analysis the technical footprint of each current decision of a base
   * assessment, derived from the evidence and facts the decision already depends on.
   * Business rules:
   * - Only ACCEPTED decisions of the given base assessment are considered; superseded or invalidated decisions never
   *   describe the current footprint.
   * - A decision's footprint is the evidence rows it depends on (including any that were later invalidated, which marks
   *   the manifest incomplete) and its accepted fact dependencies.
   * - Repository pins are those of the base assessment, so every manifest records the commits it was proven against.
   * - The caller has already authorized the base assessment for the owner; this loader never widens that scope.
   * Execution flow:
   * 1. Return an empty map when no decision ids are requested.
   * 2. Read the ACCEPTED decisions with their evidence and fact dependencies, and the base assessment repository pins.
   * 3. Build one manifest per decision and key it by assessment rule id.
   * Failure cases:
   * - A requested decision that is missing or not ACCEPTED is absent from the result; the caller treats absence as
   *   unknown and falls back to full execution for that rule.
   * - Malformed evidence payloads do not throw; they yield manifestIncomplete=true on that manifest.
   * Side effects:
   * - Read-only database queries; no persistence, auditing or notifications.
   */
  async loadForDecisions(
    db: Prisma.TransactionClient,
    baseAssessmentId: string,
    decisionIds: string[],
  ): Promise<Map<string, DecisionTechnicalManifest>> {
    const manifests = new Map<string, DecisionTechnicalManifest>();
    if (decisionIds.length === 0) return manifests;
    const [decisions, repositories] = await Promise.all([
      db.assessmentRuleDecision.findMany({
        where: {
          assessmentId: baseAssessmentId,
          decisionId: { in: decisionIds },
          state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        },
        select: {
          decisionId: true,
          assessmentRuleId: true,
          evidenceDependencies: { select: { evidence: true } },
          factDependencies: { select: { factId: true } },
        },
      }),
      db.assessmentCaseRepository.findMany({
        where: { assessmentId: baseAssessmentId },
        select: { repositoryKey: true, repositoryCommit: true },
      }),
    ]);
    const pins = Object.fromEntries(
      repositories.map((row) => [row.repositoryKey, row.repositoryCommit]),
    );
    for (const decision of decisions) {
      manifests.set(
        decision.assessmentRuleId,
        buildDecisionTechnicalManifest({
          assessmentRuleId: decision.assessmentRuleId,
          decisionId: decision.decisionId,
          pins,
          evidence: decision.evidenceDependencies.map(({ evidence }) => ({
            evidenceId: evidence.evidenceId,
            type: evidence.type,
            state: evidence.state,
            repositoryKey: evidence.repositoryKey,
            repositoryCommit: evidence.repositoryCommit,
            contentSha256: evidence.contentSha256,
            payload: evidence.payload,
          })),
          factIds: decision.factDependencies.map(({ factId }) => factId),
        }),
      );
    }
    return manifests;
  }
}
