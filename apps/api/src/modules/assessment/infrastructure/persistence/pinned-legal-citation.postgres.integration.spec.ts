import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { CITATION_ROLES } from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { HttpException, HttpStatus } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  ArtifactLifecycleState,
  AssessmentAuditMode,
  AssessmentFactNeedEnvironment,
  AssessmentFactNeedStatus,
  AssessmentFactNeedSubjectKind,
  AssessmentFactNeedTimeframeKind,
  AssessmentFactNeedValueKind,
  LegalEffectStatus,
  LegalRequirementCoverageState,
  PrismaClient,
  RuleCatalogGroupId,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import "reflect-metadata";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalSourceDocumentService } from "../../../legal-source/application/services/legal-source-document.service.js";
import { sha256Ref } from "../../../legal-source/application/services/legal-source-structure.js";
import { GetAssessmentPinnedLegalSourceChunksHandler } from "../../application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.handler.js";
import { GetAssessmentPinnedLegalSourceChunksQuery } from "../../application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.query.js";
import { GetAssessmentPinnedLegalSourceOriginalHandler } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.handler.js";
import { GetAssessmentPinnedLegalSourceOriginalQuery } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.query.js";
import { GetHumanRequestsHandler } from "../../application/queries/get-human-requests/get-human-requests.handler.js";
import { GetHumanRequestsQuery } from "../../application/queries/get-human-requests/get-human-requests.query.js";
import { AssessmentRuleAuditService } from "../../application/services/assessment-rule-audit.service.js";
import { AssessmentHumanRequestSupport } from "./assessment-human-request-support.service.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const isP10Postgres = (() => {
  try {
    const url = new URL(rawUrl);
    return url.hostname === "127.0.0.1" && url.pathname === "/lcsp_p10_test";
  } catch {
    return false;
  }
})();

const describePostgres = isP10Postgres ? describe : describe.skip;

