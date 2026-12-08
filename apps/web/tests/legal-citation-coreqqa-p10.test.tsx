import { assessmentHumanRequestViewSchema } from "@lcsp/contracts/assessment-domain";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationQuestionTurn } from "../src/features/assessment-runtime/components/molecules/conversation-question-turn";
import { HumanRequestLegalBasis } from "../src/features/assessment-runtime/components/molecules/human-request-legal-basis";
import { RawLegalRuleViewer } from "../src/features/assessment-runtime/components/molecules/raw-legal-rule-viewer";
import { FindingDetailPanel } from "../src/features/assessment-runtime/components/organisms/finding-detail-panel";
import { ruleAuditKeys } from "../src/lib/api/rule-audit-queries";
import { CONVERSATION_TURN_KINDS } from "../src/features/assessment-runtime/types/conversation.types";
import { formatAppMessage } from "../src/lib/i18n";
import { getAppLocaleSnapshot, setAppLocale } from "../src/lib/locale";
import {
  buildLegalRulePresentationModel,
  formatHumanReadableLocator,
  normalizeLegalExcerptForDisplay,
} from "../src/features/assessment-runtime/utils/legal-rule-presentation";

function renderWithQuery(node: React.ReactElement): string {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return renderToStaticMarkup(
    React.createElement(QueryClientProvider, { client: qc }, node),
  );
}

test("P10 AC1/AC2: buildLegalRulePresentationModel preserves multi-citation order and never fabricates missing sources", () => {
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

  const multiModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: {
      ruleSetVersionId: "rsv-vn-1",
      rules: [
        {
          assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
          concept: "Cross-border personal data transfer impact assessment",
          summary:
            "Requires transfer impact assessment under Law 91/2025/QH15.",
          legalRequirements: [
            {
              legalRequirementId: "LR-1",
              title: "Article 20(2) Transfer Impact Assessment",
              sources: [
                { documentId: "91-2025-QH15", locator: "art-20::cl-2" },
                { documentId: "91-2025-QH15", locator: "art-20::cl-6::pt-a" },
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
          title: "Luật Bảo vệ dữ liệu cá nhân",
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
          sourceEffectStatus: "EFFECTIVE",
          effectiveDate: "2026-01-01",
          hasOriginal: true,
        },
      ],
    } as never,
  });

  assert.equal(multiModel.citations.length, 2);
  assert.equal(multiModel.citations[0]?.locator, "art-20::cl-2");
  assert.equal(multiModel.citations[1]?.locator, "art-20::cl-6::pt-a");
  // Findings catalog has no verbatim chunk body, so rawContent remains null (never promoted to PINNED)
  assert.equal(multiModel.citations[0]?.rawContent, null);

  const missingModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: null,
    library: null,
  });
  assert.deepEqual(missingModel.citations, []);

  // Historical assessment pinned to v1 must not bind active v2 documentRowId/sourceUrl
  const historicalMismatchModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: {
      ruleSetVersionId: "rsv-vn-1",
      rules: [
        {
          assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
          concept: "Cross-border personal data transfer impact assessment",
          summary:
            "Requires transfer impact assessment under Law 91/2025/QH15.",
          legalRequirements: [
            {
              legalRequirementId: "LR-1",
              title: "Article 20(2) Transfer Impact Assessment",
              sources: [
                {
                  documentId: "91-2025-QH15",
                  locator: "art-20::cl-2",
                  legalSourceVersionId: "version-v1-pinned",
                },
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
          legalSourceVersionId: "version-v2-active",
          title: "Luật Bảo vệ dữ liệu cá nhân",
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
          sourceEffectStatus: "EFFECTIVE",
          effectiveDate: "2026-01-01",
          hasOriginal: true,
        },
      ],
    } as never,
  });
  assert.equal(historicalMismatchModel.citations[0]?.documentRowId, null);
  assert.equal(historicalMismatchModel.citations[0]?.sourceUrl, null);
});

