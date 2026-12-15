import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "@jest/globals";
import {
  AssessmentRuleAuditScopeMode,
  LegalDocumentNodeType,
  LegalEffectStatus,
  LegalRelationGranularity,
  LegalRelationKind,
  LegalRelationReviewState,
  LegalRequirementCoverageState,
  LegalSourceLifecycleStatus,
  type Prisma,
} from "@prisma/client";
import { LEGAL_DEPENDENCY_COMPLETENESS } from "@lcsp/contracts/assessment-domain";
import { LEGAL_EFFECTIVE_PROVISION_ISSUES } from "@lcsp/contracts/legal-source";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { loadDecisionLegalManifests } from "../../../assessment/application/services/reassessment-legal-impact.service.js";
import { LegalEffectiveProvisionService } from "../../../legal-source/application/services/legal-effective-provision.service.js";
import { LegalRelationEffectsService } from "../../../legal-source/application/services/legal-relation-effects.service.js";
import { LegalDependencyManifestService } from "./legal-dependency-manifest.service.js";

const database = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
const safeTarget =
  database.hostname === "127.0.0.1" &&
  database.username === "postgres" &&
  database.port === "55435" &&
  database.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  database.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_test(?:_[a-z0-9_]+)?$/u.test(database.pathname);

const day = (isoDate: string) => new Date(`${isoDate}T00:00:00.000Z`);
const content = "Cơ quan xử lý hồ sơ trong 30 ngày.";
const amendment = 'Thay cụm từ "30 ngày" bằng cụm từ "60 ngày" tại Điều 1';
const ruleId = "processing-time";
const ruleVersion = "v1";
const matchKey = "amend-processing-time";
const rollback = new Error(
  "fixture completed successfully; roll back the disposable test transaction",
);

async function seedLaw(tx: Prisma.TransactionClient) {
  const version = await tx.legalSourceVersion.create({
    data: {
      version: `legal-projection-${randomUUID()}`,
      status: LegalSourceLifecycleStatus.SUPERSEDED,
      sourceManifest: {},
    },
  });
  const legalSourceVersionId = version.id;
  const originalDocument = await tx.legalSourceDocument.create({
    data: {
      legalSourceVersionId,
      documentId: "base-document",
      title: "Original law",
      sourceUrl: "https://legal.example/base",
      sourceSha256: "original-source",
      effectiveDate: day("2026-01-01"),
      sourceEffectStatus: "effective",
    },
  });
  await tx.legalSourceDocument.create({
    data: {
      legalSourceVersionId,
      documentId: "acting-document",
      title: "Amending law",
      sourceUrl: "https://legal.example/amendment",
      sourceSha256: "amendment-source",
      effectiveDate: day("2026-12-14"),
      sourceEffectStatus: "effective",
    },
  });
  const chunkId = randomUUID();
  await tx.legalDocumentChunk.create({
    data: {
      id: chunkId,
      legalSourceVersionId,
      legalSourceDocumentId: originalDocument.id,
      documentId: originalDocument.documentId,
      locator: "art-1",
      content,
      contentSha256: "original-wording",
      hierarchy: {},
      legalStatus: "effective",
      legalEffectStatus: LegalEffectStatus.EFFECTIVE,
    },
  });
  const materializationId = randomUUID();
  await tx.legalDocumentMaterialization.create({
    data: {
      id: materializationId,
      legalSourceVersionId,
      parserRevision: "test-parser",
      materializationRevision: "test-graph",
      sourceDigest: "source",
      graphDigest: "graph",
      inputModes: {},
    },
  });
  const article = (nodeId: string, documentId: string, wording: string) => ({
    nodeId,
    materializationId,
    legalSourceVersionId,
    documentId,
    nodeType: LegalDocumentNodeType.ARTICLE,
    structuralPath: "art-1",
    sourcePath: "art-1",
    ordinal: 0,
    label: "1",
    title: "Article 1",
    content: wording,
    contentFingerprint: wording,
    legalEffectStatus: LegalEffectStatus.EFFECTIVE,
    legalStatusSourceRefs: [],
  });
  await tx.legalDocumentNode.createMany({
    data: [
      article("original-article", originalDocument.documentId, content),
      article("amending-article", "acting-document", amendment),
    ],
  });
  await tx.legalDocumentChunkNode.create({
    data: {
      materializationId,
      legalSourceVersionId,
      chunkId,
      legalDocumentNodeId: "original-article",
    },
  });
  await tx.legalDocumentRelation.create({
    data: {
      id: randomUUID(),
      materializationId,
      legalSourceVersionId,
      fromDocumentId: "acting-document",
      fromNodeId: "amending-article",
      toDocumentId: originalDocument.documentId,
      toNodeId: "original-article",
      kind: LegalRelationKind.AMENDS,
      granularity: LegalRelationGranularity.PHRASE,
      targetText: "Điều 1",
      evidenceText: amendment,
      evidenceSha256: "amendment-evidence",
      matchKey,
    },
  });
  const ruleSet = await tx.complianceRuleSetVersion.create({
    data: {
      version: `legal-projection-${randomUUID()}`,
      legalSourceVersionId,
      ruleSetDigest: "rule-set",
      selectedPreparationResults: [{ fixture: true }],
    },
  });
  const requirement = await tx.legalRequirement.create({
    data: {
      ruleSetVersionId: ruleSet.id,
      legalRequirementId: "processing-duty",
      title: "Time limit",
      proposition: "Process the file within the legal deadline.",
      applicabilityConditions: [],
      exceptions: [],
      qualifiers: [],
      nonRepositoryDuty: false,
      coverageState: LegalRequirementCoverageState.COVERED_BY_ASSESSMENT_RULES,
      contentDigest: "requirement",
      ordinal: 0,
    },
  });
  await tx.legalRequirementProvenance.create({
    data: {
      ruleSetVersionId: ruleSet.id,
      legalRequirementRowId: requirement.id,
      legalSourceVersionId,
      chunkId,
      documentId: originalDocument.documentId,
      locator: "art-1",
      contentSha256: "original-wording",
      sourceEffectStatus: "effective",
      legalEffectStatus: LegalEffectStatus.EFFECTIVE,
      ordinal: 0,
    },
  });
  const rule = await tx.assessmentRule.create({
    data: {
      ruleSetVersionId: ruleSet.id,
      assessmentRuleId: ruleId,
      assessmentRuleVersion: ruleVersion,
      concept: "processing",
      legalIntent: "Use the statutory processing time",
      applicabilityGuidance: "for the processing rule",
      criteria: [],
      contract: {},
      sourceFingerprint: chunkId,
      contentDigest: "same-portable-rule",
      ordinal: 0,
    },
  });
  await tx.assessmentRuleLegalRequirement.create({
    data: {
      ruleSetVersionId: ruleSet.id,
      assessmentRuleRowId: rule.id,
      legalRequirementRowId: requirement.id,
    },
  });
  return { ruleSetVersionId: ruleSet.id, legalSourceVersionId };
}

