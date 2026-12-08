import { describe, expect, it, jest } from "@jest/globals";
import { humanAnswerAuditSchema } from "@lcsp/contracts/assessment-domain";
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
import { sha256Ref } from "../../../legal-source/application/services/legal-source-structure.js";
import { AssessmentHumanRequestSupport } from "./assessment-human-request-support.service.js";

describe("AssessmentHumanRequestSupport read projection", () => {
  const service = new AssessmentHumanRequestSupport();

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

  it("returns a historical answer verbatim without inventing audit metadata", async () => {
    // Older presentation assessments stored the original answer and timestamp only.
    const answer = {
      doesNotKnow: false,
      answer: "  Dữ liệu được lưu ở Việt Nam.  ",
      answeredAt: "2026-10-13T11:00:00.000Z",
    };
    const view = await service.view({
      ...canonicalRow,
      status: "RESOLVED",
      answers: [answer],
    });
    expect(view.answers).toStrictEqual([answer]);
    expect(humanAnswerAuditSchema.safeParse(answer).success).toBe(false);
  });

  it("keeps mixed answer history ordered and rejects incomplete audit entries", async () => {
    // Legacy unknowns and current audited answers can share the same read history.
    const unknown = {
      doesNotKnow: true,
      answeredAt: "2026-10-13T11:00:00.000Z",
    };
    const audited = {
      doesNotKnow: false,
      answer: "Confirmed",
      answeredAt: "2026-10-13T12:00:00.000Z",
      actorId: "customer-owner",
      requestDigest: "a".repeat(64),
      idempotencyKey: "answer-001",
      caseRevision: 3,
      requestRevision: 2,
    };
    const row = { ...canonicalRow, answers: [unknown, audited] };
    expect((await service.view(row)).answers).toStrictEqual([
      { ...unknown, answer: null },
      audited,
    ]);
    expect(() =>
      service.view({
        ...row,
        answers: [{ ...unknown, actorId: audited.actorId }],
      }),
    ).toThrow();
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

  it("preserves the original question, choices and answer history", async () => {
    const viewEn = await service.view(canonicalRow);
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

    const viewNull = await service.view(canonicalRow);
    expect(viewNull.question).toBe("What is the retention period?");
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
                          // Production chunks supply this heading after the provenance digest matches.
                          hierarchy: {
                            articleHeading:
                              "Điều 20. Chuyển dữ liệu cá nhân xuyên biên giới",
                          },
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
      citationsByRule.get("RULE-PRIMARY") ?? [],
    );
    expect(viewWithCitations.legalCitations).toHaveLength(1);
    expect(viewWithCitations.legalCitations?.[0]).toMatchObject({
      articleHeading: "Điều 20. Chuyển dữ liệu cá nhân xuyên biên giới",
      provenanceVerified: true,
    });
    const viewWithoutCitations = await service.view(canonicalRow, []);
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
      parentContexts: [],
    });

    // Multi-segment locator art-20::cl-6::pt-a enriches parentContexts with Điều and Khoản from ancestor chunks
    const articleContent =
      "Điều 20. Chuyển dữ liệu cá nhân xuyên biên giới\nCác tổ chức phải thực hiện đánh giá tác động.";
    const clauseContent =
      "6. Bên chuyển dữ liệu cá nhân ra nước ngoài phải lập hồ sơ theo quy định sau:";
    const pointContent =
      "a) Có hợp đồng hoặc thỏa thuận ràng buộc trách nhiệm bảo vệ dữ liệu cá nhân.";
    const pointSha = sha256Ref(pointContent);
    const pointTx = {
      assessmentRule: {
        findMany: () =>
          Promise.resolve([
            {
              assessmentRuleId: "RULE-POINT",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-91-20-6-A",
                    title: "Hợp đồng chuyển dữ liệu xuyên biên giới",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-6::pt-a",
                        contentSha256: pointSha,
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-6::pt-a",
                          contentSha256: pointSha,
                          content: pointContent,
                          hierarchy: null,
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
          ]),
      },
      legalDocumentChunk: {
        findMany: () =>
          Promise.resolve([
            {
              legalSourceVersionId: versionId,
              documentId: "91-2025-QH15",
              locator: "art-20",
              content: articleContent,
            },
            {
              legalSourceVersionId: versionId,
              documentId: "91-2025-QH15",
              locator: "art-20::cl-6",
              content: clauseContent,
            },
          ]),
      },
    } as never;

    const pointMap = await service.loadLegalCitationsByRuleId(
      pointTx,
      "rsv-tenant-1",
      ["RULE-POINT"],
    );
    expect(pointMap.get("RULE-POINT")?.[0]).toMatchObject({
      locator: "art-20::cl-6::pt-a",
      provenanceVerified: true,
      rawContent: pointContent,
      parentContexts: [
        { locator: "art-20", content: articleContent },
        { locator: "art-20::cl-6", content: clauseContent },
      ],
    });
  });
});
