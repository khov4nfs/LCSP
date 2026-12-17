import { Injectable } from "@nestjs/common";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  legalDependencyManifestSchema,
  REASSESSMENT_NEW_RULE_SCOPES as NewScope,
  REASSESSMENT_RULE_ACTIONS as Action,
  RULE_LINEAGE_RELATIONSHIPS as Relationship,
  RULE_LINEAGE_VERIFICATION_STATES as Verification,
  type LegalDependencyManifest,
  type LegalImpact,
  type ReassessmentNewRuleScope,
  type RuleCodeVerdict,
  type RuleLineageEntry,
} from "@lcsp/contracts/assessment-domain";
import { Prisma } from "@prisma/client";
import { AssessmentRuleLineageService } from "../../../compliance-rule-set/application/services/assessment-rule-lineage.service.js";
import { LegalChangeAnalyzerService } from "../../../compliance-rule-set/application/services/legal-change-analyzer.service.js";
import { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import {
  digestLegalDependency,
  EFFECT_POLICY_REVISION,
} from "../../../compliance-rule-set/domain/legal-dependency-manifest.js";
import {
  planReassessmentRules,
  projectReassessmentLaw,
} from "../../domain/reassessment-planner.js";
import { reassessmentLegalProjectionChanged } from "./reassessment-legal-problems.js";
import type { RuleIdentity } from "./reassessment-rule-mapper.js";

/** How a code change enters legal impact planning. */
export interface ReassessmentCodeInput {
  /** True when any repository's target commit differs from its base commit. */
  codeChanged: boolean;
  /**
   * Per-rule code verdicts by assessmentRuleId when code impact was analysed (SHADOW/ENFORCED); null keeps the
   * historical behaviour where changed code is only a bare reuse obstacle.
   */
  verdicts: ReadonlyMap<string, RuleCodeVerdict> | null;
}

interface DecisionLegalBinding extends RuleIdentity {
  decisionId: string;
  auditRequestId: string | null;
}

/**
 * Business purpose: Read the legal state under which a specific earlier decision was accepted.
 * Business rules:
 * - The authenticated owner and rule version bind the lookup. Agent decisions use their original audit item.
 *   Seeded decisions use the first audit that attached the decision. Later audits cannot backfill proof.
 * Execution flow:
 * 1. Read all candidate origin items in revision order.
 * 2. Match each decision to its origin.
 * 3. Validate the stored manifest against the item identity and its digest.
 * Failure cases:
 * - Historical or invalid origins are absent from the result and cannot authorize reuse.
 * Side effects:
 * - Reads only the base assessment's audit rows.
 */
export async function loadDecisionLegalManifests(
  db: Prisma.TransactionClient,
  input: {
    assessmentId: string;
    ownerId: string;
    decisions: readonly DecisionLegalBinding[];
  },
): Promise<Map<string, LegalDependencyManifest>> {
  const byDecision = new Map<string, LegalDependencyManifest>();
  if (input.decisions.length === 0) return byDecision;
  const auditIds = input.decisions.flatMap((decision) =>
    decision.auditRequestId ? [decision.auditRequestId] : [],
  );
  const reusedIds = input.decisions
    .filter((decision) => !decision.auditRequestId)
    .map((decision) => decision.decisionId);
  const items = await db.assessmentRuleAuditItem.findMany({
    where: {
      request: {
        assessmentId: input.assessmentId,
        assessmentCase: { assessment: { ownerId: input.ownerId } },
      },
      assessmentRuleId: {
        in: input.decisions.map((decision) => decision.assessmentRuleId),
      },
      OR: [
        { requestId: { in: auditIds } },
        { reusedDecisionId: { in: reusedIds } },
      ],
    },
    orderBy: { request: { requestRevision: "asc" } },
    select: {
      requestId: true,
      assessmentRuleId: true,
      assessmentRuleVersion: true,
      reusedDecisionId: true,
      legalDependencyDigest: true,
      legalDependencyManifest: true,
    },
  });
  const byAuditRule = new Map(
    items.map((item) => [`${item.requestId}:${item.assessmentRuleId}`, item]),
  );
  const firstReuse = new Map<string, (typeof items)[number]>();
  for (const item of items) {
    if (item.reusedDecisionId && !firstReuse.has(item.reusedDecisionId)) {
      firstReuse.set(item.reusedDecisionId, item);
    }
  }
  for (const decision of input.decisions) {
    const item = decision.auditRequestId
      ? byAuditRule.get(
          `${decision.auditRequestId}:${decision.assessmentRuleId}`,
        )
      : firstReuse.get(decision.decisionId);
    if (
      item?.assessmentRuleId === decision.assessmentRuleId &&
      item.assessmentRuleVersion === decision.assessmentRuleVersion
    ) {
      const manifest = readStoredManifest(item);
      if (manifest) byDecision.set(decision.decisionId, manifest);
    }
  }
  return byDecision;
}

/**
 * Business purpose: Admit only a well-formed legal proof stored for this audit item.
 * Business rules:
 * - Both the rule identity and the indexed digest must agree with the manifest payload.
 * Execution flow:
 * 1. Parse the recorded proof.
 * 2. Match its identity to the item.
 * Failure cases:
 * - Invalid, missing or mismatched proofs return null.
 * Side effects:
 * - Pure validation.
 */
function readStoredManifest(item: {
  assessmentRuleId: string;
  legalDependencyDigest: string | null;
  legalDependencyManifest: unknown;
}): LegalDependencyManifest | null {
  const parsed = legalDependencyManifestSchema.safeParse(
    item.legalDependencyManifest,
  );
  return parsed.success &&
    parsed.data.assessmentRuleId === item.assessmentRuleId &&
    parsed.data.dependencyDigest === item.legalDependencyDigest
    ? parsed.data
    : null;
}

/**
 * Business purpose: Select the governing lineage edge when multiple source rules point to one target.
 * Business rules:
 * - A pending contributor blocks the target. A live verified mapping takes priority over a rejected edge.
 * Execution flow:
 * 1. Look for pending review.
 * 2. Look for remaining live lineage.
 * 3. Fall back to the rejected edge.
 * Failure cases:
 * - Without an edge the caller cannot infer cross-version equivalence.
 * Side effects:
 * - Pure selection.
 */
function governingEdge(
  edges: readonly RuleLineageEntry[],
): RuleLineageEntry | null {
  return (
    edges.find(
      (edge) => edge.verificationState === Verification.PENDING_ADMIN_REVIEW,
    ) ??
    edges.find(
      (edge) => edge.verificationState !== Verification.ADMIN_REJECTED,
    ) ??
    edges[0] ??
    null
  );
}

type LineageProjectionEdge = Pick<
  RuleLineageEntry,
  "edgeKey" | "relationship" | "verificationState"
>;

/**
 * Business purpose: Fingerprint the lineage decisions that determined whether each target rule was executable.
 * Business rules:
 * - Only stable edges, relationships and verification states affect execution scope.
 * Execution flow:
 * 1. Sort the business edges.
 * 2. Hash their current review decisions.
 * Failure cases:
 * - A review decision that changes eligibility invalidates the preview.
 * Side effects:
 * - Pure calculation.
 */
function projectRuleLineage(edges: readonly LineageProjectionEdge[]): string {
  return digestLegalDependency(
    [...edges]
      .sort((a, b) => a.edgeKey.localeCompare(b.edgeKey, "en"))
      .map((edge) => [edge.edgeKey, edge.relationship, edge.verificationState]),
  );
}

/**
 * Business purpose: Keep the reviewed scope valid until reassessment creation or audit admission commits.
 * Business rules:
 * - Administrator decisions on the ordered rule-set pair are frozen while work is admitted.
 * Execution flow:
 * 1. Read and share-lock the stored lineage rows.
 * 2. Check that the review decisions still match the preview.
 * Failure cases:
 * - A changed lineage returns the same 409 as an amended effective projection.
 * Side effects:
 * - Acquires shared locks on the rule-set pair's lineage rows for the transaction.
 */
export async function assertReassessmentLineage(
  db: Prisma.TransactionClient,
  input: {
    baseRuleSetVersionId: string;
    targetRuleSetVersionId: string;
    digest: string;
    correlationId: string;
  },
): Promise<void> {
  const edges = await db.$queryRaw<LineageProjectionEdge[]>(Prisma.sql`
    SELECT "edgeKey", "relationship", "verificationState"
    FROM "AssessmentRuleLineage"
    WHERE "sourceRuleSetVersionId" = ${input.baseRuleSetVersionId}
      AND "targetRuleSetVersionId" = ${input.targetRuleSetVersionId}
    ORDER BY "edgeKey"
    FOR SHARE
  `);
  if (projectRuleLineage(edges) !== input.digest) {
    throw reassessmentLegalProjectionChanged(input.correlationId);
  }
}

@Injectable()
export class ReassessmentLegalImpactService {
  constructor(
    private readonly lineage: AssessmentRuleLineageService,
    private readonly manifests: LegalDependencyManifestService,
    private readonly analyzer: LegalChangeAnalyzerService,
  ) {}

  /**
   * Business purpose: Show legal impact, added obligations and blocked rules before creating a reassessment.
   * Business rules:
   * - Historical legal state comes from saved audit items. Reuse requires an exact rule identity, and excluded
   *   obligations are listed separately. Notification-only new rules never enter the executable scope.
   * - A code change either stays a bare reuse obstacle (no analysis) or, when per-rule code verdicts were computed,
   *   is merged into each rule's action so an impacted rule is re-investigated (D4).
   * Execution flow:
   * 1. Load the historical and target legal state and lineage.
   * 2. Classify rules, merging the code verdicts when present.
   * 3. Freeze the filtered executable scope and projection.
   * Failure cases:
   * - A target catalog with a missing projection aborts preview. Legacy base proofs are treated as unknown.
   * Side effects:
   * - Reads pinned catalog and audit state, and may materialize inferred rule lineage for the pair.
   */
  async compute(
    db: Prisma.TransactionClient,
    input: {
      baseAssessmentId: string;
      ownerId: string;
      baseRuleSetVersionId: string;
      targetRuleSetVersionId: string;
      selectedRules: readonly RuleIdentity[];
      targetCatalog: readonly RuleIdentity[];
      evaluatedAt: Date;
      newRuleScope: ReassessmentNewRuleScope;
      code: ReassessmentCodeInput;
    },
  ): Promise<{ legalImpact: LegalImpact; selectedRules: RuleIdentity[] }> {
    const [edges, target, baseCatalog, latest, coverage] = await Promise.all([
      this.lineage.ensure(
        input.baseRuleSetVersionId,
        input.targetRuleSetVersionId,
      ),
      this.manifests.build(db, {
        ruleSetVersionId: input.targetRuleSetVersionId,
        evaluatedAt: input.evaluatedAt,
      }),
      db.assessmentRule.findMany({
        where: { ruleSetVersionId: input.baseRuleSetVersionId },
        select: { assessmentRuleId: true, assessmentRuleVersion: true },
        orderBy: { assessmentRuleId: "asc" },
      }),
      db.assessmentRuleAuditRequest.findFirst({
        where: {
          assessmentId: input.baseAssessmentId,
          ruleSetVersionId: input.baseRuleSetVersionId,
          assessmentCase: { assessment: { ownerId: input.ownerId } },
        },
        orderBy: { requestRevision: "desc" },
        select: {
          rules: {
            select: {
              assessmentRuleId: true,
              legalDependencyDigest: true,
              legalDependencyManifest: true,
            },
          },
        },
      }),
      db.assessmentDecisionCoverage.findMany({
        where: {
          assessmentId: input.baseAssessmentId,
          ruleSetVersionId: input.baseRuleSetVersionId,
          assessmentCase: { assessment: { ownerId: input.ownerId } },
          currentDecision: {
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          },
        },
        select: {
          currentDecision: {
            select: {
              decisionId: true,
              auditRequestId: true,
              assessmentRuleId: true,
              assessmentRuleVersion: true,
            },
          },
        },
      }),
    ]);
    const decisions = coverage.flatMap((row) =>
      row.currentDecision ? [row.currentDecision] : [],
    );
    const historical = await loadDecisionLegalManifests(db, {
      assessmentId: input.baseAssessmentId,
      ownerId: input.ownerId,
      decisions,
    });
    const baseManifests = new Map<string, LegalDependencyManifest>();
    for (const item of latest?.rules ?? []) {
      const manifest = readStoredManifest(item);
      if (manifest) baseManifests.set(item.assessmentRuleId, manifest);
    }
    const decisionsByRule = new Map(
      decisions.map((decision) => [decision.assessmentRuleId, decision]),
    );
    for (const decision of decisions) {
      const origin = historical.get(decision.decisionId);
      if (origin) baseManifests.set(decision.assessmentRuleId, origin);
      else baseManifests.delete(decision.assessmentRuleId);
    }

    // The target catalog is immutable, but lineage review and effective wording can change between requests.
    const byTarget = new Map<string, RuleLineageEntry[]>();
    const removedIds = new Set<string>();
    for (const edge of edges) {
      if (edge.targetRuleId) {
        const group = byTarget.get(edge.targetRuleId) ?? [];
        group.push(edge);
        byTarget.set(edge.targetRuleId, group);
      }
      if (edge.relationship === Relationship.REMOVED && edge.sourceRuleId)
        removedIds.add(edge.sourceRuleId);
    }
    const baseIds = new Set(baseCatalog.map((rule) => rule.assessmentRuleId));
    const newIds = new Set<string>();
    const inputs = input.targetCatalog.map((rule) => {
      const id = rule.assessmentRuleId;
      const candidate = governingEdge(byTarget.get(id) ?? []);
      const isNew =
        candidate?.relationship === Relationship.NEW ||
        candidate?.verificationState === Verification.ADMIN_REJECTED ||
        (!candidate && !baseIds.has(id));
      if (isNew) newIds.add(id);
      const exact =
        input.baseRuleSetVersionId === input.targetRuleSetVersionId ||
        (candidate?.sourceRuleId === id &&
          (candidate.relationship === Relationship.UNCHANGED ||
            candidate.relationship === Relationship.MODIFIED));
      const decision = exact ? decisionsByRule.get(id) : undefined;
      const targetManifest = target.get(id);
      if (!targetManifest) throw new Error("Target rule has no legal manifest");
      return {
        assessmentRuleId: id,
        lineage:
          candidate ??
          (isNew
            ? {
                relationship: Relationship.NEW,
                verificationState: Verification.AUTO_VERIFIED,
              }
            : null),
        baseManifest: exact ? (baseManifests.get(id) ?? null) : null,
        baseDecisionId: decision?.decisionId ?? null,
        targetManifest,
        codeVerdict: input.code.verdicts?.get(id) ?? null,
      };
    });
    const rulePlan = planReassessmentRules({
      rules: inputs,
      removed: [...removedIds],
      codeImpact: input.code.codeChanged
        ? { analyzed: input.code.verdicts !== null }
        : null,
    });
    const blocked = new Set(
      rulePlan
        .filter((entry) => entry.action === Action.REQUIRES_REVIEW)
        .map((entry) => entry.assessmentRuleId),
    );
    const wanted = new Set(
      input.selectedRules.map((rule) => rule.assessmentRuleId),
    );
    const inScope = input.targetCatalog.filter((rule) =>
      newIds.has(rule.assessmentRuleId)
        ? input.newRuleScope === NewScope.INCLUDE
        : wanted.has(rule.assessmentRuleId),
    );
    const report = await this.analyzer.analyze(
      input.baseRuleSetVersionId,
      input.targetRuleSetVersionId,
      input.evaluatedAt,
      baseManifests,
      target,
      db,
    );
    return {
      selectedRules: inScope.filter(
        (rule) => !blocked.has(rule.assessmentRuleId),
      ),
      legalImpact: {
        legalProjectionDigest: projectReassessmentLaw(
          input.evaluatedAt,
          target,
        ),
        ...(input.baseRuleSetVersionId === input.targetRuleSetVersionId
          ? {}
          : {
              ruleLineageDigest: projectRuleLineage(edges),
            }),
        effectPolicyRevision: EFFECT_POLICY_REVISION,
        evaluatedAt: input.evaluatedAt.toISOString(),
        rulePlan,
        newRules: input.targetCatalog.filter((rule) =>
          newIds.has(rule.assessmentRuleId),
        ),
        removedRules: baseCatalog.filter((rule) =>
          removedIds.has(rule.assessmentRuleId),
        ),
        reviewRules: inScope.filter((rule) =>
          blocked.has(rule.assessmentRuleId),
        ),
        changes: report.changes,
        uncoveredNewProvisions: report.uncoveredNewProvisions,
      },
    };
  }

  /**
   * Business purpose: Reject a stale legal plan before it can create or start the reassessment.
   * Business rules:
   * - The frozen UTC day is authoritative. The legal-source lock fences concurrent relation review through
   *   creation, and repeat validation protects resumed starts.
   * Execution flow:
   * 1. Rebuild every target manifest.
   * 2. Compare the legal projection digest.
   * Failure cases:
   * - A changed projection requires a fresh preview (409).
   * Side effects:
   * - Reads and, in a write transaction, takes a shared lock on the legal version.
   */
  async assertCurrentProjection(
    db: Prisma.TransactionClient,
    input: {
      targetRuleSetVersionId: string;
      legalEvaluationDate: string;
      legalProjectionDigest: string;
      correlationId: string;
    },
  ): Promise<void> {
    const evaluatedAt = new Date(`${input.legalEvaluationDate}T00:00:00.000Z`);
    const target = await this.manifests.build(db, {
      ruleSetVersionId: input.targetRuleSetVersionId,
      evaluatedAt,
      lockLegalProjection: true,
    });
    if (
      projectReassessmentLaw(evaluatedAt, target) !==
      input.legalProjectionDigest
    ) {
      throw reassessmentLegalProjectionChanged(input.correlationId);
    }
  }
}
