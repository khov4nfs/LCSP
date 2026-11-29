import { HttpException, HttpStatus } from "@nestjs/common";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { AssessmentHumanRequestSupport } from "../../../infrastructure/persistence/assessment-human-request-support.service.js";
import { GetHumanRequestsHandler } from "./get-human-requests.handler.js";
import { GetHumanRequestsQuery } from "./get-human-requests.query.js";

describe("GetHumanRequestsHandler (P10 read model + BOLA)", () => {
  it("uses AssessmentCase.ruleSetVersionId, binds dependency criterionIds, and returns pinned citations", async () => {
    const docRowId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const versionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ruleSetVersionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const capturedWhere: unknown[] = [];

    const mockTx = {
      assessment: {
        findUnique: async () => ({
          id: "assess-1",
          ownerId: "owner-1",
          runtime: null,
        }),
      },
      assessmentCase: {
        findUniqueOrThrow: async () => ({
          assessmentId: "assess-1",
          caseRevision: 3,
          ruleSetVersionId,
        }),
      },
      assessmentHumanRequest: {
        findMany: async () => [
          {
            requestId: "11111111-1111-4111-8111-111111111111",
            assessmentId: "assess-1",
            requestRevision: 1,
            caseRevision: 2,
            status: "OPEN",
            assessmentRuleId: "RULE-CROSS-BORDER",
            criterionIds: ["CRIT-TIA-1"],
            question: "Hệ thống có chuyển dữ liệu cá nhân ra nước ngoài không?",
            unresolvedFact: "Chưa xác định luồng chuyển dữ liệu xuyên biên giới.",
            decisionImpact: ["Xác định nghĩa vụ đánh giá tác động chuyển dữ liệu."],
            resolutionAttempts: ["Đã kiểm tra cấu hình triển khai."],
            controlType: "BOOLEAN",
            choices: [],
            checkpointId: null,
            resolvedFactId: null,
            answers: [],
            dependencies: [],
            factNeed: null,
          },
        ],
      },
      assessmentRule: {
        findMany: async (args: { where: unknown }) => {
          capturedWhere.push(args.where);
          return [
            {
              assessmentRuleId: "RULE-CROSS-BORDER",
              legalRequirementLinks: [
                {
                  legalRequirement: {
                    legalRequirementId: "LR-91-20-2",
                    title: "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
                    provenance: [
                      {
                        legalSourceVersionId: versionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-2",
                        contentSha256: "d".repeat(64),
                        chunk: {
                          content:
                            "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
                          sourceDocument: {
                            id: docRowId,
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
          ];
        },
      },
    };

    const prisma = {
      $transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) => fn(mockTx),
    } as never;
    const projectionService = { projectDocument: async (d: unknown) => d } as never;
    const support = new AssessmentHumanRequestSupport(projectionService);
    const handler = new GetHumanRequestsHandler(prisma, support);

    const res = await handler.execute(
      new GetHumanRequestsQuery("assess-1", {
        userId: "owner-1",
        role: AUTH_USER_ROLES.customer,
      } as never, "corr-1"),
    );

    expect(capturedWhere[0]).toEqual({
      ruleSetVersionId,
      assessmentRuleId: { in: ["RULE-CROSS-BORDER"] },
    });
    expect(res.caseRevision).toBe(3);
    expect(res.requests).toHaveLength(1);
    expect(res.requests[0]?.legalCitations).toHaveLength(1);
    expect(res.requests[0]?.legalCitations?.[0]).toMatchObject({
      documentId: "91-2025-QH15",
      documentNumber: "91/2025/QH15",
      legalSourceVersionId: versionId,
      locator: "art-20::cl-2",
      criterionIds: ["CRIT-TIA-1"],
      legalRequirementId: "LR-91-20-2",
      sourceSha256: "e".repeat(64),
      contentSha256: "d".repeat(64),
    });
  });

  it("denies cross-tenant actor with 404 before reading AssessmentCase or citations", async () => {
    const mockTx = {
      assessment: {
        findUnique: async () => ({
          id: "assess-1",
          ownerId: "owner-1",
          runtime: null,
        }),
      },
      assessmentCase: {
        findUniqueOrThrow: async () => {
          throw new Error("MUST_NOT_REACH_CASE_READ");
        },
      },
    };
    const prisma = {
      $transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) => fn(mockTx),
    } as never;
    const support = new AssessmentHumanRequestSupport({} as never);
    const handler = new GetHumanRequestsHandler(prisma, support);

    await expect(
      handler.execute(
        new GetHumanRequestsQuery("assess-1", {
          userId: "other-tenant-user",
          role: AUTH_USER_ROLES.customer,
        } as never, "corr-2"),
      ),
    ).rejects.toThrow(HttpException);

    try {
      await handler.execute(
        new GetHumanRequestsQuery("assess-1", {
          userId: "other-tenant-user",
          role: AUTH_USER_ROLES.customer,
        } as never, "corr-2"),
      );
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    }
  });
});
