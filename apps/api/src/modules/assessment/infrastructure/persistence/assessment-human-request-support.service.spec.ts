import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  AssessmentFactNeedEnvironment,
  AssessmentFactNeedStatus,
  AssessmentFactNeedSubjectKind,
  AssessmentFactNeedTimeframeKind,
  AssessmentFactNeedValueKind,
  type AssessmentFactNeed,
  type AssessmentHumanRequest,
} from "@prisma/client";
import { authoredLocalizationFixture } from "../../../../../test/support/authored-localization.fixture.js";
import { sha256Ref } from "../../../legal-source/application/services/legal-source-structure.js";
import { AssessmentHumanRequestSupport } from "./assessment-human-request-support.service.js";

describe("AssessmentHumanRequestSupport read projection", () => {
  const localization = authoredLocalizationFixture();
  const service = new AssessmentHumanRequestSupport(localization.projection);

  it("scopes the owner lookup in SQL before hydrating assessment runtime", async () => {
    const assessmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userId = "customer-owner";
    const findFirst = jest.fn<(args: object) => Promise<null>>(() =>
      Promise.resolve(null),
    );
    const findUnique = jest.fn<() => Promise<object>>(() =>
      Promise.resolve({
        id: assessmentId,
        ownerId: "foreign-owner",
        runtime: {},
      }),
    );
    const tx = { assessment: { findFirst, findUnique } };

    await expect(
      service.requireOwner(tx as never, {
        assessmentId,
        actor: {
          userId,
          role: AUTH_USER_ROLES.customer,
        } as never,
        correlationId: "corr-owner-scope",
      }),
    ).rejects.toThrow();

    // Why: An id-only lookup would hydrate a foreign customer's runtime before authorization.
    // How: Assert the owner predicate is part of the database query itself.
    // Invariant: Foreign assessment rows are never loaded into this request's process.
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: assessmentId, ownerId: userId },
      include: { runtime: true },
    });
    expect(findUnique).not.toHaveBeenCalled();
  });

  const canonicalRow: AssessmentHumanRequest = {
    assessmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    requestId: "11111111-1111-4111-8111-111111111111",
    requestRevision: 1,
    caseRevision: 2,
    status: "OPEN",
    assessmentRuleId: "RULE-DATA-01",
    criterionIds: ["CRIT-1", "CRIT-2"],
    question: "What is the retention period?",
    unresolvedFact: "Retention period is not configured in code.",
    decisionImpact: ["Determines GDPR compliance."],
    resolutionAttempts: ["Checked config.json and settings.py."],
    controlType: "CHOICE",
    choices: [
      { value: "CHOICE_30D", label: "30 days" },
      { value: "CHOICE_90D", label: "90 days" },
    ],
    threadId: "22222222-2222-4222-8222-222222222222",
    idempotencyKey: null,
    requestDigest: null,
    checkpointId: null,
    resolvedFactId: null,
    factNeedId: null,
    answers: [],
    createdAt: new Date("2026-10-13T10:00:00Z"),
    resolvedAt: null,
  };

  it("projects customer-visible fields to VI while preserving technical invariants", async () => {
    localization.seed(
      "What is the retention period?",
      "Thời hạn lưu giữ dữ liệu là bao lâu?",
    );
    localization.seed(
      "Retention period is not configured in code.",
      "Thời hạn lưu giữ chưa được định cấu hình trong mã nguồn.",
    );
    localization.seed(
      "Determines GDPR compliance.",
      "Xác định mức độ tuân thủ GDPR.",
    );
    localization.seed(
      "Checked config.json and settings.py.",
      "Đã kiểm tra tệp config.json và settings.py.",
    );
    localization.seed("30 days", "30 ngày");
    localization.seed("90 days", "90 ngày");

    const viewVi = await service.view(canonicalRow, "vi");

    // Localized customer-visible text
    expect(viewVi.question).toBe("Thời hạn lưu giữ dữ liệu là bao lâu?");
    expect(viewVi.unresolvedFact).toBe(
      "Thời hạn lưu giữ chưa được định cấu hình trong mã nguồn.",
    );
    expect(viewVi.decisionImpact).toEqual(["Xác định mức độ tuân thủ GDPR."]);
    expect(viewVi.resolutionAttempts).toEqual([
      "Đã kiểm tra tệp config.json và settings.py.",
    ]);
    expect(viewVi.choices).toEqual([
      { value: "CHOICE_30D", label: "30 ngày" },
      { value: "CHOICE_90D", label: "90 ngày" },
    ]);

    // Technical invariants strictly preserved
    expect(viewVi.requestId).toBe(canonicalRow.requestId);
    expect(viewVi.requestRevision).toBe(canonicalRow.requestRevision);
    expect(viewVi.openedCaseRevision).toBe(canonicalRow.caseRevision);
    expect(viewVi.status).toBe(canonicalRow.status);
    expect(viewVi.assessmentRuleId).toBe(canonicalRow.assessmentRuleId);
    expect(viewVi.criterionIds).toEqual(canonicalRow.criterionIds);
    expect(viewVi.controlType).toBe(canonicalRow.controlType);
    expect(viewVi.checkpointId).toBe(canonicalRow.checkpointId);
    expect(viewVi.resolvedFactId).toBe(canonicalRow.resolvedFactId);
  });

  it("projects all rule dependencies while retaining the original primary rule", async () => {
    const view = await service.view({
      ...canonicalRow,
      dependencies: [
        {
          requestId: canonicalRow.requestId,
          assessmentId: canonicalRow.assessmentId,
          assessmentRuleId: "RULE-SECONDARY",
          criterionIds: ["CRIT-SECONDARY"],
        },
      ],
    });
    expect(view.assessmentRuleId).toBe(canonicalRow.assessmentRuleId);
    expect(view.dependencies).toEqual([
      {
        assessmentRuleId: canonicalRow.assessmentRuleId,
        criterionIds: ["CRIT-1", "CRIT-2"],
      },
      { assessmentRuleId: "RULE-SECONDARY", criterionIds: ["CRIT-SECONDARY"] },
    ]);
    const legacy = await service.view(canonicalRow);
    expect(legacy.dependencies).toEqual([
      {
        assessmentRuleId: canonicalRow.assessmentRuleId,
        criterionIds: ["CRIT-1", "CRIT-2"],
      },
    ]);
  });

  it("projects a linked FactNeed without changing its canonical identity", async () => {
    const factNeed: AssessmentFactNeed = {
      factNeedId: "33333333-3333-4333-8333-333333333333",
      assessmentId: canonicalRow.assessmentId,
      tenantOwnerId: "customer-owner",
      identityDigest: `sha256:${"a".repeat(64)}`,
      subjectKind: AssessmentFactNeedSubjectKind.DEPLOYMENT,
      subjectKey: "chatbot.production",
      predicate: "operator.legal_entity",
      operationalScope: "customer_support",
      environment: AssessmentFactNeedEnvironment.PRODUCTION,
      deploymentKey: "prod.eu.1",
      timeframeKind: AssessmentFactNeedTimeframeKind.CURRENT,
      timeframeFrom: null,
      timeframeTo: null,
      valueKind: AssessmentFactNeedValueKind.TEXT,
      valueSchemaVersion: "legal_entity.v1",
      allowedValues: [],
      sourceInvestigationAttempts: ["Inspected deployment configuration."],
      acceptedEvidenceIds: [],
      investigationDiscoveryRefs: null,
      investigatedRangeIds: [`sha256:${"b".repeat(64)}`],
      status: AssessmentFactNeedStatus.OPEN,
      resolvedFactId: null,
      createdAt: new Date("2026-11-16T00:00:00.000Z"),
      updatedAt: new Date("2026-11-16T00:00:00.000Z"),
      resolvedAt: null,
      supersededAt: null,
    };

    const view = await service.view({
      ...canonicalRow,
      factNeedId: factNeed.factNeedId,
      factNeed,
    });

    expect(view.factNeed).toMatchObject({
      factNeedId: factNeed.factNeedId,
      identityDigest: factNeed.identityDigest,
      subject: {
        kind: AssessmentFactNeedSubjectKind.DEPLOYMENT,
        key: "chatbot.production",
      },
      environment: {
        kind: AssessmentFactNeedEnvironment.PRODUCTION,
        deploymentKey: "prod.eu.1",
      },
      status: AssessmentFactNeedStatus.OPEN,
      resolvedFactId: null,
    });
  });

  it("preserves canonical English fields when reading with en or null locale", async () => {
    const viewEn = await service.view(canonicalRow, "en");
    expect(viewEn.question).toBe("What is the retention period?");
    expect(viewEn.unresolvedFact).toBe(
      "Retention period is not configured in code.",
    );
    expect(viewEn.decisionImpact).toEqual(["Determines GDPR compliance."]);
    expect(viewEn.resolutionAttempts).toEqual([
      "Checked config.json and settings.py.",
    ]);
    expect(viewEn.choices).toEqual([
      { value: "CHOICE_30D", label: "30 days" },
      { value: "CHOICE_90D", label: "90 days" },
    ]);

    const viewNull = await service.view(canonicalRow, null);
    expect(viewNull.question).toBe("What is the retention period?");
  });

  it("supports same-thread EN <-> VI switching over the same canonical row", async () => {
    // 1. Read in VI
    const viewVi = await service.view(canonicalRow, "vi");
    expect(viewVi.question).toBe("Thời hạn lưu giữ dữ liệu là bao lâu?");

    // 2. Switch to EN
    const viewEn = await service.view(canonicalRow, "en");
    expect(viewEn.question).toBe("What is the retention period?");

    // 3. Switch back to VI
    const viewVi2 = await service.view(canonicalRow, "vi");
    expect(viewVi2.question).toBe("Thời hạn lưu giữ dữ liệu là bao lâu?");

    // Canonical row itself was never modified
    expect(canonicalRow.question).toBe("What is the retention period?");
  });

  it("returns explicit incomplete localization without provider calls or answer mutation", async () => {
    const empty = authoredLocalizationFixture();
    const reader = new AssessmentHumanRequestSupport(empty.projection);
    const before = structuredClone(canonicalRow);
    await expect(reader.view(canonicalRow, "vi")).rejects.toThrow();
    expect(canonicalRow).toEqual(before);
  });

  it("loads pinned Vietnamese legal citations scoped to the assessment ruleSetVersionId without fabricating missing sources", async () => {
    const docRowId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const versionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const chunkContent =
      "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.";
    const chunkSha = sha256Ref(chunkContent);
    const findManyCalls: unknown[] = [];
    const mockTx = {
      assessmentRule: {
        findMany: (args: unknown) => {
          findManyCalls.push(args);
          return Promise.resolve([
            {
              assessmentRuleId: "RULE-PRIMARY",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-91-20-2",
                    title:
                      "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        contentSha256: chunkSha,
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-2",
                          contentSha256: chunkSha,
                          content: chunkContent,
                          sourceDocument: {
                            id: docRowId,
                            legalSourceVersionId: versionId,
                            documentId: "91-2025-QH15",
                            title:
                              "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
                            sourceUrl:
                              "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "91-2025-QH15.pdf",
                            blobSha256: "b".repeat(64),
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        },
      },
    } as never;

    const citationsByRule = await service.loadLegalCitationsByRuleId(
      mockTx,
      "rsv-tenant-1",
      ["RULE-PRIMARY", "RULE-NO-PROVENANCE"],
    );
    expect(findManyCalls).toHaveLength(1);
    expect(citationsByRule.get("RULE-PRIMARY")).toHaveLength(1);
    expect(citationsByRule.get("RULE-PRIMARY")?.[0]).toMatchObject({
      documentId: "91-2025-QH15",
      documentRowId: docRowId,
      legalSourceVersionId: versionId,
      locator: "art-20::cl-2",
      effectiveStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      hasOriginal: true,
      contentSha256: chunkSha,
      provenanceVerified: true,
      rawContent: chunkContent,
    });
    expect(citationsByRule.get("RULE-NO-PROVENANCE")).toBeUndefined();

    // Missing ruleSetVersionId returns empty map without querying or fabricating citations
    const emptyMap = await service.loadLegalCitationsByRuleId(mockTx, null, [
      "RULE-PRIMARY",
    ]);
    expect(emptyMap.size).toBe(0);

    // View projects pinned citations or defaults to []
    const viewWithCitations = await service.view(
      canonicalRow,
      null,
      citationsByRule.get("RULE-PRIMARY") ?? [],
    );
    expect(viewWithCitations.legalCitations).toHaveLength(1);
    const viewWithoutCitations = await service.view(canonicalRow, null, []);
    expect(viewWithoutCitations.legalCitations).toEqual([]);

    // Mismatched sourceDocument.documentId fails closed and withholds documentRowId/sourceUrl/rawContent
    const mismatchTx = {
      assessmentRule: {
        findMany: () =>
          Promise.resolve([
            {
              assessmentRuleId: "RULE-MISMATCH",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-MISMATCH",
                    title: "Mismatched Doc",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        contentSha256: chunkSha,
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-2",
                          contentSha256: chunkSha,
                          content: chunkContent,
                          sourceDocument: {
                            id: docRowId,
                            legalSourceVersionId: versionId,
                            documentId: "DIFFERENT-DOC-ID",
                            title: "Wrong Document",
                            sourceUrl: "https://wrong.example.com/doc",
                            sourceSha256: "c".repeat(64),
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "wrong.pdf",
                            blobSha256: "b".repeat(64),
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]),
      },
    } as never;
    const mismatchMap = await service.loadLegalCitationsByRuleId(
      mismatchTx,
      "rsv-tenant-1",
      ["RULE-MISMATCH"],
    );
    expect(mismatchMap.get("RULE-MISMATCH")?.[0]).toMatchObject({
      provenanceVerified: false,
      rawContent: null,
      documentRowId: null,
      sourceUrl: null,
      hasOriginal: false,
    });
  });
});
