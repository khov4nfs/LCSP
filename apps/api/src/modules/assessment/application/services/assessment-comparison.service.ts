import { HttpStatus, Injectable } from "@nestjs/common";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  ASSESSMENT_COMPARISON_SCHEMA_VERSION,
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_LINEAGE_VERIFICATION_STATES,
  assessmentComparisonSchema,
  type AssessmentComparison,
} from "@lcsp/contracts/assessment-domain";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { AssessmentRuleLineageService } from "../../../compliance-rule-set/application/services/assessment-rule-lineage.service.js";
import { attributeChanges } from "../../domain/assessment-comparison/change-attribution.js";
import {
  computeComparisonDigest,
  computeLineageDigest,
} from "../../domain/assessment-comparison/comparison-digest.js";
import {
  compareMatchedRules,
  computeScopeDifference,
  summarizeComparison,
} from "../../domain/assessment-comparison/rule-comparison.js";
import { matchRules } from "../../domain/assessment-comparison/rule-matching.js";
import type { ComparisonSnapshot } from "../../domain/assessment-comparison/types.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { AssessmentComparisonSnapshotLoader } from "../../infrastructure/persistence/assessment-comparison-snapshot.loader.js";

export interface CompareAssessmentsInput {
  baseAssessmentId: string;
  targetAssessmentId: string;
  ownerId: string;
  correlationId: string;
}

/**
 * Business purpose: Pin one side of a comparison to its source report and count the evaluated scope.
 * Business rules:
 * - Return report metadata and a scope count. Raw rule and fact inputs remain internal.
 * Execution flow:
 * 1. Project public pins.
 * 2. Count in-scope rules.
 * Failure cases:
 * - None. The comparison contract validates the projection before release.
 * Side effects:
 * - Pure projection.
 */
function comparisonSide(
  snapshot: ComparisonSnapshot,
): AssessmentComparison["base"] {
  return {
    assessmentId: snapshot.assessmentId,
    name: snapshot.name,
    createdAt: snapshot.createdAt,
    snapshotSource: snapshot.snapshotSource,
    reportArtifactId: snapshot.reportArtifactId,
    reportDigest: snapshot.reportDigest,
    ruleSetVersionId: snapshot.ruleSetVersionId,
    ruleSetVersion: snapshot.ruleSetVersion,
    ruleSetDigest: snapshot.ruleSetDigest,
    legalSourceVersionId: snapshot.legalSourceVersionId,
    repositoryCommit: snapshot.repositoryCommit,
    repositorySetDigest: snapshot.repositorySetDigest,
    scopeMode: snapshot.scopeMode,
    scopeRuleCount: snapshot.rules.filter((rule) => rule.inScope).length,
  };
}

@Injectable()
export class AssessmentComparisonService {
  constructor(
    private readonly snapshots: AssessmentComparisonSnapshotLoader,
    private readonly lineage: AssessmentRuleLineageService,
  ) {}

  /**
   * Business purpose: Retrieve the detail behind a provisional rule verdict.
   * Business rules:
   * - Use the exact decision pin and require access to its assessment.
   * Execution flow:
   * 1. Pass the owner and selected pin to the comparison snapshot loader.
   * Failure cases:
   * - The loader rejects inaccessible and stale pins.
   * Side effects:
   * - Reads the selected comparison decision without modifying its assessment.
   */
  getDecisionDetail(input: {
    assessmentId: string;
    decisionId: string;
    ownerId: string;
    correlationId: string;
  }) {
    return this.snapshots.loadDecisionDetail(input);
  }

  /**
   * Business purpose: Show an owner verdict changes and their comparison limits across two published reports.
   * Business rules:
   * - The IDs are distinct and both owned. Only verified rule lineage can establish a new one-to-one pair.
   * Execution flow:
   * 1. Prove pair ownership.
   * 2. Load both report snapshots.
   * 3. Match rules and compute scope, transitions and candidate factors.
   * 4. Validate the digest-pinned result.
   * Failure cases:
   * - Same ID returns 400, unowned/missing ID returns 404 and unavailable reports return 409.
   * Side effects:
   * - May materialize the ordered rule-set lineage. Final reports are read-only.
   */
  async compare(input: CompareAssessmentsInput): Promise<AssessmentComparison> {
    const { baseAssessmentId, targetAssessmentId, ownerId, correlationId } =
      input;
    if (baseAssessmentId === targetAssessmentId) {
      throw problemException(
        ASSESSMENT_COMPARISON_ERROR_CODES.SAME_ASSESSMENT,
        correlationId,
        { status: HttpStatus.BAD_REQUEST },
      );
    }
    await this.snapshots.assertOwnedPair(
      [baseAssessmentId, targetAssessmentId],
      ownerId,
      correlationId,
    );
    const [base, target] = await Promise.all([
      this.snapshots.load({
        assessmentId: baseAssessmentId,
        ownerId,
        correlationId,
      }),
      this.snapshots.load({
        assessmentId: targetAssessmentId,
        ownerId,
        correlationId,
      }),
    ]);
    const sameRuleSet = base.ruleSetVersionId === target.ruleSetVersionId;
    const edges = sameRuleSet
      ? []
      : await this.lineage.ensure(
          base.ruleSetVersionId,
          target.ruleSetVersionId,
        );
    const matches = matchRules({
      base: base.rules,
      target: target.rules,
      edges,
    });
    const rules = compareMatchedRules(matches);
    const lineageDigest = computeLineageDigest(edges);
    return assessmentComparisonSchema.parse({
      schemaVersion: ASSESSMENT_COMPARISON_SCHEMA_VERSION,
      // Mark comparison provisional whenever either side lacks a published FINAL_REPORT.
      isProvisional:
        base.snapshotSource !== COMPARISON_SNAPSHOT_SOURCES.FINAL_REPORT ||
        target.snapshotSource !== COMPARISON_SNAPSHOT_SOURCES.FINAL_REPORT,
      base: comparisonSide(base),
      target: comparisonSide(target),
      scope: computeScopeDifference(
        matches,
        base.scopeMode,
        target.scopeMode,
        sameRuleSet,
      ),
      summary: summarizeComparison(rules),
      attribution: attributeChanges(base.attribution, target.attribution),
      lineage: {
        digest: lineageDigest,
        pendingReviewCount: edges.filter(
          (edge) =>
            edge.verificationState ===
            RULE_LINEAGE_VERIFICATION_STATES.PENDING_ADMIN_REVIEW,
        ).length,
      },
      rules,
      comparisonDigest: computeComparisonDigest({
        baseReportDigest: base.snapshotDigest,
        targetReportDigest: target.snapshotDigest,
        lineageDigest,
      }),
    });
  }

  /**
   * Business purpose: Give the customer a downloadable, verifiable copy of the current comparison.
   * Business rules:
   * - Export uses the same authorization and data contract as the screen.
   * Execution flow:
   * 1. Compute the authorized comparison.
   * 2. Canonicalize to JSON.
   * 3. Hash the exact UTF-8 bytes.
   * Failure cases:
   * - Propagates comparison problems and issues no partial download.
   * Side effects:
   * - Generates bytes in memory and inherits the comparison lineage initialization.
   */
  async exportComparison(input: CompareAssessmentsInput) {
    const result = await this.compare(input);
    const json = canonicalJson(result);
    return {
      filename:
        [
          "assessment-comparison",
          result.base.assessmentId,
          result.target.assessmentId,
        ].join("-") + ".json",
      content: Buffer.from(json, "utf8"),
      contentSha256: sha256Hex(json),
    };
  }
}
