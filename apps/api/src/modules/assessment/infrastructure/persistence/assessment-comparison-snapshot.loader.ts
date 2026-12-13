import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { effectiveRuntimeModelSchema } from "@lcsp/contracts/billing";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  RULE_COMPARISON_VERDICTS,
} from "@lcsp/contracts/assessment-domain";
import { ArtifactLifecycleState, AssessmentArtifactKind } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { redactAssessmentPublicValue } from "../../../../platform/text/assessment-public-redaction.js";
import { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import type { ComparisonSnapshot } from "../../domain/assessment-comparison/types.js";
import { AssessmentReportLoader } from "./assessment-report.loader.js";

const UNKNOWN_SCOPE = "UNKNOWN";

@Injectable()
export class AssessmentComparisonSnapshotLoader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: AssessmentReportLoader,
    private readonly rules: RuleSetRuleInputsLoader,
  ) {}

  /**
   * Business purpose: Establish access to both assessments before either report's availability is evaluated.
   * Business rules:
   * - The pair must belong to the same authenticated owner. Missing and foreign assessments have the same outcome.
   * Execution flow:
   * 1. Count owner-scoped rows for the two distinct IDs.
   * 2. Reject an incomplete pair.
   * Failure cases:
   * - Missing/foreign ID returns 404.
   * Side effects:
   * - Read-only.
   */
  async assertOwnedPair(
    ids: readonly string[],
    ownerId: string,
    correlationId: string,
  ): Promise<void> {
    const count = await this.prisma.assessment.count({
      where: { id: { in: [...ids] }, ownerId },
    });
    if (count !== ids.length) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
  }

  /**
   * Business purpose: Load verdicts, scope and candidate change factors for one authorized final report.
   * Business rules:
   * - Only an owner may load an ACTIVE final report. Missing verdicts are NOT_RUN. Pins use the original artifact digest.
   * Execution flow:
   * 1. Verify ownership and report availability.
   * 2. Read the report through its integrity gate.
   * 3. Load rule, scope and telemetry inputs.
   * 4. Assemble the snapshot.
   * Failure cases:
   * - 404 for missing/foreign assessments, 409 for unavailable reports. Capability and dependency failures propagate.
   * Side effects:
   * - Reads database and artifact storage. Assessment and report contents remain immutable.
   */
  async load(input: {
    assessmentId: string;
    ownerId: string;
    correlationId: string;
  }): Promise<ComparisonSnapshot> {
    const { assessmentId, ownerId, correlationId } = input;
    const assessment = await this.prisma.assessment.findFirst({
      where: { id: assessmentId, ownerId },
      select: { id: true, name: true, createdAt: true },
    });
    if (!assessment) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    const unavailable = () =>
      problemException(
        ASSESSMENT_COMPARISON_ERROR_CODES.REPORT_UNAVAILABLE,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    const artifact = await this.prisma.assessmentArtifact.findFirst({
      where: {
        assessmentId,
        kind: AssessmentArtifactKind.FINAL_REPORT,
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        assessmentCase: { assessment: { ownerId } },
      },
      select: {
        artifactId: true,
        repositorySetDigest: true,
        activatedAt: true,
        createdAt: true,
      },
    });
    if (!artifact) throw unavailable();

    const loaded = await this.reports
      .load({
        assessmentId,
        artifactId: artifact.artifactId,
        sessionUserId: ownerId,
        subjectRole: AUTH_USER_ROLES.customer,
        correlationId,
        includeComparisonSource: true,
      })
      .catch((error: unknown) => {
        if (
          error instanceof HttpException &&
          error.getStatus() === Number(HttpStatus.CONFLICT)
        )
          throw unavailable();
        throw error;
      });
    if (!loaded.comparisonReport) throw unavailable();
    const { verdicts, businessFactsDigest, ...pins } = loaded.comparisonReport;
    const publishedAt = artifact.activatedAt ?? artifact.createdAt;

    // Bound telemetry and audit metadata to issuance so later activity cannot change historical inputs.
    const [rules, coverage, audit, receipts, runtime] = await Promise.all([
      this.rules.load(pins.ruleSetVersionId),
      this.prisma.assessmentDecisionCoverage.findMany({
        where: { assessmentId, assessmentCase: { assessment: { ownerId } } },
        select: { assessmentRuleId: true },
      }),
      this.prisma.assessmentRuleAuditRequest.findFirst({
        where: {
          assessmentId,
          ruleSetVersionId: pins.ruleSetVersionId,
          requestedAt: { lte: publishedAt },
          assessmentCase: { assessment: { ownerId } },
        },
        orderBy: { requestRevision: "desc" },
        select: {
          scopeMode: true,
          rules: { select: { assessmentRuleId: true } },
        },
      }),
      this.prisma.modelUsageReceipt.findMany({
        where: {
          assessmentId,
          createdAt: { lte: publishedAt },
          assessment: { ownerId },
        },
        select: { provider: true, model: true, effectiveRuntimeModel: true },
        distinct: ["provider", "model", "effectiveRuntimeModel"],
      }),
      this.prisma.assessmentRuntime.findFirst({
        where: { assessmentId, assessment: { ownerId } },
        select: { rootAgentVersion: true },
      }),
    ]);
    const inScope = new Set([
      ...(audit?.rules ?? coverage).map((row) => row.assessmentRuleId),
      ...verdicts.keys(),
    ]);
    const models = new Set<string>();
    for (const receipt of receipts) {
      const effective = effectiveRuntimeModelSchema.safeParse(
        receipt.effectiveRuntimeModel,
      );
      const identity = effective.success ? effective.data : receipt;
      if (identity.provider && identity.model)
        models.add(canonicalModelIdentity(identity.provider, identity.model));
    }
    return {
      assessmentId,
      name: redactAssessmentPublicValue(assessment.name),
      createdAt: assessment.createdAt.toISOString(),
      reportArtifactId: artifact.artifactId,
      reportDigest: loaded.sourceArtifactSha256,
      ...pins,
      repositorySetDigest: artifact.repositorySetDigest,
      scopeMode: audit?.scopeMode ?? UNKNOWN_SCOPE,
      attribution: {
        repositoryPin: artifact.repositorySetDigest ?? pins.repositoryCommit,
        legalSourceVersionId: pins.legalSourceVersionId,
        ruleSetVersionId: pins.ruleSetVersionId,
        ruleSetDigest: pins.ruleSetDigest,
        businessFactsDigest,
        models: models.size ? [...models].sort() : null,
        rootAgentVersion: runtime?.rootAgentVersion ?? null,
      },
      rules: rules.map((rule) => ({
        ...rule,
        concept: redactAssessmentPublicValue(rule.concept),
        inScope: inScope.has(rule.assessmentRuleId),
        verdict:
          verdicts.get(rule.assessmentRuleId) ??
          RULE_COMPARISON_VERDICTS.NOT_RUN,
      })),
    };
  }
}

// Encode provider and model independently to avoid ambiguity when either contains a slash.
const canonicalModelIdentity = (provider: string, model: string) =>
  [encodeURIComponent(provider), encodeURIComponent(model)].join("/");