describePostgres(
  "P10 COREQQA PostgreSQL Acceptance (VN Corpus -> HITL + Findings + Historical Access)",
  () => {
    let prisma: PrismaClient;

    beforeAll(async () => {
      prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
      await prisma.$connect();
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    it("verifies canonical sha256Ref end-to-end across HITL, Findings, historical v1 access after v2 activation, tenant denial, and tamper fail-closed", async () => {
      const ownerId = `owner-${randomUUID()}`;
      const otherOwnerId = `other-${randomUUID()}`;
      const assessmentId = randomUUID();
      const sourceId = randomUUID();
      const v1VersionId = randomUUID();
      const v2VersionId = randomUUID();
      const ruleSetVersionId = randomUUID();
      const factNeedId = randomUUID();
      const requestId = randomUUID();

      const cl1Text =
        "Điều 1. Phạm vi điều chỉnh của Luật Bảo vệ dữ liệu cá nhân.";
      const cl10Text = "Điều 10. Nguyên tắc bảo vệ dữ liệu cá nhân.";
      const cl20Text =
        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới.";
      const cl20Sha = sha256Ref(cl20Text);
      const suffix = randomUUID().slice(0, 8);
      const v1PdfBytes = Buffer.from(`%PDF-1.4-vn-91-2025-qh15-v1-${suffix}`);
      const v1PdfSha = sha256Ref(v1PdfBytes);

      // 1. Seed v1 (RETIRED) + v2 (ACTIVE) Vietnamese legal source + v1-pinned RuleSetVersion + Assessment
      await prisma.legalSource.create({
        data: {
          id: sourceId,
          slug: `vn-privacy-${suffix}`,
          name: "Luật Bảo vệ dữ liệu cá nhân (Official VN Corpus)",
        },
      });

      await prisma.legalSourceVersion.create({
        data: {
          id: v1VersionId,
          legalSourceId: sourceId,
          version: `v1-2025-${suffix}`,
          status: "SUPERSEDED" as never,
          sourceManifest: { corpus: "lcsp-402-vn-cong-bao-v1" },
        },
      });
      await prisma.legalSourceVersion.create({
        data: {
          id: v2VersionId,
          legalSourceId: sourceId,
          version: `v2-2026-${suffix}`,
          status: "ACTIVE" as never,
          sourceManifest: { corpus: "lcsp-402-vn-cong-bao-v2" },
        },
      });

      const v1Blob = await prisma.legalSourceDocumentBlob.create({
        data: {
          sha256: v1PdfSha,
          byteLength: v1PdfBytes.length,
          bytes: v1PdfBytes,
        },
      });

      const v1Doc = await prisma.legalSourceDocument.create({
        data: {
          legalSourceVersionId: v1VersionId,
          documentId: "91-2025-QH15",
          title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
          sourceSha256: v1PdfSha,
          sourceEffectStatus: "EFFECTIVE",
          effectiveDate: new Date("2026-01-01T00:00:00Z"),
          mediaType: "application/pdf",
          originalFileName: "91-2025-QH15.pdf",
          blobSha256: v1Blob.sha256,
        },
      });

      await prisma.legalSourceDocument.create({
        data: {
          legalSourceVersionId: v2VersionId,
          documentId: "91-2025-QH15",
          title: "Luật Bảo vệ dữ liệu cá nhân (v2 active)",
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-v2.htm",
          sourceSha256: sha256Ref("v2-doc"),
          sourceEffectStatus: "EFFECTIVE",
        },
      });

      const cl20ChunkId = randomUUID();
      await prisma.legalDocumentChunk.createMany({
        data: [
          {
            id: randomUUID(),
            legalSourceDocumentId: v1Doc.id,
            legalSourceVersionId: v1VersionId,
            documentId: "91-2025-QH15",
            locator: "art-1::cl-1",
            content: cl1Text,
            contentSha256: sha256Ref(cl1Text),
            hierarchy: { article: "Điều 1", clause: "Khoản 1" },
            legalStatus: "EFFECTIVE",
            legalEffectStatus: LegalEffectStatus.EFFECTIVE,
            pageStart: 1,
            pageEnd: 1,
          },
          {
            id: randomUUID(),
            legalSourceDocumentId: v1Doc.id,
            legalSourceVersionId: v1VersionId,
            documentId: "91-2025-QH15",
            locator: "art-10::cl-1",
            content: cl10Text,
            contentSha256: sha256Ref(cl10Text),
            hierarchy: { article: "Điều 10", clause: "Khoản 1" },
            legalStatus: "EFFECTIVE",
            legalEffectStatus: LegalEffectStatus.EFFECTIVE,
            pageStart: 12,
            pageEnd: 12,
          },
          {
            id: cl20ChunkId,
            legalSourceDocumentId: v1Doc.id,
            legalSourceVersionId: v1VersionId,
            documentId: "91-2025-QH15",
            locator: "art-20::cl-2",
            content: cl20Text,
            contentSha256: cl20Sha,
            hierarchy: { article: "Điều 20", clause: "Khoản 2" },
            legalStatus: "EFFECTIVE",
            legalEffectStatus: LegalEffectStatus.EFFECTIVE,
            pageStart: 25,
            pageEnd: 25,
          },
        ],
      });

      await prisma.complianceRuleSetVersion.updateMany({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        data: {
          lifecycleState: ArtifactLifecycleState.SUPERSEDED,
          supersededAt: new Date(),
        },
      });
      await prisma.complianceRuleSetVersion.create({
        data: {
          id: ruleSetVersionId,
          legalSourceVersionId: v1VersionId,
          version: `1.0.0-${suffix}`,
          lifecycleState: ArtifactLifecycleState.ACTIVE,
          validationOutcome: "PASSED",
          activatedAt: new Date(),
          ruleSetDigest: sha256Ref("rs-v1"),
          selectedPreparationResults: [{ source: "lcsp-402-vn-cong-bao-v1" }],
        },
      });

      const ruleRow = await prisma.assessmentRule.create({
        data: {
          ruleSetVersionId,
          assessmentRuleId: "RULE-CROSS-BORDER",
          assessmentRuleVersion: "1.0.0",
          ordinal: 1,
          concept: "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
          legalIntent:
            "Kiểm tra nghĩa vụ lập hồ sơ đánh giá tác động khi chuyển dữ liệu cá nhân ra nước ngoài.",
          applicabilityGuidance:
            "Áp dụng cho tổ chức, cá nhân có luồng chuyển dữ liệu cá nhân ra nước ngoài.",
          criteria: ["CRIT-TIA-1"],
          contract: {},
          sourceFingerprint: sha256Ref("RULE-CROSS-BORDER-SRC"),
          contentDigest: sha256Ref("RULE-CROSS-BORDER"),
        },
      });

      const reqRow = await prisma.legalRequirement.create({
        data: {
          ruleSetVersionId,
          legalRequirementId: "LR-91-20-2",
          title:
            "Nghĩa vụ lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
          proposition: cl20Text,
          applicabilityConditions: [],
          qualifiers: [],
          exceptions: [],
          nonRepositoryDuty: false,
          coverageState:
            LegalRequirementCoverageState.COVERED_BY_ASSESSMENT_RULES,
          ordinal: 1,
          contentDigest: sha256Ref("LR-91-20-2"),
        },
      });

      await prisma.assessmentRuleLegalRequirement.create({
        data: {
          ruleSetVersionId,
          assessmentRuleRowId: ruleRow.id,
          legalRequirementRowId: reqRow.id,
        },
      });

      await prisma.ruleCatalogGroupMembership.create({
        data: {
          ruleSetVersionId,
          assessmentRuleId: "RULE-CROSS-BORDER",
          assessmentRuleVersion: "1.0.0",
          groupId: RuleCatalogGroupId.DATA_MODEL_LIFECYCLE,
          nameEn: "Cross-Border Data Transfer",
          nameVi: "Chuyển dữ liệu xuyên biên giới",
          descriptionEn: "Cross-border personal data transfer obligations",
          descriptionVi: "Nghĩa vụ chuyển dữ liệu cá nhân xuyên biên giới",
          ordinal: 1,
          taxonomyVersion: "1.0.0",
          rationaleEn: "Direct obligation under Art 20(2)",
          rationaleVi: "Nghĩa vụ trực tiếp theo Khoản 2 Điều 20",
          actor: "CONTROLLER",
          lifecycleStage: "OPERATION",
          sourceReferences: [
            {
              documentId: "91-2025-QH15",
              locator: "art-20::cl-2",
            },
          ],
          state: "APPROVED",
          submittedBy: "admin-1",
          approvedBy: "admin-2",
          approvedAt: new Date(),
        },
      });

      await prisma.legalRequirementProvenance.create({
        data: {
          ruleSetVersionId,
          legalRequirementRowId: reqRow.id,
          legalSourceVersionId: v1VersionId,
          chunkId: cl20ChunkId,
          documentId: "91-2025-QH15",
          locator: "art-20::cl-2",
          contentSha256: cl20Sha,
          sourceEffectStatus: "EFFECTIVE",
          ordinal: 1,
        },
      });

      await prisma.user.createMany({
        data: [
          {
            id: ownerId,
            email: `${ownerId}@example.com`,
            passwordHash: "test-hash",
            emailVerified: true,
            failedLoginCount: 0,
          },
          {
            id: otherOwnerId,
            email: `${otherOwnerId}@example.com`,
            passwordHash: "test-hash",
            emailVerified: true,
            failedLoginCount: 0,
          },
        ],
      });

      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId,
          name: "P10 Real DB Acceptance Assessment",
        },
      });

      const connId = randomUUID();
      const snapId = randomUUID();
      const scanJobId = randomUUID();
      const commitSha = "a".repeat(40);

      await prisma.repositoryConnection.create({
        data: {
          id: connId,
          assessmentId,
          userId: ownerId,
          installationId: `inst-${suffix}`,
          repositoryId: `repo-${suffix}`,
          repositoryName: "vn-app",
          repositoryFullName: "owner/vn-app",
          defaultBranch: "main",
          permissions: { pull: true },
        },
      });
      await prisma.repositorySnapshot.create({
        data: {
          id: snapId,
          assessmentId,
          connectionId: connId,
          repositoryId: `repo-${suffix}`,
          repositoryFullName: "owner/vn-app",
          commitSha,
          providerMetadata: {},
          actorId: ownerId,
        },
      });
      await prisma.repositoryScanJob.create({
        data: {
          id: scanJobId,
          assessmentId,
          snapshotId: snapId,
          idempotencyKey: randomUUID(),
          triggerSource: "MANUAL",
          correlationId: "corr-seed",
        },
      });

      await prisma.assessmentCase.create({
        data: {
          assessmentId,
          caseRevision: 1,
          auditMode: AssessmentAuditMode.LEGACY_FULL,
          ruleSetVersionId,
          repositorySnapshotId: snapId,
          repositoryCommit: commitSha,
          repositoryScanJobId: scanJobId,
        },
      });

      await prisma.assessmentFactNeed.create({
        data: {
          factNeedId,
          assessmentId,
          tenantOwnerId: ownerId,
          identityDigest: sha256Ref("fn-cross-border"),
          subjectKind: AssessmentFactNeedSubjectKind.DEPLOYMENT,
          subjectKey: "cross_border_transfer",
          predicate: "TRANSFERS_PERSONAL_DATA_OUTSIDE_VN",
          operationalScope: "PRODUCTION",
          environment: AssessmentFactNeedEnvironment.PRODUCTION,
          timeframeKind: AssessmentFactNeedTimeframeKind.CURRENT,
          valueKind: AssessmentFactNeedValueKind.BOOLEAN,
          valueSchemaVersion: "1.0.0",
          allowedValues: [],
          sourceInvestigationAttempts: ["Đã kiểm tra cấu hình triển khai."],
          acceptedEvidenceIds: [],
          investigatedRangeIds: [],
          status: AssessmentFactNeedStatus.OPEN,
        },
      });

      const threadId = randomUUID();
      await prisma.assessmentRuntime.create({
        data: {
          assessmentId,
          threadId,
          executionState: "INTERRUPTED" as never,
          rootAgentVersion: "1.0.0",
          checkpointNamespace: "assessment-root",
        },
      });

      await prisma.assessmentHumanRequest.create({
        data: {
          requestId,
          assessmentId,
          threadId,
          requestRevision: 0,
          caseRevision: 1,
          status: "OPEN",
          assessmentRuleId: "RULE-CROSS-BORDER",
          criterionIds: ["CRIT-TIA-1"],
          factNeedId,
          question:
            "Hệ thống có chuyển dữ liệu cá nhân của công dân Việt Nam ra nước ngoài không?",
          unresolvedFact:
            "Chưa xác định luồng chuyển dữ liệu cá nhân xuyên biên giới.",
          decisionImpact: [
            "Xác định nghĩa vụ lập hồ sơ đánh giá tác động theo Khoản 2 Điều 20 Luật 91/2025/QH15.",
          ],
          resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
          controlType: "BOOLEAN",
          choices: [],
        },
      });

      const prismaService = prisma as unknown as PrismaService;
      const projectionService = {
        projectDocument: (doc: unknown) => Promise.resolve(doc),
      } as never;
      const support = new AssessmentHumanRequestSupport(projectionService);
      const humanRequestsHandler = new GetHumanRequestsHandler(
        prismaService,
        support,
      );

      // 2. HITL positive path
      const hitlRes = await humanRequestsHandler.execute(
        new GetHumanRequestsQuery(
          assessmentId,
          { userId: ownerId, role: AUTH_USER_ROLES.customer } as never,
          "corr-db-hitl",
        ),
      );
      expect(hitlRes.requests).toHaveLength(1);
      expect(hitlRes.requests[0]?.factNeed?.factNeedId).toBe(factNeedId);
      expect(hitlRes.requests[0]?.legalCitations).toHaveLength(1);
      expect(hitlRes.requests[0]?.legalCitations?.[0]).toMatchObject({
        documentId: "91-2025-QH15",
        documentRowId: v1Doc.id,
        legalSourceVersionId: v1VersionId,
        locator: "art-20::cl-2",
        contentSha256: cl20Sha,
        provenanceVerified: true,
        rawContent: cl20Text,
        citationRole: CITATION_ROLES.RULE_CONTEXT,
        criterionIds: [],
      });

      // Wrong-owner denial on HITL
      await expect(
        humanRequestsHandler.execute(
          new GetHumanRequestsQuery(
            assessmentId,
            { userId: otherOwnerId, role: AUTH_USER_ROLES.customer } as never,
            "corr-db-hitl-deny",
          ),
        ),
      ).rejects.toThrow(HttpException);

      // 3. Findings (AssessmentRuleAuditService.catalog) positive path
      const ruleAuditService = new AssessmentRuleAuditService(
        prismaService,
        {} as never,
        projectionService,
        {} as never,
        {} as never,
      );
      const catalogRes = await ruleAuditService.catalog(
        assessmentId,
        ownerId,
        "corr-db-findings",
        0,
        25,
        null,
      );
      expect(
        catalogRes.rules[0]?.legalRequirements[0]?.sources[0],
      ).toMatchObject({
        documentId: "91-2025-QH15",
        locator: "art-20::cl-2",
        documentRowId: v1Doc.id,
        legalSourceVersionId: v1VersionId,
        contentSha256: cl20Sha,
        provenanceVerified: true,
        rawContent: cl20Text,
      });

      // 4. Historical v1 source access after v2 activation + activeOnly: true guard intact
      const docService = new LegalSourceDocumentService(
        prismaService,
        {} as never,
        {} as never,
        {} as never,
      );
      await expect(
        docService.listChunks({
          documentRowId: v1Doc.id,
          activeOnly: true,
          query: { page: 1, pageSize: 25 },
          correlationId: "corr-public-active-only",
        }),
      ).rejects.toThrow(HttpException);

      const chunksHandler = new GetAssessmentPinnedLegalSourceChunksHandler(
        prismaService,
        docService,
      );
      const page3Res = await chunksHandler.execute(
        new GetAssessmentPinnedLegalSourceChunksQuery(
          assessmentId,
          v1Doc.id,
          { userId: ownerId, role: AUTH_USER_ROLES.customer } as never,
          1,
          1,
          "art-20::cl-2",
          "corr-pinned-chunks",
        ),
      );
      expect(page3Res.chunks.page).toBe(3);
      expect(page3Res.matchedLocator).toBe("art-20::cl-2");
      expect(page3Res.chunks.items[0]?.content).toBe(cl20Text);

      const missingLocRes = await chunksHandler.execute(
        new GetAssessmentPinnedLegalSourceChunksQuery(
          assessmentId,
          v1Doc.id,
          { userId: ownerId, role: AUTH_USER_ROLES.customer } as never,
          1,
          25,
          "art-999::cl-1",
          "corr-missing-locator",
        ),
      );
      expect(missingLocRes.matchedLocator).toBeNull();

      const originalHandler = new GetAssessmentPinnedLegalSourceOriginalHandler(
        prismaService,
        docService,
      );
      const pdfRes = await originalHandler.execute(
        new GetAssessmentPinnedLegalSourceOriginalQuery(
          assessmentId,
          v1Doc.id,
          { userId: ownerId, role: AUTH_USER_ROLES.customer } as never,
          "corr-pinned-pdf",
        ),
      );
      expect(pdfRes.bytes.equals(v1PdfBytes)).toBe(true);
      expect(pdfRes.sha256).toBe(v1PdfSha);

      try {
        await chunksHandler.execute(
          new GetAssessmentPinnedLegalSourceChunksQuery(
            assessmentId,
            v1Doc.id,
            { userId: otherOwnerId, role: AUTH_USER_ROLES.customer } as never,
            1,
            25,
            "art-20::cl-2",
            "corr-pinned-deny",
          ),
        );
        throw new Error("Expected 404");
      } catch (err) {
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
      }

      // 5. Tampering negative control: insert provenance pointing to art-10::cl-1 with a mismatched digest
      // (LegalRequirementProvenance is immutable in PostgreSQL) -> fail closed across HITL and Findings
      const tamperedReq = await prisma.legalRequirement.create({
        data: {
          ruleSetVersionId,
          legalRequirementId: "LR-91-10-1-TAMPERED",
          title: "Tampered Digest Negative Control",
          proposition: cl10Text,
          applicabilityConditions: [],
          qualifiers: [],
          exceptions: [],
          nonRepositoryDuty: false,
          coverageState:
            LegalRequirementCoverageState.COVERED_BY_ASSESSMENT_RULES,
          ordinal: 2,
          contentDigest: sha256Ref("LR-91-10-1-TAMPERED"),
        },
      });
      await prisma.assessmentRuleLegalRequirement.create({
        data: {
          ruleSetVersionId,
          assessmentRuleRowId: ruleRow.id,
          legalRequirementRowId: tamperedReq.id,
        },
      });
      const cl10Chunk = await prisma.legalDocumentChunk.findUniqueOrThrow({
        where: {
          legalSourceVersionId_documentId_locator: {
            legalSourceVersionId: v1VersionId,
            documentId: "91-2025-QH15",
            locator: "art-10::cl-1",
          },
        },
      });
      await prisma.legalRequirementProvenance.create({
        data: {
          ruleSetVersionId,
          legalRequirementRowId: tamperedReq.id,
          legalSourceVersionId: v1VersionId,
          chunkId: cl10Chunk.id,
          documentId: "91-2025-QH15",
          locator: "art-10::cl-1",
          contentSha256: `sha256:${"0".repeat(64)}`,
          sourceEffectStatus: "EFFECTIVE",
          ordinal: 1,
        },
      });

      const tamperedHitl = await humanRequestsHandler.execute(
        new GetHumanRequestsQuery(
          assessmentId,
          { userId: ownerId, role: AUTH_USER_ROLES.customer } as never,
          "corr-db-tamper-hitl",
        ),
      );
      const tamperedHitlCit = tamperedHitl.requests[0]?.legalCitations?.find(
        (c) => c.locator === "art-10::cl-1",
      );
      expect(tamperedHitlCit).toMatchObject({
        provenanceVerified: false,
        rawContent: null,
        sourceUrl: null,
      });
      const tamperedCatalog = await ruleAuditService.catalog(
        assessmentId,
        ownerId,
        "corr-db-tamper-findings",
        0,
        25,
        null,
      );
      const tamperedFindingsSrc =
        tamperedCatalog.rules[0]?.legalRequirements.find(
          (r) => r.legalRequirementId === "LR-91-10-1-TAMPERED",
        )?.sources[0];
      expect(tamperedFindingsSrc).toMatchObject({
        provenanceVerified: false,
        rawContent: null,
        sourceUrl: null,
      });
    });
  },
);