(safeTarget ? describe : describe.skip)(
  "legal dependency manifests on PostgreSQL",
  () => {
    const prisma = safeTarget ? new PrismaService() : undefined;
    afterAll(async () => {
      await prisma?.$disconnect();
    });

    it("pins historical legal state and applies only an in-force confirmed amendment across materializations", async () => {
      if (!prisma) throw new Error("Disposable PostgreSQL guard did not pass");
      const service = new LegalDependencyManifestService(
        new LegalEffectiveProvisionService(
          new LegalRelationEffectsService(prisma),
        ),
      );
      await expect(
        prisma.$transaction(
          async (tx) => {
            const base = await seedLaw(tx);
            const target = await seedLaw(tx);
            const evaluatedAt = day("2026-12-14");
            const asOf = async (ruleSetVersionId: string, at = evaluatedAt) =>
              (
                await service.build(tx, { ruleSetVersionId, evaluatedAt: at })
              ).get(ruleId)!;
            const historical = await asOf(base.ruleSetVersionId);
            expect(historical.completeness).toBe(
              LEGAL_DEPENDENCY_COMPLETENESS.UNRESOLVED,
            );
            expect(historical.dependencyDigest).toBe(
              (await asOf(target.ruleSetVersionId)).dependencyDigest,
            );

            const ownerId = randomUUID();
            const assessmentId = randomUUID();
            const requestId = randomUUID();
            const decisionId = randomUUID();
            await tx.user.create({
              data: {
                id: ownerId,
                email: `${ownerId}@example.test`,
                passwordHash: "fixture",
                emailVerified: true,
                failedLoginCount: 0,
              },
            });
            await tx.assessment.create({
              data: { id: assessmentId, ownerId, name: "legal projection" },
            });
            await tx.assessmentCase.create({ data: { assessmentId } });
            await tx.assessmentRuleAuditRequest.create({
              data: {
                requestId,
                assessmentId,
                requestRevision: 1,
                idempotencyKey: requestId,
                requestDigest: "audit",
                scopeMode: AssessmentRuleAuditScopeMode.SELECTED_RULES,
                ruleSetVersionId: base.ruleSetVersionId,
                ruleSetDigest: "rule-set",
                repositorySnapshotId: randomUUID(),
                repositoryCommit: "a".repeat(40),
                legalEvaluationAt: evaluatedAt,
                rules: {
                  create: {
                    assessmentRuleId: ruleId,
                    assessmentRuleVersion: ruleVersion,
                    ordinal: 0,
                    legalDependencyDigest: historical.dependencyDigest,
                    legalDependencyManifest: historical,
                  },
                },
              },
            });

            await tx.legalDocumentRelationDecision.createMany({
              data: [base, target].map(({ legalSourceVersionId }) => ({
                legalSourceVersionId,
                matchKey,
                decision: LegalRelationReviewState.CONFIRMED,
                decidedBy: ownerId,
              })),
            });
            const future = await asOf(
              target.ruleSetVersionId,
              day("2026-12-13"),
            );
            expect(future.effectDependencies).toEqual([
              {
                relationId: matchKey,
                issue: LEGAL_EFFECTIVE_PROVISION_ISSUES.NOT_YET_EFFECTIVE,
              },
            ]);
            expect(future.effectiveContentDigest).toBe(
              historical.effectiveContentDigest,
            );
            const current = await asOf(target.ruleSetVersionId);
            expect(current.completeness).toBe(
              LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
            );
            expect(current.effectiveContentDigest).not.toBe(
              future.effectiveContentDigest,
            );
            expect(current.dependencyDigest).toBe(
              (await asOf(base.ruleSetVersionId)).dependencyDigest,
            );

            const pinned = await loadDecisionLegalManifests(tx, {
              assessmentId,
              ownerId,
              decisions: [
                {
                  decisionId,
                  auditRequestId: requestId,
                  assessmentRuleId: ruleId,
                  assessmentRuleVersion: ruleVersion,
                },
              ],
            });
            expect(pinned.get(decisionId)).toEqual(historical);
            expect(pinned.get(decisionId)?.dependencyDigest).not.toBe(
              current.dependencyDigest,
            );
            throw rollback;
          },
          { timeout: 30_000 },
        ),
      ).rejects.toBe(rollback);
    });
  },
);
