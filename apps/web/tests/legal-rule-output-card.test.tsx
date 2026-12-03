import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_PROVENANCE_SCHEMA_VERSION,
} from "@lcsp/contracts/assessment-domain";
import { setAppLocale } from "../src/lib/locale.ts";
import { CONVERSATION_TURN_KINDS } from "../src/features/assessment-runtime/types/conversation.types.ts";
import { ConversationDecisionTurn } from "../src/features/assessment-runtime/components/molecules/conversation-decision-turn.tsx";
import { click, render, settle, installFetch } from "./support/dom.ts";
import {
  ASSESSMENT_ID,
  COMMIT,
  DECISION_ID,
  EVIDENCE_ID,
  EXECUTION_ID,
  RULE_SET_ID,
  SNAPSHOT_ID,
  THREAD_ID,
  detail,
} from "./support/assessment-conversation-fixtures.ts";

setAppLocale("en");

function withClient(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

const CATALOG = {
  rules: [
    {
      assessmentRuleId: "ER-RET",
      assessmentRuleVersion: "2026.10",
      concept: "Notice retention",
      summary: "Mandatory 90-day retention of notices.",
      legalRequirements: [
        {
          legalRequirementId: "LR-1",
          title: "Notice retention obligation",
          sources: [
            { documentId: "DOC-147", locator: "Điều 23, Khoản 2, Điểm b" },
          ],
        },
      ],
      progress: "RESULT_READY",
      decisionId: DECISION_ID,
      membership: null,
    },
  ],
  offset: 0,
  nextOffset: null,
  total: 1,
  localizationFallback: false,
  localizationState: "READY",
  groupingState: "APPROVED",
  groups: [],
  excludedRuleCount: 0,
  assessmentId: ASSESSMENT_ID,
  auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
  auditRevision: 1,
  ruleSetVersionId: RULE_SET_ID,
  ruleSetDigest: "digest-1",
  repositorySnapshotId: SNAPSHOT_ID,
  repositoryCommit: COMMIT,
  latestRequestId: null,
  latestRequestStatus: null,
};

const LIBRARY = {
  versionId: "ver-147",
  version: "2024.12",
  // The active version label identifies the library in strict API payloads.
  activatedAt: new Date().toISOString(),
  documents: [
    {
      id: "doc-147",
      documentId: "DOC-147",
      title: "Nghị định 147/2024/NĐ-CP",
      sourceUrl: "https://vanban.chinhphu.vn/147",
      sourceEffectStatus: "EFFECTIVE",
      effectiveDate: "2024-12-25",
      chunkCount: 1,
      mediaType: null,
      hasOriginal: true,
    },
  ],
};

const CHUNKS = {
  chunks: [
    {
      chunkId: "chunk-1",
      documentRowId: "doc-147",
      locator: "Điều 23, Khoản 2, Điểm b",
      content:
        "Doanh nghiệp cung cấp dịch vụ mạng xã hội phải lưu trữ thông tin tối thiểu 90 ngày.",
    },
  ],
  total: 1,
  page: 1,
  limit: 50,
};

const PROVENANCE = {
  schemaVersion: ASSESSMENT_PROVENANCE_SCHEMA_VERSION,
  assessmentId: ASSESSMENT_ID,
  name: "Notice Service Assessment",
  ownerId: "owner-1",
  generatedAt: new Date().toISOString(),
  contentFingerprintSha256: "0".repeat(64),
  checksumSha256: "0".repeat(64),
  correlationId: "corr-1",
  lifecycle: { state: "ACTIVE", assessmentRevision: 1 },
  pins: {
    ruleSet: {
      ruleSetVersionId: RULE_SET_ID,
      version: "1.0",
      legalSourceVersion: "1.0",
      legalRequirementCount: 1,
      assessmentRuleCount: 1,
    },
    repositorySnapshotId: SNAPSHOT_ID,
    repositoryScanJobId: "job-1",
    repositoryCommit: COMMIT,
    pinnedAt: new Date().toISOString(),
  },
  runtime: {
    threadId: THREAD_ID,
    rootAgentVersion: "1.0",
    checkpointNamespace: ASSESSMENT_ID,
    checkpointId: null,
    currentExecutionId: EXECUTION_ID,
    executionState: "RUNNING",
    eventSequence: 1,
    startedAt: new Date().toISOString(),
    lastResumedAt: null,
    updatedAt: new Date().toISOString(),
  },
  acceptedFacts: [],
  acceptedEvidence: [
    {
      evidenceId: EVIDENCE_ID,
      assessmentId: ASSESSMENT_ID,
      type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
      state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
      repositoryCommit: COMMIT,
      contentSha256: `sha256:${"0".repeat(64)}`,
      payload: {
        path: "src/retention/policy.ts",
        startLine: 12,
        endLine: 28,
        excerpt: "const retentionDays = 30;",
        scopes: ["retention-config"],
        queries: ["retentionDays"],
      },
      createdAt: new Date().toISOString(),
    },
  ],
  humanResolutions: [],
  decisions: [],
  coverage: [],
  events: [],
  artifacts: [],
};

const TURN = {
  kind: CONVERSATION_TURN_KINDS.DECISION,
  id: "decision:ret-1",
  sequence: 6,
  at: new Date().toISOString(),
  decisionId: DECISION_ID,
  assessmentRuleId: "ER-RET",
  concept: "Notice retention",
  record: {
    decisionId: DECISION_ID,
    assessmentId: ASSESSMENT_ID,
    assessmentRuleId: "ER-RET",
    scopeId: "ASSESSMENT",
    decisionRevision: 1,
    state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
    createdAt: new Date().toISOString(),
    decision: {
      assessmentRuleId: "ER-RET",
      assessmentRuleVersion: "2026.10",
      ruleSetVersionId: RULE_SET_ID,
      repositorySnapshotId: SNAPSHOT_ID,
      repositoryCommit: COMMIT,
      scopeId: "ASSESSMENT",
      caseRevision: 1,
      legalContextRefs: [],
      applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
      compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
      rationale:
        "Deletion is based on draft timestamp instead of receipt timestamp.",
      references: [
        {
          type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
          evidenceId: EVIDENCE_ID,
        },
      ],
      criteria: [
        {
          criterionId: "C-1",
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
          rationale:
            "Retention period configured as 30 days instead of required 90 days.",
          references: [
            {
              type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
              evidenceId: EVIDENCE_ID,
            },
          ],
        },
      ],
    },
  },
};

async function renderCard() {
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}`]: detail({ decisions: true }),
    [`GET /api/assessments/${ASSESSMENT_ID}/rules`]: CATALOG,
    [`GET /api/legal-library`]: LIBRARY,
    [`GET /api/legal-sources/doc-147/chunks`]: CHUNKS,
    [`GET /api/assessments/${ASSESSMENT_ID}/provenance`]: PROVENANCE,
  });
  const view = render(withClient(<ConversationDecisionTurn turn={TURN} />));
  await settle();
  return { stub, view };
}

test("LegalRuleOutput states the outcome once: the badge, with no repeated headline in the banner", async () => {
  const { stub, view } = await renderCard();
  try {
    const output = view.querySelector('[data-slot="legal-rule-output"]');
    assert.ok(output, "LegalRuleOutput must be rendered");
    const badge = view.querySelector('[data-slot="compliance-outcome-badge"]');
    assert.ok(badge, "Compliance outcome badge must be present");
    assert.match(badge.textContent ?? "", /Non-compliant/);
    assert.doesNotMatch(
      output.textContent ?? "",
      /This requirement needs attention/,
    );
    assert.match(
      output.textContent ?? "",
      /Deletion is based on draft timestamp instead of receipt timestamp\./,
    );
  } finally {
    stub.restore();
  }
});

test("LegalRuleOutput evidence viewer explains the role from the criterion rationale without leaking internal identifiers", async () => {
  const { stub, view } = await renderCard();
  try {
    const output = view.querySelector('[data-slot="legal-rule-output"]');
    assert.ok(output, "LegalRuleOutput must be rendered");
    const evidenceViewer = view.querySelector(
      '[data-slot="evidence-relationship-viewer"]',
    );
    assert.ok(evidenceViewer, "Evidence relationship viewer must be present");
    assert.match(
      evidenceViewer.textContent ?? "",
      /Supports criterion: Retention period configured as 30 days instead of required 90 days\./,
    );
    assert.doesNotMatch(output.textContent ?? "", /\bC-1\b/);
    assert.doesNotMatch(
      output.textContent ?? "",
      /pages\.assessmentConversation/,
    );
  } finally {
    stub.restore();
  }
});

test("LegalRuleOutput offers one navigation row: four labelled, expandable detail toggles and no step flow", async () => {
  const { stub, view } = await renderCard();
  try {
    assert.equal(
      view.querySelector('[data-slot="compliance-step-flow"]'),
      null,
      "the six-step flow duplicated the four detail buttons",
    );
    assert.equal(view.querySelector('[role="tablist"]'), null);
    const groups = view.querySelectorAll('[role="group"]');
    assert.equal(groups.length, 1, "exactly one labelled detail group");
    const detailGroup = groups[0];
    assert.ok(detailGroup);
    assert.ok(
      detailGroup.getAttribute("aria-label"),
      "the detail group carries an accessible label",
    );
    const toggles = [...detailGroup.querySelectorAll("button[aria-expanded]")];
    assert.equal(toggles.length, 4);
    assert.ok(
      toggles.every(
        (button) => button.getAttribute("aria-expanded") === "false",
      ),
    );
    const first = toggles[0];
    assert.ok(first);
    click(first);
    assert.equal(first.getAttribute("aria-expanded"), "true");
    click(first);
    assert.equal(first.getAttribute("aria-expanded"), "false");
  } finally {
    stub.restore();
  }
});
