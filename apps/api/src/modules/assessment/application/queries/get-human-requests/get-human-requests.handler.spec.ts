import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { HttpException, HttpStatus } from "@nestjs/common";
import { sha256Ref } from "../../../../legal-source/application/services/legal-source-structure.js";
import { AssessmentHumanRequestSupport } from "../../../infrastructure/persistence/assessment-human-request-support.service.js";
import { GetHumanRequestsHandler } from "./get-human-requests.handler.js";
import { GetHumanRequestsQuery } from "./get-human-requests.query.js";

describe("GetHumanRequestsHandler (P10 read model + BOLA)", () => {
  it("uses AssessmentCase.ruleSetVersionId, binds dependency criterionIds, and returns pinned citations", async () => {
    const docRowId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const versionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ruleSetVersionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const chunkContent =
      "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.";
    const chunkSha = sha256Ref(chunkContent);
    const capturedWhere: unknown[] = [];

    const mockTx = {
      assessment: {
        // Why: owner isolation now happens in the database predicate before hydration.
        // How: the fixture exposes the scoped Prisma operation used by the handler.
        // Invariant: this test still exercises the complete legal-citation projection.
        findFirst: () =>
          Promise.resolve({
            id: "assess-1",
            ownerId: "owner-1",
            runtime: null,
          }),
      },
      assessmentCase: {
        findUniqueOrThrow: () =>
          Promise.resolve({
            assessmentId: "assess-1",
            caseRevision: 3,
            ruleSetVersionId,
          }),
      },
      assessmentHumanRequest: {
        findMany: () =>
          Promise.resolve([
            {
              requestId: "11111111-1111-4111-8111-111111111111",
              assessmentId: "assess-1",
              requestRevision: 1,
              caseRevision: 2,
              status: "OPEN",
              assessmentRuleId: "RULE-CROSS-BORDER",
              criterionIds: ["CRIT-TIA-1"],
              question:
                "Hệ thống có chuyển dữ liệu cá nhân ra nước ngoài không? Contact reviewer@example.com",
              unresolvedFact:
                "Chưa xác định luồng chuyển dữ liệu xuyên biên giới.",
              decisionImpact: [
                "Xác định nghĩa vụ đánh giá tác động chuyển dữ liệu.",
              ],
              resolutionAttempts: ["Đã kiểm tra cấu hình triển khai."],
              controlType: "BOOLEAN",
              choices: [],
              checkpointId: null,
              resolvedFactId: null,
              answers: [],
              dependencies: [],
              factNeed: null,
            },
          ]),
      },
      assessmentRule: {
        findMany: (args: { where: unknown }) => {
          capturedWhere.push(args.where);
          return Promise.resolve([
            {
              assessmentRuleId: "RULE-CROSS-BORDER",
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
                            title: "Luật Bảo vệ dữ liệu cá nhân",
                            sourceUrl:
                              "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                            sourceSha256: "e".repeat(64),
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "91-2025-QH15.pdf",
                            blobSha256: "f".repeat(64),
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
    };

    const prisma = {
      $transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) =>
        fn(mockTx),
    } as never;
    const projectionService = {
      projectDocument: (d: unknown) => Promise.resolve(d),
    } as never;
    const support = new AssessmentHumanRequestSupport();
    const handler = new GetHumanRequestsHandler(prisma, support);

    const res = await handler.execute(
      new GetHumanRequestsQuery(
        "assess-1",
        {
          userId: "owner-1",
          role: AUTH_USER_ROLES.customer,
        } as never,
        "corr-1",
      ),
    );

    expect(capturedWhere[0]).toEqual({
      ruleSetVersionId,
      assessmentRuleId: { in: ["RULE-CROSS-BORDER"] },
    });
    expect(res.caseRevision).toBe(3);
    // Historical authored questions can contain contact values before output redaction was enabled.
    expect(JSON.stringify(res)).not.toContain("reviewer@example.com");
    expect(res.requests).toHaveLength(1);
    expect(res.requests[0]?.legalCitations).toHaveLength(1);
    expect(res.requests[0]?.dependencies[0]?.criterionIds).toEqual([
      "CRIT-TIA-1",
    ]);
    expect(res.requests[0]?.legalCitations?.[0]).toMatchObject({
      documentId: "91-2025-QH15",
      documentNumber: "91/2025/QH15",
      legalSourceVersionId: versionId,
      locator: "art-20::cl-2",
      criterionIds: [],
      citationRole: "RULE_CONTEXT",
      legalRequirementId: "LR-91-20-2",
      legalRequirementTitles: [
        "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
      ],
      sourceSha256: "e".repeat(64),
      contentSha256: chunkSha,
      provenanceVerified: true,
      rawContent: chunkContent,
    });
  });

  it("fails closed when chunk SHA-256 mismatches provenance and merges many-to-many dependencies + requirements", async () => {
    const docRowId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const versionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ruleSetVersionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const validContent =
      "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.";
    const validSha = sha256Ref(validContent);

    const mockTx = {
      assessment: {
        // Why: the read path must scope assessment ownership in SQL.
        // How: supply the scoped lookup while leaving the citation fixtures unchanged.
        // Invariant: provenance mismatch remains the cause of this test's failure branch.
        findFirst: () =>
          Promise.resolve({
            id: "assess-1",
            ownerId: "owner-1",
            runtime: null,
          }),
      },
      assessmentCase: {
        findUniqueOrThrow: () =>
          Promise.resolve({
            assessmentId: "assess-1",
            caseRevision: 4,
            ruleSetVersionId,
          }),
      },
      assessmentHumanRequest: {
        findMany: () =>
          Promise.resolve([
            {
              requestId: "22222222-2222-4222-8222-222222222222",
              assessmentId: "assess-1",
              requestRevision: 1,
              caseRevision: 4,
              status: "OPEN",
              assessmentRuleId: "RULE-PRIMARY",
              criterionIds: ["CRIT-1"],
              question:
                "Doanh nghiệp có chuyển dữ liệu cá nhân ra nước ngoài không?",
              unresolvedFact: "Chưa xác định luồng chuyển dữ liệu.",
              decisionImpact: [
                "Xác định nghĩa vụ đánh giá tác động chuyển dữ liệu.",
              ],
              resolutionAttempts: ["Đã kiểm tra cấu hình triển khai."],
              controlType: "BOOLEAN",
              choices: [],
              checkpointId: null,
              resolvedFactId: null,
              answers: [],
              dependencies: [
                {
                  assessmentRuleId: "RULE-DEP-2",
                  criterionIds: ["CRIT-2"],
                  dependencyRole: "SECONDARY",
                },
              ],
              factNeed: null,
            },
          ]),
      },
      assessmentRule: {
        findMany: () =>
          Promise.resolve([
            {
              assessmentRuleId: "RULE-PRIMARY",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-1",
                    title: "Yêu cầu lập hồ sơ đánh giá tác động",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        contentSha256: validSha,
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-2",
                          contentSha256: validSha,
                          content: validContent,
                          sourceDocument: {
                            id: docRowId,
                            legalSourceVersionId: versionId,
                            documentId: "91-2025-QH15",
                            title: "Luật Bảo vệ dữ liệu cá nhân",
                            sourceUrl: null,
                            sourceSha256: "e".repeat(64),
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "91-2025-QH15.pdf",
                            blobSha256: "f".repeat(64),
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
            {
              assessmentRuleId: "RULE-DEP-2",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-2",
                    title: "Yêu cầu lưu trữ và cập nhật hồ sơ chuyển dữ liệu",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        contentSha256: validSha,
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-2",
                          contentSha256: validSha,
                          content: validContent,
                          sourceDocument: {
                            id: docRowId,
                            legalSourceVersionId: versionId,
                            documentId: "91-2025-QH15",
                            title: "Luật Bảo vệ dữ liệu cá nhân",
                            sourceUrl: null,
                            sourceSha256: "e".repeat(64),
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "91-2025-QH15.pdf",
                            blobSha256: "f".repeat(64),
                          },
                        },
                      },
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-6::pt-a",
                        contentSha256: "0".repeat(64),
                        chunk: {
                          legalSourceVersionId: versionId,
                          documentId: "91-2025-QH15",
                          locator: "art-20::cl-6::pt-a",
                          contentSha256: "0".repeat(64),
                          content: "Nội dung bị sửa đổi không khớp SHA-256.",
                          sourceDocument: {
                            id: docRowId,
                            legalSourceVersionId: versionId,
                            documentId: "91-2025-QH15",
                            title: "Luật Bảo vệ dữ liệu cá nhân",
                            sourceUrl: null,
                            sourceSha256: "e".repeat(64),
                            sourceEffectStatus: "EFFECTIVE",
                            effectiveDate: new Date("2026-01-01T00:00:00Z"),
                            originalFileName: "91-2025-QH15.pdf",
                            blobSha256: "f".repeat(64),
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
    };

    const prisma = {
      $transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) =>
        fn(mockTx),
    } as never;
    const projectionService = {
      projectDocument: (d: unknown) => Promise.resolve(d),
    } as never;
    const support = new AssessmentHumanRequestSupport();
    const handler = new GetHumanRequestsHandler(prisma, support);

    const res = await handler.execute(
      new GetHumanRequestsQuery(
        "assess-1",
        {
          userId: "owner-1",
          role: AUTH_USER_ROLES.customer,
        } as never,
        "corr-merge",
      ),
    );

    const citations = res.requests[0]?.legalCitations ?? [];
    expect(citations).toHaveLength(2);
    const mergedValid = citations.find((c) => c.locator === "art-20::cl-2");
    expect(mergedValid).toMatchObject({
      provenanceVerified: true,
      rawContent: validContent,
      citationRole: "RULE_CONTEXT",
    });
    expect(mergedValid?.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          assessmentRuleId: "RULE-PRIMARY",
          legalRequirementId: "LR-1",
          criterionIds: [],
          citationRole: "RULE_CONTEXT",
        }),
        expect.objectContaining({
          assessmentRuleId: "RULE-DEP-2",
          legalRequirementId: "LR-2",
          criterionIds: [],
          citationRole: "RULE_CONTEXT",
        }),
      ]),
    );
    expect(mergedValid?.criterionIds).toEqual([]);
    expect(mergedValid?.legalRequirementTitles).toEqual(
      expect.arrayContaining([
        "Yêu cầu lập hồ sơ đánh giá tác động",
        "Yêu cầu lưu trữ và cập nhật hồ sơ chuyển dữ liệu",
      ]),
    );
    const tampered = citations.find((c) => c.locator === "art-20::cl-6::pt-a");
    expect(tampered).toMatchObject({
      provenanceVerified: false,
      rawContent: null,
      citationRole: "RULE_CONTEXT",
    });
  });

  it("denies cross-tenant actor with 404 before reading AssessmentCase or citations", async () => {
    const mockTx = {
      assessment: {
        // Why: a foreign owner must never be hydrated by the scoped query.
        // How: model Prisma returning no row for the foreign actor.
        // Invariant: case and citation reads remain unreachable after the 404.
        findFirst: () => Promise.resolve(null),
      },
      assessmentCase: {
        findUniqueOrThrow: () =>
          Promise.reject(new Error("MUST_NOT_REACH_CASE_READ")),
      },
    };
    const prisma = {
      $transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) =>
        fn(mockTx),
    } as never;
    const support = new AssessmentHumanRequestSupport();
    const handler = new GetHumanRequestsHandler(prisma, support);

    await expect(
      handler.execute(
        new GetHumanRequestsQuery(
          "assess-1",
          {
            userId: "other-tenant-user",
            role: AUTH_USER_ROLES.customer,
          } as never,
          "corr-2",
        ),
      ),
    ).rejects.toThrow(HttpException);

    try {
      await handler.execute(
        new GetHumanRequestsQuery(
          "assess-1",
          {
            userId: "other-tenant-user",
            role: AUTH_USER_ROLES.customer,
          } as never,
          "corr-2",
        ),
      );
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    }
  });
});
