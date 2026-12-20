import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_GAP_KINDS,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_EVIDENCE_TYPES } from "@lcsp/contracts/assessment-domain";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The DOM globals must exist before React components load.
import { installFetch, render, settle } from "./support/dom.ts";
import { FindingDetailPanel } from "../src/features/assessment-runtime/components/organisms/finding-detail-panel.tsx";
import type { DecisionTurn } from "../src/features/assessment-runtime/types/conversation.types.ts";
import { setAppLocale } from "../src/lib/locale.ts";

const ready = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-ready-detail.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const baseProvenance = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-provenance.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const baseCatalog = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const ASSESSMENT_ID = ready.case.decisions[0].assessmentId as string;
const EV_1 = "8e2f7e65-a76e-5c71-ad7d-f08a911315b1";
const EV_2 = "53a7be93-29ea-5024-b050-415676a42739";
const EV_3 = "fae494cc-90d3-5ce0-8924-675938801514";

const REPO_URL = "https://github.com/serengil/deepface";
const COMMIT_SHA = "a".repeat(40);
const SNAPSHOT_ID = ready.case.repositorySnapshotId as string;

let stub: ReturnType<typeof installFetch> | null = null;

async function renderFinding(
  turn: DecisionTurn,
  acceptedEvidence = baseProvenance.acceptedEvidence,
  repositorySetup: Record<string, unknown> | null = {
    assessmentId: ASSESSMENT_ID,
    lifecycle: { state: "ACTIVE", assessmentRevision: 3 },
    connection: {
      connectionId: "conn-1",
      provider: "GITHUB",
      repositoryId: "repo-1",
      repositoryFullName: "serengil/deepface",
      canonicalRepositoryUrl: REPO_URL,
      defaultBranch: "main",
      status: "ACTIVE",
    },
    snapshot: {
      id: SNAPSHOT_ID,
      assessmentId: ASSESSMENT_ID,
      connectionId: "conn-1",
      provider: "GITHUB",
      repositoryFullName: "serengil/deepface",
      branch: "main",
      commitSha: COMMIT_SHA,
      sourcePathPrefix: null,
      createdAt: "2026-10-11T10:00:00.000Z",
    },
    scanJob: null,
    repositories: [],
    repositorySetDigest: null,
    repositoryLimit: 1,
    setupCompleted: true,
  },
) {
  stub?.restore();
  stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/rules`]: baseCatalog,
    [`GET /api/assessments/${ASSESSMENT_ID}/provenance`]: {
      ...baseProvenance,
      acceptedEvidence,
    },
    ...(repositorySetup
      ? { [`GET /api/assessments/${ASSESSMENT_ID}/repository-setup`]: repositorySetup }
      : {}),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <FindingDetailPanel turn={turn} />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

beforeEach(() => setAppLocale("vi"));
afterEach(() => {
  stub?.restore();
  stub = null;
  setAppLocale("en");
});

describe("LCSP-456 findings UI clarity", () => {
  it("hides serialized reference metadata while preserving the finding and its evidence", async () => {
    const record = structuredClone(ready.case.decisions[0]);
    const turn: DecisionTurn = {
      kind: "DECISION",
      id: "decision:reference-suffix",
      sequence: 1,
      at: "2026-10-11T10:00:40.000Z",
      decisionId: record.decisionId,
      assessmentRuleId: record.assessmentRuleId,
      concept: "Reference suffix",
      record,
    };
    record.decision.applicability =
      RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
    record.decision.rationale =
      "The system only transforms user-provided media.";
    const expected = (await renderFinding(turn)).textContent;
    stub?.restore();

    // The leaked suffix duplicates metadata; the stored references still drive evidence.
    record.decision.rationale += `", "references": [{"id":"${EV_1}","type":"${RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE}"}]`;
    const view = await renderFinding(turn);
    assert.match(view.textContent ?? "", /only transforms user-provided media/);
    assert.doesNotMatch(view.textContent ?? "", /"references":/);
    assert.equal(view.textContent, expected);
  });

  it("uses 'Cần được khắc phục' for non-compliant verdict and strips Assumption prefixes from step 2", async () => {
    const base = structuredClone(ready.case.decisions[0]);
    base.decision.compliance = RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT;
    base.decision.applicability = RULE_DECISION_APPLICABILITIES.APPLICABLE;
    base.decision.applicabilityBasis = [
      {
        kind: "OPERATIVE_SCOPE",
        finding: "ESTABLISHED",
        rationale:
          "Assumption: hệ thống trong repository là hệ thống AI xử lý dữ liệu cá nhân.",
        references: [],
      },
      {
        kind: "GEOGRAPHICAL_SCOPE",
        finding: "ESTABLISHED",
        rationale:
          "Assumption: sản phẩm là framework/API AI xử lý khuôn mặt có thể triển khai tại Việt Nam.",
        references: [],
      },
    ];
    const turn: DecisionTurn = {
      kind: "DECISION",
      id: "decision:Rule-3",
      sequence: 1,
      at: "2026-10-11T10:00:40.000Z",
      decisionId: base.decisionId,
      assessmentRuleId: base.assessmentRuleId,
      concept: "Xác thực và phân quyền truy cập",
      record: base,
    };

    const view = await renderFinding(turn);
    const conclusion =
      view.querySelector('[data-slot="finding-conclusion"]')?.textContent ?? "";
    assert.match(conclusion, /Cần được khắc phục/);
    assert.doesNotMatch(conclusion, /Quy định này cần được khắc phục/);

    const whyStep = [...view.querySelectorAll("ol > li")][1]?.textContent ?? "";
    assert.match(whyStep, /hệ thống trong repository là hệ thống AI/);
    assert.match(whyStep, /sản phẩm là framework\/API AI/);
    assert.doesNotMatch(whyStep, /Assumption/i);
  });

  it("replaces raw evidence UUIDs and technical span/snapshot jargon with clear human-readable explanations", async () => {
    const base = structuredClone(ready.case.decisions[0]);
    base.decision.compliance =
      RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
    base.decision.rationale =
      "Chưa đủ chứng cứ để kết luận về toàn bộ khả năng kiểm tra/giám sát.";
    base.decision.references = [
      { type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE, evidenceId: EV_1 },
      { type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE, evidenceId: EV_2 },
      { type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE, evidenceId: EV_3 },
    ];
    base.decision.criteria = [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
        rationale: `Workflow snapshot chạy lint và type-check, nhưng bước unit test trong workflow không thực thi pytest (${EV_1}, ${EV_2}). Pipeline benchmark có thể ghi thông tin môi trường/framework và số đo khi chạy (${EV_3}), nhưng các span được xác minh không cho biết kết quả được gắn với phiên bản nguồn hoặc được lưu để kiểm tra lịch sử phát triển. Các span này không chứng minh thiếu khả năng giám sát phát triển trên toàn phạm vi; cơ chế thay thế hoặc lưu trữ ngoài snapshot chưa được xác minh. Vì vậy chưa thể kết luận đủ về giai đoạn phát triển.`,
        references: base.decision.references,
        gap: {
          kind: RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
          missingInformation:
            "Nếu có cơ chế như vậy: tiêu chí có thể MET nếu nó cho phép kiểm tra/giám sát quá trình phát triển; nếu xác nhận không có cơ chế nào khác: tiêu chí có thể NOT_MET vì giai đoạn phát triển thiếu khả năng đó.",
          attempts: [
            `Đã kiểm tra GitHub Actions workflow cho pull request: Pylint và MyPy chạy, còn pytest bị vô hiệu hóa trong workflow (evidence ${EV_2} và ${EV_1}).`,
            `Đã kiểm tra pipeline benchmark phát triển cho việc ghi thông tin môi trường, mô hình và số đo (evidence ${EV_3}).`,
          ],
        },
      },
    ];
    const turn: DecisionTurn = {
      kind: "DECISION",
      id: "decision:Rule-3",
      sequence: 1,
      at: "2026-10-11T10:00:40.000Z",
      decisionId: base.decisionId,
      assessmentRuleId: base.assessmentRuleId,
      concept: "Khả năng kiểm tra, giám sát phát triển và vận hành",
      record: base,
    };

    const acceptedEvidence = [
      {
        evidenceId: EV_1,
        assessmentId: ASSESSMENT_ID,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        state: "ACCEPTED",
        repositoryCommit: COMMIT_SHA,
        contentSha256: `sha256:${"a".repeat(64)}`,
        payload: {
          path: ".github/workflows/pr-check.yml",
          startLine: 15,
          endLine: 43,
        },
        createdAt: "2026-10-11T10:00:20.000Z",
      },
      {
        evidenceId: EV_2,
        assessmentId: ASSESSMENT_ID,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        state: "ACCEPTED",
        repositoryCommit: COMMIT_SHA,
        contentSha256: `sha256:${"b".repeat(64)}`,
        payload: {
          path: ".github/workflows/test-unit.yml",
          startLine: 10,
          endLine: 28,
        },
        createdAt: "2026-10-11T10:00:25.000Z",
      },
      {
        evidenceId: EV_3,
        assessmentId: ASSESSMENT_ID,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        state: "ACCEPTED",
        repositoryCommit: COMMIT_SHA,
        contentSha256: `sha256:${"c".repeat(64)}`,
        payload: {
          path: "tests/benchmark_runner.py",
          startLine: 1,
          endLine: 60,
        },
        createdAt: "2026-10-11T10:00:30.000Z",
      },
    ];

    const view = await renderFinding(turn, acceptedEvidence);
    const text = view.textContent ?? "";

    // Raw evidence UUIDs and internal span/snapshot jargon must never appear in customer text.
    assert.doesNotMatch(text, new RegExp(`${EV_1}|${EV_2}|${EV_3}`));
    assert.doesNotMatch(text, /Workflow snapshot|các span được xác minh|Các span này|ngoài snapshot|\bNOT_MET\b|\bMET\b/i);

    // Human-readable evidence labels and file paths explain what each referenced item is.
    assert.match(text, /E1.*\.github\/workflows\/pr-check\.yml/);
    assert.match(text, /E2.*\.github\/workflows\/test-unit\.yml/);
    assert.match(text, /E3.*tests\/benchmark_runner\.py/);
    assert.match(text, /các đoạn mã đã kiểm tra/);
    assert.match(text, /ngoài mã nguồn được kiểm tra/);
    assert.match(text, /tiêu chí có thể Đạt/);
    assert.match(text, /tiêu chí có thể Không đạt/);

    // E1, E2, E3 inline citations must be clickable hyperlinks to the pinned repository files.
    const inlineLinks = [...view.querySelectorAll('[data-slot="finding-conclusion"] a')].map(
      (a) => a.getAttribute("href"),
    );
    assert.ok(
      inlineLinks.includes(
        `${REPO_URL}/blob/${COMMIT_SHA}/.github/workflows/pr-check.yml#L15-L43`,
      ),
    );
    assert.ok(
      inlineLinks.includes(
        `${REPO_URL}/blob/${COMMIT_SHA}/.github/workflows/test-unit.yml#L10-L28`,
      ),
    );
    assert.ok(
      inlineLinks.includes(
        `${REPO_URL}/blob/${COMMIT_SHA}/tests/benchmark_runner.py#L1-L60`,
      ),
    );
  });

  it("links inline file paths in future runs even without UUIDs and fails closed without repo URL", async () => {
    const base = structuredClone(ready.case.decisions[0]);
    base.decision.compliance =
      RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
    base.decision.rationale =
      "Đã rà soát tệp .github/workflows/pr-check.yml:15-43 nhưng thiếu lưu trữ lịch sử.";
    base.decision.references = [
      { type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE, evidenceId: EV_1 },
    ];
    base.decision.criteria = [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
        rationale: "Kiểm tra .github/workflows/pr-check.yml:15-43 chưa cho thấy cơ chế lưu.",
        references: base.decision.references,
        gap: {
          kind: RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
          missingInformation: "Cần xác nhận lịch sử chạy.",
          attempts: ["Đã đọc .github/workflows/pr-check.yml:15-43."],
        },
      },
    ];
    const turn: DecisionTurn = {
      kind: "DECISION",
      id: "decision:Rule-3",
      sequence: 1,
      at: "2026-10-11T10:00:40.000Z",
      decisionId: base.decisionId,
      assessmentRuleId: base.assessmentRuleId,
      concept: "Kiểm tra phát triển",
      record: base,
    };
    const acceptedEvidence = [
      {
        evidenceId: EV_1,
        assessmentId: ASSESSMENT_ID,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        state: "ACCEPTED",
        repositoryCommit: COMMIT_SHA,
        contentSha256: `sha256:${"a".repeat(64)}`,
        payload: {
          path: ".github/workflows/pr-check.yml",
          startLine: 15,
          endLine: 43,
        },
        createdAt: "2026-10-11T10:00:20.000Z",
      },
    ];

    const withSetup = await renderFinding(turn, acceptedEvidence);
    const links = [
      ...withSetup.querySelectorAll('[data-slot="finding-conclusion"] a'),
    ].map((a) => a.getAttribute("href"));
    assert.ok(
      links.every(
        (href) =>
          href ===
          `${REPO_URL}/blob/${COMMIT_SHA}/.github/workflows/pr-check.yml#L15-L43`,
      ) && links.length >= 2,
    );

    const withoutSetup = await renderFinding(turn, acceptedEvidence, null);
    assert.equal(
      withoutSetup.querySelectorAll('[data-slot="finding-conclusion"] a').length,
      0,
      "no external link is fabricated when repository setup provenance is absent",
    );
  });
});