test("P10 P1-02: normalizeLegalExcerptForDisplay strips Cong Bao headers, preserves ambiguous spacing, and formatHumanReadableLocator formats locators", () => {
  const dirty =
    "CÔNG BÁO/Số 1234 + 1235/Ngày 29-7-2025 11\n2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới (A B C) và a n h a i.";
  const cleaned = normalizeLegalExcerptForDisplay(dirty);
  assert.doesNotMatch(cleaned, /CÔNG BÁO\/Số/);
  assert.match(cleaned, /^2\. Cơ quan, tổ chức, cá nhân/);
  // Negative controls: separated enumeration/abbreviations and ambiguous word boundaries are preserved verbatim
  assert.match(cleaned, /\(A B C\)/);
  assert.match(cleaned, /a n h a i/);

  assert.equal(formatHumanReadableLocator("art-20::cl-2"), "Điều 20, Khoản 2");
  assert.equal(
    formatHumanReadableLocator("art-20::cl-6::pt-a"),
    "Điều 20, Khoản 6, Điểm a",
  );
});

test("P10 P1-01/P1-04: buildLegalRulePresentationModel surfaces verified Findings citations from catalog", () => {
  const baseTurn = {
    kind: "DECISION" as const,
    id: "dec-2",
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
  const verifiedFindingsModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: {
      ruleSetVersionId: "rsv-vn-1",
      rules: [
        {
          assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
          concept: "Cross-border personal data transfer impact assessment",
          summary:
            "Requires transfer impact assessment under Law 91/2025/QH15.",
          legalRequirements: [
            {
              legalRequirementId: "LR-1",
              title: "Article 20(2) Transfer Impact Assessment",
              sources: [
                {
                  documentId: "91-2025-QH15",
                  locator: "art-20::cl-2",
                  documentRowId: "22222222-2222-4222-8222-222222222222",
                  documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
                  documentNumber: "91/2025/QH15",
                  legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
                  sourceUrl:
                    "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                  effectiveStatus: "EFFECTIVE",
                  effectiveDate: "2026-01-01",
                  hasOriginal: true,
                  rawContent:
                    "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới...",
                  contentSha256: `sha256:${"a".repeat(64)}`,
                  provenanceVerified: true,
                },
              ],
            },
          ],
        },
      ],
    } as never,
    library: null,
  });
  assert.equal(verifiedFindingsModel.citations[0]?.provenanceVerified, true);
  assert.match(
    verifiedFindingsModel.citations[0]?.rawContent ?? "",
    /^2\. Cơ quan/,
  );
  assert.equal(
    verifiedFindingsModel.citations[0]?.contentSha256,
    `sha256:${"a".repeat(64)}`,
  );

  // Rejected canonical projection (provenanceVerified=false) must not coalesce active-library metadata
  const rejectedFindingsModel = buildLegalRulePresentationModel({
    turn: baseTurn as never,
    catalog: {
      ruleSetVersionId: "rsv-vn-1",
      rules: [
        {
          assessmentRuleId: "INTERNAL_RULE_CROSS_BORDER_01",
          concept: "Cross-border personal data transfer impact assessment",
          summary:
            "Requires transfer impact assessment under Law 91/2025/QH15.",
          legalRequirements: [
            {
              legalRequirementId: "LR-1",
              title: "Article 20(2) Transfer Impact Assessment",
              sources: [
                {
                  documentId: "91-2025-QH15",
                  locator: "art-20::cl-2",
                  provenanceVerified: false,
                  rawContent: null,
                  contentSha256: `sha256:${"0".repeat(64)}`,
                },
              ],
            },
          ],
        },
      ],
    } as never,
    library: {
      versionId: "55555555-5555-4555-8555-555555555555",
      documents: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          documentId: "91-2025-QH15",
          title: "Luật Bảo vệ dữ liệu cá nhân",
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
          sourceEffectStatus: "EFFECTIVE",
          effectiveDate: "2026-01-01",
          hasOriginal: true,
        },
      ],
    } as never,
    provenance: {
      pins: {
        ruleSet: {
          legalSourceVersion: "55555555-5555-4555-8555-555555555555",
        },
      },
    } as never,
  });
  assert.equal(rejectedFindingsModel.citations[0]?.provenanceVerified, false);
  assert.equal(rejectedFindingsModel.citations[0]?.documentRowId, null);
  assert.equal(rejectedFindingsModel.citations[0]?.sourceUrl, null);
  assert.equal(rejectedFindingsModel.citations[0]?.hasOriginal, false);
});

