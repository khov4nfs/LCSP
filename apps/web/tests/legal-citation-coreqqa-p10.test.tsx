import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assessmentHumanRequestViewSchema } from "@lcsp/contracts/assessment-domain";
import { buildLegalRulePresentationModel } from "../src/features/assessment-runtime/utils/legal-rule-presentation";

const rawViewerPath = new URL(
  "../src/features/assessment-runtime/components/molecules/raw-legal-rule-viewer.tsx",
  import.meta.url,
);
const questionTurnPath = new URL(
  "../src/features/assessment-runtime/components/molecules/conversation-question-turn.tsx",
  import.meta.url,
);
const legalRuleOutputPath = new URL(
  "../src/features/assessment-runtime/components/organisms/legal-rule-output.tsx",
  import.meta.url,
);

test("P10 AC1/AC2: buildLegalRulePresentationModel supports multiple Vietnamese citations and never fabricates missing sources", () => {
  const baseTurn = {
    kind: "DECISION" as const,
    id: "dec-1",
    decisionId: "11111111-1111-4111-8111-111111111111",
    assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
    concept: "Cross-border personal data transfer impact assessment",
    record: {
      decisionId: "11111111-1111-4111-8111-111111111111",
      assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
      decision: {
        assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
        applicability: "APPLICABLE" as const,
        compliance: "NON_COMPLIANT" as const,
        rationale: "Transfer impact assessment dossier is missing.",
        references: [],
        criteria: [],
        applicabilityBasis: [],
      },
    },
  };

  // Multiple pinned Vietnamese legal citations
  const multiModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: {
      ruleSetVersionId: "rsv-vn-1",
      rules: [
        {
          assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
          concept: "Cross-border personal data transfer impact assessment",
          summary: "Requires transfer impact assessment under Law 91/2025/QH15.",
          legalRequirements: [
            {
              legalRequirementId: "LR-1",
              title: "Article 20(2) Transfer Impact Assessment",
              sources: [
                { documentId: "91-2025-QH15", locator: "art-20::cl-2" },
                { documentId: "134-2025-QH15", locator: "art-11::cl-1" },
              ],
            },
          ],
        },
      ],
    } as never,
    library: {
      documents: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          documentId: "91-2025-QH15",
          title: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
          sourceUrl: "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
          sourceEffectStatus: "EFFECTIVE",
          effectiveDate: "2026-01-01",
          hasOriginal: true,
        },
      ],
    } as never,
  });

  assert.equal(multiModel.citations.length, 2);
  assert.equal(multiModel.citations[0]?.documentId, "91-2025-QH15");
  assert.equal(multiModel.citations[0]?.locator, "art-20::cl-2");
  assert.equal(multiModel.citations[1]?.documentId, "134-2025-QH15");
  assert.equal(multiModel.citations[1]?.locator, "art-11::cl-1");

  // Missing legal sources yields empty citations[] without leaking engineering rule ID as citation
  const missingModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: null,
    library: null,
  });
  assert.deepEqual(missingModel.citations, []);
});

test("P10 AC1/AC2: human request contract accepts pinned Vietnamese legalCitations and empty [] when absent", () => {
  const baseRequest = {
    requestId: "33333333-3333-4333-8333-333333333333",
    requestRevision: 1,
    openedCaseRevision: 2,
    status: "OPEN" as const,
    assessmentRuleId: "RULE-CROSS-BORDER",
    criterionIds: ["CRIT-1"],
    question: "Hệ thống có chuyển dữ liệu cá nhân ra nước ngoài không?",
    unresolvedFact: "Chưa xác định luồng chuyển dữ liệu xuyên biên giới.",
    decisionImpact: ["Xác định nghĩa vụ lập hồ sơ đánh giá tác động theo Điều 20 Khoản 2."],
    resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
    controlType: "BOOLEAN" as const,
    choices: [],
    checkpointId: null,
    resolvedFactId: null,
    answers: [],
  };

  const withCitation = assessmentHumanRequestViewSchema.parse({
    ...baseRequest,
    legalCitations: [
      {
        documentId: "91-2025-QH15",
        documentTitle: "Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15",
        documentNumber: "91/2025/QH15",
        documentRowId: "44444444-4444-4444-8444-444444444444",
        locator: "art-20::cl-2",
        sourceUrl: "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
        effectiveStatus: "EFFECTIVE",
        effectiveDate: "2026-01-01",
        hasOriginal: true,
        rawContent: "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
        contentSha256: "a".repeat(64),
      },
    ],
  });
  assert.equal(withCitation.legalCitations?.length, 1);
  assert.equal(withCitation.legalCitations?.[0]?.locator, "art-20::cl-2");

  const withoutCitation = assessmentHumanRequestViewSchema.parse(baseRequest);
  assert.equal(withoutCitation.legalCitations, undefined);
});

test("P10 AC3: reusable citation viewer uses unique heading IDs, explicit missing-source status, and shared reuse across HITL and Findings", async () => {
  const [viewerSrc, questionSrc, outputSrc] = await Promise.all([
    readFile(rawViewerPath, "utf8"),
    readFile(questionTurnPath, "utf8"),
    readFile(legalRuleOutputPath, "utf8"),
  ]);

  // Unique per-instance heading ID (no duplicate id="raw-legal-rule-title" for multi-citation/multi-rule)
  assert.match(viewerSrc, /useId\(\)/);
  assert.doesNotMatch(viewerSrc, /id="raw-legal-rule-title"/);
  assert.match(viewerSrc, /data-citation-status=\{isPinned \? "PINNED" : "MISSING"\}/);
  assert.match(viewerSrc, /decision\.missingLegalCitationBody/);

  // Reused in HITL question turn with explicit missing-citation fallback
  assert.match(questionSrc, /OriginalLegalExcerpt/);
  assert.match(questionSrc, /request\.legalCitations/);
  assert.match(questionSrc, /data-citation-status="MISSING"/);
  assert.match(questionSrc, /question\.missingLegalBasis/);

  // Reused in Findings output for multiple citations + explicit missing-citation fallback
  assert.match(outputSrc, /model\.citations\.map/);
  assert.match(outputSrc, /data-citation-status="MISSING"/);
});
