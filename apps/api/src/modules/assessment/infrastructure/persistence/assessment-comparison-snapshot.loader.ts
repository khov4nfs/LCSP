import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import {
  ASSESSMENT_ERROR_CODES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { effectiveRuntimeModelSchema } from "@lcsp/contracts/billing";
import { assessmentRuleCriterionSchema } from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  ASSESSMENT_EVIDENCE_TYPES,
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_COMPARISON_VERDICTS,
  comparisonDecisionDetailSchema,
  formatRepositoryDocumentSafeLocator,
  repositoryDocumentEvidencePayloadSchema,
  repositorySourceEvidenceRequestSchema,
  type RuleComparisonVerdict,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState,
  AssessmentArtifactKind,
  AssessmentDecisionRecordState,
  AssessmentRecordState,
  RuleDecisionApplicability,
  RuleDecisionComplianceOutcome,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { redactAssessmentPublicValue } from "../../../../platform/text/assessment-public-redaction.js";
import { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import type { ComparisonSnapshot } from "../../domain/assessment-comparison/types.js";
import { AssessmentReportLoader } from "./assessment-report.loader.js";

const UNKNOWN_SCOPE = "UNKNOWN";

// Both direct and fact-linked evidence use the same allowlisted locator projection.
const comparisonEvidenceSelect = {
  evidenceId: true,
  type: true,
  state: true,
  repositoryCommit: true,
  contentSha256: true,
  payload: true,
  repositoryPin: { select: { repositoryFullName: true } },
} as const;

@Injectable()
export class AssessmentComparisonSnapshotLoader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: AssessmentReportLoader,
    private readonly rules: RuleSetRuleInputsLoader,
  ) {}

  /**
   * Business purpose: Let an owner inspect the accepted decision behind a provisional comparison row.
   * Business rules:
   * - Read the exact selected decision only while it remains current and accepted for the owner's assessment.
   * - Display the pinned rule's legal references and accepted evidence locations. Stored payloads remain private.
   * Execution flow:
   * 1. Scope the decision lookup by owner, assessment, decision pin and current coverage.
   * 2. Project the accepted rationale, findings, evidence locations and legal citations.
   * Failure cases:
   * - Missing, superseded or foreign pins return the same not-found problem. Invalid stored decisions are unavailable.
   * Side effects:
   * - Read-only database access. No final report is generated.
   */
  async loadDecisionDetail(input: {
    assessmentId: string;
    decisionId: string;
    ownerId: string;
    correlationId: string;
  }) {
    const { assessmentId, decisionId, ownerId, correlationId } = input;
    const record = await this.prisma.assessmentRuleDecision.findFirst({
      where: {
        assessmentId,
        decisionId,
        state: AssessmentDecisionRecordState.ACCEPTED,
        currentFor: { some: { assessmentId } },
        assessmentCase: { assessment: { ownerId } },
      },
      select: {
        assessmentRuleId: true,
        decision: true,
        assessmentRule: {
          select: {
            concept: true,
            legalIntent: true,
            applicabilityGuidance: true,
            criteria: true,
            legalRequirementLinks: {
              select: {
                legalRequirement: {
                  select: {
                    proposition: true,
                    provenance: { select: { documentId: true, locator: true } },
                  },
                },
              },
            },
          },
        },
        evidenceDependencies: {
          select: { evidence: { select: comparisonEvidenceSelect } },
        },
        factDependencies: {
          select: {
            fact: {
              select: {
                state: true,
                statement: true,
                evidenceLinks: {
                  select: { evidence: { select: comparisonEvidenceSelect } },
                },
              },
            },
          },
        },
      },
    });
    const decision = record && ruleDecisionSchema.safeParse(record.decision);
    if (!record || !decision?.success) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }

    const rule = record.assessmentRule;
    // The outcome and gap come from the recorded decision. The pinned rule supplies only the criterion label.
    const criteria = assessmentRuleCriterionSchema
      .array()
      .safeParse(rule.criteria);
    const criterionStatements = new Map(
      (criteria.success ? criteria.data : []).map(
        ({ criterionId, statement }) => [criterionId, statement],
      ),
    );
    const facts = record.factDependencies
      .map(({ fact }) => fact)
      .filter(({ state }) => state === AssessmentRecordState.ACCEPTED);
    const dependencies = [
      ...record.evidenceDependencies,
      ...facts.flatMap(({ evidenceLinks }) => evidenceLinks),
    ];
    const evidence = new Map(
      dependencies
        .filter(
          ({ evidence }) => evidence.state === AssessmentRecordState.ACCEPTED,
        )
        .map(({ evidence }) => [evidence.evidenceId, evidence] as const),
    );
    const citations = rule.legalRequirementLinks.flatMap(
      ({ legalRequirement }) => legalRequirement.provenance,
    );
    return comparisonDecisionDetailSchema.parse(
      redactAssessmentPublicValue({
        assessmentId,
        decisionId,
        assessmentRuleId: record.assessmentRuleId,
        concept: rule.concept,
        legalIntent: rule.legalIntent,
        applicabilityGuidance: rule.applicabilityGuidance,
        rationale: decision.data.rationale,
        requirements: rule.legalRequirementLinks.map(
          ({ legalRequirement }) => legalRequirement.proposition,
        ),
        findings: [...new Set(facts.map(({ statement }) => statement))],
        criteria: decision.data.criteria.map(
          ({ criterionId, outcome, rationale, gap }) => ({
            criterionId,
            statement: criterionStatements.get(criterionId) ?? "",
            outcome,
            rationale,
            missingInformation: gap?.missingInformation ?? null,
          }),
        ),
        applicabilityFindings: (decision.data.applicabilityBasis ?? []).map(
          ({ finding, rationale }) => ({
            finding,
            rationale,
          }),
        ),
        evidence: [...evidence.values()].map((item) => ({
          evidenceId: item.evidenceId,
          safeLocator: comparisonEvidenceLocator(item),
          repository: item.repositoryPin?.repositoryFullName ?? null,
        })),
        legalReferences: [
          ...new Map(
            citations.map((item) => [JSON.stringify(item), item]),
          ).values(),
        ],
      }),
    );
  }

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
    if (!artifact) {
      return this.loadLiveDecisionSnapshot({
        assessment,
        ownerId,
        unavailable,
      });
    }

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
    if (!loaded.comparisonReport) {
      return this.loadLiveDecisionSnapshot({
        assessment,
        ownerId,
        unavailable,
      });
    }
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
    const models = extractModels(receipts);
    return {
      assessmentId,
      name: redactAssessmentPublicValue(assessment.name),
      createdAt: assessment.createdAt.toISOString(),
      snapshotSource: COMPARISON_SNAPSHOT_SOURCES.FINAL_REPORT,
      reportArtifactId: artifact.artifactId,
      reportDigest: loaded.sourceArtifactSha256,
      snapshotDigest: loaded.sourceArtifactSha256,
      ...pins,
      repositorySetDigest: artifact.repositorySetDigest,
      scopeMode: audit?.scopeMode ?? UNKNOWN_SCOPE,
      attribution: {
        repositoryPin: artifact.repositorySetDigest ?? pins.repositoryCommit,
        legalSourceVersionId: pins.legalSourceVersionId,
        ruleSetVersionId: pins.ruleSetVersionId,
        ruleSetDigest: pins.ruleSetDigest,
        businessFactsDigest,
        models,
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

  /**
   * Business purpose: Build a provisional comparison snapshot from accepted rule decisions when no published FINAL_REPORT exists yet.
   * Business rules:
   * - Owner-scoped via AssessmentCase -> Assessment. Requires a pinned ruleSetVersionId on the case.
   * - Only ACCEPTED current decisions count as evaluated verdicts; pending/missing decisions map to NOT_RUN.
   * Execution flow:
   * 1. Load the owner-scoped AssessmentCase and its pinned rule set metadata.
   * 2. Load rule inputs, decision coverage with current decisions, latest audit request scope, model receipts, and runtime version.
   * 3. Translate Prisma decision enums to contract RULE_COMPARISON_VERDICTS and hash a deterministic snapshot digest.
   * Failure cases:
   * - Throws REPORT_UNAVAILABLE (409) when the assessment has not yet pinned a rule set case.
   * Side effects:
   * - Read-only database queries.
   */
  private async loadLiveDecisionSnapshot(input: {
    assessment: { id: string; name: string; createdAt: Date };
    ownerId: string;
    unavailable: () => HttpException;
  }): Promise<ComparisonSnapshot> {
    const { assessment, ownerId, unavailable } = input;
    const assessmentId = assessment.id;
    // Why: Even without a FINAL_REPORT, comparison needs the case's pinned rule set and repository commit
    // so both sides align on a well-defined rule set version and commit pin.
    const assessmentCase = await this.prisma.assessmentCase.findFirst({
      where: { assessmentId, assessment: { ownerId } },
      select: {
        ruleSetVersionId: true,
        repositoryCommit: true,
        repositorySetDigest: true,
        ruleSet: {
          select: {
            version: true,
            ruleSetDigest: true,
            legalSourceVersionId: true,
          },
        },
      },
    });
    if (
      !assessmentCase ||
      !assessmentCase.ruleSetVersionId ||
      !assessmentCase.ruleSet
    ) {
      throw unavailable();
    }
    const ruleSetVersionId = assessmentCase.ruleSetVersionId;
    const [rules, coverage, audit, receipts, runtime] = await Promise.all([
      this.rules.load(ruleSetVersionId),
      this.prisma.assessmentDecisionCoverage.findMany({
        where: { assessmentId, assessmentCase: { assessment: { ownerId } } },
        select: {
          assessmentRuleId: true,
          currentDecision: {
            select: {
              state: true,
              decisionId: true,
              applicability: true,
              compliance: true,
            },
          },
        },
      }),
      this.prisma.assessmentRuleAuditRequest.findFirst({
        where: {
          assessmentId,
          ruleSetVersionId,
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

    const verdicts = new Map<string, RuleComparisonVerdict>();
    const liveDecisionIds = new Map<string, string>();
    for (const row of coverage) {
      if (
        row.currentDecision?.state === AssessmentDecisionRecordState.ACCEPTED
      ) {
        // Bind detail to the same accepted decision that supplied this verdict.
        liveDecisionIds.set(
          row.assessmentRuleId,
          row.currentDecision.decisionId,
        );
        verdicts.set(
          row.assessmentRuleId,
          mapPrismaDecisionToVerdict(row.currentDecision),
        );
      }
    }
    const inScope = new Set([
      ...(audit?.rules ?? coverage).map((row) => row.assessmentRuleId),
      ...verdicts.keys(),
    ]);
    const repositoryCommit = assessmentCase.repositoryCommit ?? "";
    const snapshotDigest = sha256Hex(
      canonicalJson({
        assessmentId,
        ruleSetVersionId,
        repositoryCommit,
        // A same-verdict replacement may change the rationale and evidence behind the comparison.
        liveDecisions: [...liveDecisionIds.entries()].sort(([a], [b]) =>
          a.localeCompare(b),
        ),
        verdicts: [...verdicts.entries()].sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      }),
    );

    return {
      assessmentId,
      name: redactAssessmentPublicValue(assessment.name),
      createdAt: assessment.createdAt.toISOString(),
      snapshotSource: COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS,
      reportArtifactId: null,
      reportDigest: null,
      snapshotDigest,
      ruleSetVersionId,
      ruleSetVersion: assessmentCase.ruleSet.version,
      ruleSetDigest: assessmentCase.ruleSet.ruleSetDigest,
      legalSourceVersionId: assessmentCase.ruleSet.legalSourceVersionId,
      repositoryCommit,
      repositorySetDigest: assessmentCase.repositorySetDigest,
      scopeMode: audit?.scopeMode ?? UNKNOWN_SCOPE,
      attribution: {
        repositoryPin: assessmentCase.repositorySetDigest ?? repositoryCommit,
        legalSourceVersionId: assessmentCase.ruleSet.legalSourceVersionId,
        ruleSetVersionId,
        ruleSetDigest: assessmentCase.ruleSet.ruleSetDigest,
        businessFactsDigest: null,
        models: extractModels(receipts),
        rootAgentVersion: runtime?.rootAgentVersion ?? null,
      },
      rules: rules.map((rule) => ({
        ...rule,
        concept: redactAssessmentPublicValue(rule.concept),
        inScope: inScope.has(rule.assessmentRuleId),
        liveDecisionId: liveDecisionIds.get(rule.assessmentRuleId),
        verdict:
          verdicts.get(rule.assessmentRuleId) ??
          RULE_COMPARISON_VERDICTS.NOT_RUN,
      })),
    };
  }
}

/**
 * Business purpose: Display the source location of accepted evidence without exposing its stored contents.
 * Business rules:
 * - Only a validated repository source range or repository document can produce a source location.
 * Execution flow:
 * 1. Parse the stored document or reconstruct the source request using its persisted pins.
 * 2. Format the validated location.
 * Failure cases:
 * - Unsupported evidence or invalid locations return null.
 * Side effects:
 * - Pure formatting.
 */
function comparisonEvidenceLocator(evidence: {
  type: string;
  payload: unknown;
  repositoryCommit: string;
  contentSha256: string;
}) {
  if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
    const document = repositoryDocumentEvidencePayloadSchema.safeParse(
      evidence.payload,
    );
    return document.success
      ? formatRepositoryDocumentSafeLocator(document.data)
      : null;
  }
  if (
    evidence.type !== ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE ||
    !evidence.payload ||
    typeof evidence.payload !== "object"
  ) {
    return null;
  }
  const source = repositorySourceEvidenceRequestSchema.safeParse({
    ...evidence.payload,
    type: evidence.type,
    repositoryCommit: evidence.repositoryCommit,
    excerptSha256: evidence.contentSha256,
  });
  return source.success
    ? `${source.data.path}:${source.data.startLine}-${source.data.endLine}`
    : null;
}

// Translate Prisma persistence enums to canonical contract verdicts at the loader boundary.
function mapPrismaDecisionToVerdict(decision: {
  applicability: RuleDecisionApplicability;
  compliance: RuleDecisionComplianceOutcome | null;
}): RuleComparisonVerdict {
  if (decision.applicability === RuleDecisionApplicability.NOT_APPLICABLE) {
    return RULE_COMPARISON_VERDICTS.NOT_APPLICABLE;
  }
  switch (decision.compliance) {
    case RuleDecisionComplianceOutcome.COMPLIANT:
      return RULE_COMPARISON_VERDICTS.COMPLIANT;
    case RuleDecisionComplianceOutcome.NON_COMPLIANT:
      return RULE_COMPARISON_VERDICTS.NON_COMPLIANT;
    case RuleDecisionComplianceOutcome.INSUFFICIENT_EVIDENCE:
      return RULE_COMPARISON_VERDICTS.INSUFFICIENT_EVIDENCE;
    default:
      return RULE_COMPARISON_VERDICTS.NOT_RUN;
  }
}

function extractModels(
  receipts: readonly {
    provider: string | null;
    model: string | null;
    effectiveRuntimeModel: unknown;
  }[],
): string[] | null {
  const models = new Set<string>();
  for (const receipt of receipts) {
    const effective = effectiveRuntimeModelSchema.safeParse(
      receipt.effectiveRuntimeModel,
    );
    const identity = effective.success ? effective.data : receipt;
    if (identity.provider && identity.model) {
      models.add(canonicalModelIdentity(identity.provider, identity.model));
    }
  }
  return models.size ? [...models].sort() : null;
}

// Encode provider and model independently to avoid ambiguity when either contains a slash.
const canonicalModelIdentity = (provider: string, model: string) =>
  [encodeURIComponent(provider), encodeURIComponent(model)].join("/");