test("P10 Findings keeps the verified exception accessible when the duty is unverified", () => {
  const assessmentId = "99999999-9999-4999-8999-999999999999";
  const documentRowId = "22222222-2222-4222-8222-222222222222";
  const assessmentRuleId = "INTERNAL_FINDING_RULE";
  const turn = {
    decisionId: "decision-1",
    assessmentRuleId,
    record: {
      assessmentId,
      assessmentRuleId,
      decision: { compliance: "NON_COMPLIANT", rationale: "Fixture finding", references: [], criteria: [] },
    },
  };
  const source = {
    documentId: "91-2025-QH15",
    documentTitle: "Personal Data Protection Law",
    documentRowId,
    legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
    contentSha256: "a".repeat(64),
    hasOriginal: true,
  };
  for (const [provenanceVerified, hasParents, hasMatchingDigest] of [[true, true, true], [true, false, true], [true, false, false], [false, false, true]]) {
    const qc = new QueryClient();
    // Supply both citations in one pinned catalog response to exercise the actual Finding detail.
    qc.setQueryData([...ruleAuditKeys.catalog(assessmentId), getAppLocaleSnapshot()], {
      rules: [{
        assessmentRuleId,
        concept: "Cross-border transfer",
        legalRequirements: [{
          title: "Transfer impact and exceptions",
          sources: [
            { ...source, locator: "art-20::cl-2::pt-c", rawContent: "Duty passage", provenanceVerified },
            { ...source, locator: "art-20::cl-6", rawContent: "Exception passage", provenanceVerified: true },
          ],
        }],
      }],
    });
    // Prime only the assessment-scoped exact parent reads, as a warm browser cache would.
    if (hasParents) for (const [locator, content] of [["art-20", "Article heading from the pinned source"], ["art-20::cl-2", "Clause lead-in from the pinned source"]]) {
      qc.setQueryData(["assessments", assessmentId, "legal-sources", documentRowId, "chunks", 1, 1, locator], { chunks: { items: [{ locator, content }] } });
    }
    const leaf = "art-20::cl-2::pt-c";
    qc.setQueryData(["assessments", assessmentId, "legal-sources", documentRowId, "chunks", 1, 1, leaf], {
      chunks: { items: [{
        locator: leaf,
        contentSha256: hasMatchingDigest ? source.contentSha256 : "different-digest",
        hierarchy: {
          articleTitle: "Article title from point metadata",
          clauseLeadIn: "Clause lead-in from point metadata",
        },
      }] },
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <FindingDetailPanel turn={turn as never} />
      </QueryClientProvider>,
    );
    assert.match(html, /Additional legal sources|Nguồn pháp lý bổ sung/);
    assert.match(html, /Exception passage/);
    assert.match(html, /Transfer impact and exceptions/);
    assert.ok(html.includes(`/laws/${documentRowId}?locator=art-20%3A%3Acl-6&amp;assessmentId=${assessmentId}`));
    if (provenanceVerified) {
      if (hasParents) {
        assert.match(html, /Article heading from the pinned source[\s\S]*Clause lead-in from the pinned source[\s\S]*Duty passage/);
      } else if (hasMatchingDigest) {
        assert.match(html, /Article title from point metadata[\s\S]*Clause lead-in from point metadata[\s\S]*Duty passage/);
      } else {
        assert.doesNotMatch(html, /from point metadata/);
      }
      assert.match(html, /Point c|Điểm c/);
      assert.match(html, /locator=art-20%3A%3Acl-2%3A%3Apt-c/);
    } else {
      assert.match(html, /data-citation-status="UNVERIFIED"/);
      assert.doesNotMatch(html, /from point metadata|Article heading from the pinned source|Clause lead-in from the pinned source|Duty passage|locator=art-20%3A%3Acl-2%3A%3Apt-c/);
    }
    assert.doesNotMatch(html, /a{64}/);
  }
});

test("P10 P0-02/P1-01: RawLegalRuleViewer renders distinct PINNED, PARTIAL, and MISSING states with unique heading IDs and aria-controls", () => {
  const pinnedHtml = renderWithQuery(
    React.createElement(RawLegalRuleViewer, {
      documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
      documentNumber: "91/2025/QH15",
      locator: "art-20::cl-2",
      documentRowId: "22222222-2222-4222-8222-222222222222",
      assessmentId: "99999999-9999-4999-8999-999999999999",
      legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
      sourceUrl:
        "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
      effectiveStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      hasOriginal: true,
      provenanceVerified: true,
      citationRole: "RULE_CONTEXT",
      rawContent:
        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới.",
      contentSha256: "a".repeat(64),
      allowLibraryFallback: false,
    }),
  );
  assert.match(pinnedHtml, /data-citation-status="PINNED"/);
  assert.match(pinnedHtml, /91\/2025\/QH15/);
  assert.match(pinnedHtml, /Điều 20, Khoản 2/);
  assert.match(
    pinnedHtml,
    /\?locator=art-20%3A%3Acl-2&amp;assessmentId=99999999-9999-4999-8999-999999999999/,
  );
  assert.match(pinnedHtml, /Ngữ cảnh quy định liên quan/);
  assert.doesNotMatch(pinnedHtml, />EFFECTIVE</);

  // Unverified rawContent (provenanceVerified=false) must fail closed to UNVERIFIED and withhold sourceUrl/deepLinkHref
  const unverifiedHtml = renderWithQuery(
    React.createElement(RawLegalRuleViewer, {
      documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
      documentNumber: "91/2025/QH15",
      locator: "art-20::cl-2",
      documentRowId: "22222222-2222-4222-8222-222222222222",
      legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
      sourceUrl: "https://evil-mismatched.example.com/doc",
      effectiveStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      hasOriginal: true,
      provenanceVerified: false,
      rawContent: "Unverified body must not be treated as pinned",
      contentSha256: `sha256:${"a".repeat(64)}`,
      allowLibraryFallback: false,
    }),
  );
  assert.match(unverifiedHtml, /data-citation-status="UNVERIFIED"/);
  assert.doesNotMatch(unverifiedHtml, /data-citation-status="PINNED"/);
  assert.doesNotMatch(
    unverifiedHtml,
    /Unverified body must not be treated as pinned/,
  );
  assert.doesNotMatch(unverifiedHtml, /evil-mismatched\.example\.com/);
  assert.doesNotMatch(unverifiedHtml, /\/laws\/22222222/);

  // Partial citation: documentRowId exists without verbatim rawContent and allowLibraryFallback=false -> PARTIAL, never PINNED
  const partialHtml = renderWithQuery(
    React.createElement(RawLegalRuleViewer, {
      documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
      documentNumber: "91/2025/QH15",
      locator: "art-20::cl-2",
      documentRowId: "22222222-2222-4222-8222-222222222222",
      sourceUrl: null,
      effectiveStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      hasOriginal: false,
      rawContent: null,
      allowLibraryFallback: false,
    }),
  );
  assert.match(partialHtml, /data-citation-status="PARTIAL"/);
  assert.doesNotMatch(partialHtml, /data-citation-status="PINNED"/);

  // Missing citation: neither rawContent nor documentRowId -> MISSING
  const missingHtml = renderWithQuery(
    React.createElement(RawLegalRuleViewer, {
      documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
      documentNumber: null,
      locator: "art-20::cl-2",
      documentRowId: null,
      sourceUrl: null,
      effectiveStatus: null,
      effectiveDate: null,
      hasOriginal: false,
      rawContent: null,
      allowLibraryFallback: false,
    }),
  );
  assert.match(missingHtml, /data-citation-status="MISSING"/);

  // Multiple rendered viewers produce unique aria-labelledby IDs
  const twoHtml = renderWithQuery(
    React.createElement(
      "div",
      null,
      React.createElement(RawLegalRuleViewer, {
        documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
        documentNumber: "91/2025/QH15",
        locator: "art-20::cl-2",
        documentRowId: null,
        sourceUrl: null,
        effectiveStatus: "EFFECTIVE",
        effectiveDate: "2026-01-01",
        hasOriginal: false,
        rawContent: "Đoạn 1",
      }),
      React.createElement(RawLegalRuleViewer, {
        documentTitle: "Luật Trí tuệ nhân tạo",
        documentNumber: "134/2025/QH15",
        locator: "art-11::cl-1",
        documentRowId: null,
        sourceUrl: null,
        effectiveStatus: "EFFECTIVE",
        effectiveDate: "2026-03-01",
        hasOriginal: false,
        rawContent: "Đoạn 2",
      }),
    ),
  );
  const ids = [...twoHtml.matchAll(/aria-labelledby="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});

test("P10 AC1/AC2: ConversationQuestionTurn renders pinned Vietnamese citations or explicit MISSING state", () => {
  const reqWithCitations = assessmentHumanRequestViewSchema.parse({
    requestId: "33333333-3333-4333-8333-333333333333",
    requestRevision: 1,
    openedCaseRevision: 2,
    status: "OPEN",
    assessmentRuleId: "RULE-CROSS-BORDER",
    criterionIds: ["CRIT-TIA-1"],
    question: "Hệ thống có chuyển dữ liệu cá nhân ra nước ngoài không?",
    unresolvedFact: "Chưa xác định luồng chuyển dữ liệu xuyên biên giới.",
    decisionImpact: [
      "Xác định nghĩa vụ lập hồ sơ đánh giá tác động theo Điều 20 Khoản 2.",
    ],
    resolutionAttempts: ["Đã kiểm tra cấu hình dịch vụ API."],
    controlType: "BOOLEAN",
    choices: [],
    checkpointId: null,
    resolvedFactId: null,
    answers: [],
    legalCitations: [
      {
        documentId: "91-2025-QH15",
        documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
        documentNumber: "91/2025/QH15",
        documentRowId: "44444444-4444-4444-8444-444444444444",
        legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
        locator: "art-20::cl-2",
        sourceUrl:
          "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
        effectiveStatus: "EFFECTIVE",
        effectiveDate: "2026-01-01",
        hasOriginal: true,
        provenanceVerified: true,
        rawContent:
          "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
        contentSha256: "a".repeat(64),
        sourceSha256: "b".repeat(64),
        assessmentRuleId: "RULE-CROSS-BORDER",
        criterionIds: ["CRIT-TIA-1"],
        legalRequirementId: "LR-91-20-2",
        legalRequirementTitle:
          "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
        legalRequirementTitles: [
          "Đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới",
        ],
      },
    ],
  });

  const withHtml = renderWithQuery(
    React.createElement(ConversationQuestionTurn, {
      turn: {
        kind: CONVERSATION_TURN_KINDS.QUESTION,
        id: "q-1",
        sequence: 1,
        at: "2026-01-01T00:00:00Z",
        request: reqWithCitations,
        open: true,
      },
      pending: false,
      failed: false,
      onAnswer: () => {},
    }),
  );
  assert.match(withHtml, /data-citation-status="PINNED"/);
  assert.match(withHtml, /Điều 20, Khoản 2/);
  // Internal criterionIds must not leak into customer-facing citation details
  assert.doesNotMatch(withHtml, /CRIT-TIA-1/);

  const reqEmpty = assessmentHumanRequestViewSchema.parse({
    ...reqWithCitations,
    legalCitations: [],
  });
  const emptyHtml = renderWithQuery(
    React.createElement(ConversationQuestionTurn, {
      turn: {
        kind: CONVERSATION_TURN_KINDS.QUESTION,
        id: "q-2",
        sequence: 2,
        at: "2026-01-01T00:00:01Z",
        request: reqEmpty,
        open: true,
      },
      pending: false,
      failed: false,
      onAnswer: () => {},
    }),
  );
  assert.match(emptyHtml, /data-citation-status="MISSING"/);
});

test("P10 P1-01: Customer UI hides raw locators, SHA-256 digests, version UUIDs, and rule IDs in both EN and VI", () => {
  const html = renderWithQuery(
    React.createElement(RawLegalRuleViewer, {
      documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
      documentNumber: "91/2025/QH15",
      locator: "art-20::cl-2",
      documentRowId: "22222222-2222-4222-8222-222222222222",
      assessmentId: "99999999-9999-4999-8999-999999999999",
      legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
      sourceUrl:
        "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
      effectiveStatus: "EFFECTIVE",
      effectiveDate: "2026-01-01",
      hasOriginal: true,
      provenanceVerified: true,
      citationRole: "RULE_CONTEXT",
      rawContent:
        "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
      contentSha256: `sha256:${"a".repeat(64)}`,
      sourceSha256: `sha256:${"b".repeat(64)}`,
      legalRequirementTitles: [
        "Lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
      ],
    }),
  );

  // Human-readable legal labels must be present in both EN and VI locales
  for (const locale of ["en", "vi"] as const) {
    setAppLocale(locale);
    const localizedHtml = renderWithQuery(
      React.createElement(RawLegalRuleViewer, {
        documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
        documentNumber: "91/2025/QH15",
        locator: "art-20::cl-2",
        documentRowId: "22222222-2222-4222-8222-222222222222",
        assessmentId: "99999999-9999-4999-8999-999999999999",
        legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
        sourceUrl:
          "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
        effectiveStatus: "EFFECTIVE",
        effectiveDate: "2026-01-01",
        hasOriginal: true,
        provenanceVerified: true,
        citationRole: "RULE_CONTEXT",
        rawContent:
          "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới phải lập hồ sơ đánh giá tác động.",
        contentSha256: `sha256:${"a".repeat(64)}`,
        sourceSha256: `sha256:${"b".repeat(64)}`,
        legalRequirementTitles: [
          "Lập hồ sơ đánh giá tác động chuyển dữ liệu xuyên biên giới",
        ],
      }),
    );
    assert.match(localizedHtml, /91\/2025\/QH15/);
    assert.match(localizedHtml, /Điều 20, Khoản 2/);
    assert.doesNotMatch(localizedHtml, /sha256:/);
    assert.doesNotMatch(localizedHtml, /55555555-5555-4555-8555-555555555555/);
    assert.doesNotMatch(localizedHtml, />art-20::cl-2</);
    assert.doesNotMatch(localizedHtml, /contentSha256|sourceSha256|versionId:/);
    assert.equal(formatHumanReadableLocator("part-2"), "Phần 2");
    const expectedMissingProvision =
      locale === "en"
        ? "Provision not yet specified"
        : "Chưa xác định được điều khoản";
    assert.equal(
      formatHumanReadableLocator("unknown-seg::xyz"),
      expectedMissingProvision,
    );
    // Malformed recognized-prefix negative controls must fail closed without exposing UUIDs or hashes
    assert.equal(
      formatHumanReadableLocator("art-550e8400-e29b-41d4-a716-446655440000"),
      expectedMissingProvision,
    );
    assert.equal(
      formatHumanReadableLocator(`cl-sha256:${"a".repeat(64)}`),
      expectedMissingProvision,
    );
    assert.equal(
      formatHumanReadableLocator("art-20::cl-sha256:deadbeef"),
      expectedMissingProvision,
    );
    const missingTargetMsg = formatAppMessage(
      "pages.assessmentConversation.decision.locatorTargetMissing",
      { locator: formatHumanReadableLocator("art-99::cl-9") },
    );
    assert.match(missingTargetMsg, /Điều 99, Khoản 9/);
    assert.doesNotMatch(missingTargetMsg, /art-99::cl-9/);
  }
  setAppLocale("en");

  // Verified pinned primarySource.documentTitle must be preferred over generic fallback even without library match
  const pinnedTitleModel = buildLegalRulePresentationModel({
    turn: {
      kind: CONVERSATION_TURN_KINDS.DECISION,
      id: "d-pinned-title",
      sequence: 1,
      at: "2026-01-01T00:00:00Z",
      assessmentRuleId: "RULE-21",
      record: {
        decisionId: "44444444-4444-4444-8444-444444444445",
        assessmentId: "99999999-9999-4999-8999-999999999999",
        assessmentRuleId: "RULE-21",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        createdAt: "2026-01-01T00:00:00Z",
        decision: {
          assessmentRuleId: "RULE-21",
          assessmentRuleVersion: "1.0.0",
          scopeId: "ASSESSMENT",
          ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
          repositorySnapshotId: "22222222-2222-4222-8222-222222222222",
          repositoryCommit: "0".repeat(40),
          caseRevision: 1,
          legalContextRefs: [],
          applicability: "APPLICABLE",
          rationale: "Rule 21 rationale",
          references: [],
          criteria: [],
          compliance: "NON_COMPLIANT",
        },
      },
    } as never,
    catalog: {
      assessmentId: "99999999-9999-4999-8999-999999999999",
      ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
      rules: [
        {
          assessmentRuleId: "RULE-21",
          concept: "Đánh giá tác động",
          legalRequirements: [
            {
              legalRequirementId: "REQ-21",
              title: "Lập hồ sơ",
              sources: [
                {
                  documentId: "internal-doc-id-999",
                  documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
                  documentNumber: "91/2025/QH15",
                  locator: "art-21::cl-1",
                  provenanceVerified: true,
                },
              ],
            },
          ],
        },
      ],
    } as never,
    library: null,
    provenance: null,
  });
  assert.equal(
    pinnedTitleModel.identity.documentTitle,
    "Luật Bảo vệ dữ liệu cá nhân",
  );
  assert.equal(pinnedTitleModel.identity.documentNumber, "91/2025/QH15");

  // Missing/rejected metadata fallback must never leak internal ruleId or documentId
  const missingModel = buildLegalRulePresentationModel({
    turn: {
      kind: CONVERSATION_TURN_KINDS.DECISION,
      id: "d-fallback",
      sequence: 1,
      at: "2026-01-01T00:00:00Z",
      assessmentRuleId: "INTERNAL-RULE-XYZ",
      record: {
        decisionId: "44444444-4444-4444-8444-444444444444",
        assessmentId: "99999999-9999-4999-8999-999999999999",
        assessmentRuleId: "INTERNAL-RULE-XYZ",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        createdAt: "2026-01-01T00:00:00Z",
        decision: {
          assessmentRuleId: "INTERNAL-RULE-XYZ",
          assessmentRuleVersion: "1.0.0",
          scopeId: "ASSESSMENT",
          ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
          repositorySnapshotId: "22222222-2222-4222-8222-222222222222",
          repositoryCommit: "0".repeat(40),
          caseRevision: 1,
          legalContextRefs: [],
          applicability: "APPLICABLE",
          rationale: "Fallback test",
          references: [],
          criteria: [],
          compliance: "NON_COMPLIANT",
        },
      },
    } as never,
    catalog: {
      assessmentId: "99999999-9999-4999-8999-999999999999",
      ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
      rules: [
        {
          assessmentRuleId: "INTERNAL-RULE-XYZ",
          legalRequirements: [
            {
              legalRequirementId: "REQ-XYZ",
              title: "Missing doc title",
              sources: [
                {
                  documentId: "INTERNAL-DOC-ID-888",
                  locator: "unknown-sec::1",
                  provenanceVerified: false,
                },
              ],
            },
          ],
        },
      ],
    } as never,
    library: null,
    provenance: null,
  });
  assert.doesNotMatch(missingModel.identity.concept, /INTERNAL-RULE-XYZ/);
  assert.doesNotMatch(
    missingModel.identity.documentTitle,
    /INTERNAL-RULE-XYZ|INTERNAL-DOC-ID-888/,
  );
  assert.doesNotMatch(
    missingModel.identity.locator,
    /INTERNAL-RULE-XYZ|unknown-sec/,
  );
  assert.doesNotMatch(
    missingModel.citations[0]?.documentTitle ?? "",
    /INTERNAL-DOC-ID-888/,
  );
});

test("HumanRequestLegalBasis renders Điều and Khoản parentContexts alongside Điểm excerpt", () => {
  setAppLocale("vi");
  try {
    const request = assessmentHumanRequestViewSchema.parse({
      requestId: "11111111-1111-4111-8111-111111111111",
      requestRevision: 1,
      openedCaseRevision: 1,
      status: "OPEN",
      checkpointId: null,
      resolvedFactId: null,
      assessmentRuleId: "RULE-TRANSFER-01",
      criterionIds: ["C-1"],
      question: "Do you have a cross-border data transfer agreement?",
      unresolvedFact: "Transfer dossier status",
      decisionImpact: ["Cross-border compliance"],
      resolutionAttempts: ["Checked repository docs"],
      controlType: "FREE_TEXT",
      choices: [],
      answers: [],
      legalCitations: [
        {
          documentId: "91-2025-QH15",
          documentTitle: "Luật Bảo vệ dữ liệu cá nhân",
          documentNumber: "91/2025/QH15",
          documentRowId: "22222222-2222-4222-8222-222222222222",
          legalSourceVersionId: "33333333-3333-4333-8333-333333333333",
          locator: "art-20::cl-6::pt-a",
          effectiveStatus: "EFFECTIVE",
          effectiveDate: "2026-01-01",
          sourceUrl: null,
          hasOriginal: true,
          rawContent:
            "a) Có hợp đồng hoặc thỏa thuận ràng buộc trách nhiệm bảo vệ dữ liệu cá nhân.",
          contentSha256: "a".repeat(64),
          sourceSha256: "b".repeat(64),
          provenanceVerified: true,
          citationRole: "PRIMARY_FACT_BASIS",
          legalRequirementTitle: "Hồ sơ chuyển dữ liệu xuyên biên giới",
          legalRequirementTitles: ["Hồ sơ chuyển dữ liệu xuyên biên giới"],
          parentContexts: [
            {
              locator: "art-20",
              content: "Điều 20. Chuyển dữ liệu cá nhân xuyên biên giới",
            },
            {
              locator: "art-20::cl-6",
              content:
                "6. Bên chuyển dữ liệu cá nhân ra nước ngoài phải đáp ứng các điều kiện sau:",
            },
          ],
          bindings: [],
        },
      ],
    });
    const html = renderWithQuery(
      React.createElement(HumanRequestLegalBasis, {
        assessmentId: "99999999-9999-4999-8999-999999999999",
        request,
      }),
    );

    assert.match(html, /Điều 20/);
    assert.match(html, /Chuyển dữ liệu cá nhân xuyên biên giới/);
    assert.match(html, /Khoản 6/);
    assert.match(
      html,
      /Bên chuyển dữ liệu cá nhân ra nước ngoài phải đáp ứng các điều kiện sau/,
    );
    assert.match(html, /Điểm a/);
    assert.match(html, /Có hợp đồng hoặc thỏa thuận ràng buộc/);
  } finally {
    setAppLocale("en");
  }
});
