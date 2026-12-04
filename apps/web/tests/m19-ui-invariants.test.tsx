import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byText, click, installFetch, render, settle } from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  LEGAL_RULE_PREPARATION_STATES,
  preparationRuleHistorySchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { enPages } from "@lcsp/i18n";
import { setAppLocale } from "../src/lib/locale.ts";
import { SelectableRuleRow } from "../src/features/admin/components/molecules/selectable-rule-row.tsx";
import { LegalRuleResultDialog } from "../src/features/admin/components/molecules/legal-rule-catalog-result.tsx";
import { LegalRuleCatalogBatch } from "../src/features/admin/components/organisms/legal-rule-catalog-batch.tsx";
import { RuleSetReactivationDialog } from "../src/features/admin/components/organisms/rule-set-reactivation-dialog.tsx";

setAppLocale("en");

const CATALOG_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INDEX_ID = "99999999-9999-4999-8999-999999999991";
const RULE_ID = "22222222-2222-4222-8222-222222222222";
const RESULT_ID = "33333333-3333-4333-8333-333333333333";
const BATCH_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_REGEN_ID = "55555555-5555-4555-8555-555555555555";
const RUN_ID = "66666666-6666-4666-8666-666666666666";
const ACTIVE_ID = "77777777-7777-4777-8777-777777777777";
const TARGET_ID = "88888888-8888-4888-8888-888888888888";

function client() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
}

describe("M19 R2 UI invariants", () => {
  it("SelectableRuleRow omits standalone Scope Review button per LCSP-424", async () => {
    const view = render(
      <ul>
        <SelectableRuleRow
          rule={{
            id: RULE_ID,
            legalRuleId: "LR-VN-01",
            title: "Log retention",
            description: "Retain logs",
            citationLocatorRefs: [
              {
                documentId: "134-2025-QH15",
                locator: "Điều 12",
              },
            ],
            state: LEGAL_RULE_PREPARATION_STATES.PREPARED,
            ineligibleReason: null,
            lastResultId: RESULT_ID,
            lastRunId: RUN_ID,
            lastResultRevision: 1,
            lastOutcome: AGENT_EXECUTION_STATES.SUCCEEDED,
            assessmentRuleCount: 2,
          }}
          selectingForActivation={false}
          selected={false}
          allDocumentsSelected={false}
          busy={false}
          onToggle={() => undefined}
          onInspect={() => undefined}
        />
      </ul>,
    );
    await settle();
    assert.equal(
      byText(view, "button", enPages.legalRuleCatalog.scopeAuthAction),
      null,
    );
    assert.equal(byText(view, "button", enPages.legalRuleCatalog.editRule), null);
    assert.ok(byText(view, "button", enPages.legalRuleCatalog.viewResult));
    assert.doesNotMatch(view.textContent ?? "", /LR-VN-01|Điều 12|Assessment Rules:|Result revision/);
  });

  it("shows the actual queued or running state and a concise result action", async () => {
    const renderOutcome = (lastOutcome: typeof AGENT_EXECUTION_STATES.QUEUED | typeof AGENT_EXECUTION_STATES.RUNNING | typeof AGENT_EXECUTION_STATES.FAILED | typeof AGENT_EXECUTION_STATES.INTERRUPTED) =>
      render(
        <ul>
          <SelectableRuleRow
            rule={{
              id: RULE_ID,
              legalRuleId: "LR-VN-01",
              title: "Log retention",
              description: "Retain logs",
              citationLocatorRefs: [],
              state: lastOutcome === AGENT_EXECUTION_STATES.FAILED || lastOutcome === AGENT_EXECUTION_STATES.INTERRUPTED ? LEGAL_RULE_PREPARATION_STATES.FAILED : LEGAL_RULE_PREPARATION_STATES.RUNNING,
              ineligibleReason: null,
              lastResultId: RESULT_ID,
              lastRunId: RUN_ID,
              lastResultRevision: 1,
              lastOutcome,
              assessmentRuleCount: 0,
            }}
            selectingForActivation={false}
            selected={false}
            allDocumentsSelected={false}
            busy={false}
            onToggle={() => undefined}
            onInspect={() => undefined}
          />
        </ul>,
      );
    for (const [outcome, label, otherLabel] of [
      [AGENT_EXECUTION_STATES.QUEUED, "Queued", "Running"],
      [AGENT_EXECUTION_STATES.RUNNING, "Running", "Queued"],
      [AGENT_EXECUTION_STATES.FAILED, "Failed", "Interrupted"],
      [AGENT_EXECUTION_STATES.INTERRUPTED, "Interrupted", "Failed"],
    ] as const) {
      const view = renderOutcome(outcome);
      await settle();
      assert.match(view.textContent ?? "", new RegExp(label));
      assert.doesNotMatch(view.textContent ?? "", new RegExp(otherLabel, "i"));
      assert.ok(byText(view, "button", "View result"));
      assert.doesNotMatch(view.textContent ?? "", /result \/ history|queued \/ running/i);
    }
  });

  it("LegalRuleCatalogBatch requires confirmation dialog before cancelling a live run", async () => {
    const batchData = {
      id: BATCH_ID,
      selectionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      requestedBy: "admin@example.com",
      createdAt: "2026-10-14T03:00:00.000Z",
      scope: {
        catalogVersionId: CATALOG_ID,
        expectedRevision: 1,
        mode: "EXPLICIT",
        filters: { search: "" },
        ruleIds: [RULE_ID],
      },
      selected: 1,
      prepared: 0,
      failed: 0,
      skipped: 0,
      complete: true,
      items: [
        {
          ruleId: RULE_ID,
          resultId: RESULT_ID,
          skipped: false,
          legalRuleId: "LR-VN-01",
          title: "Log retention",
          revision: 1,
          preparationRunId: RUN_ID,
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          failureCode: "SCOPE_REVIEW_REQUIRED",
          output: null,
        },
      ],
      ruleSet: {
        legalRequirements: [],
        assessmentRules: [],
        contextRelations: [],
      },
    };
    const stub = installFetch({
      [`GET /api/admin/legal-rule-catalog/preparations/${BATCH_ID}`]: batchData,
      [`POST /api/admin/legal-rule-catalog/preparations/${RUN_ID}/cancel`]: {
        preparationRunId: RUN_ID,
        executionState: AGENT_EXECUTION_STATES.CANCEL_REQUESTED,
      },
    });
    try {
      const view = render(
        <QueryClientProvider client={client()}>
          <LegalRuleCatalogBatch
            batchId={BATCH_ID}
            onInspect={() => undefined}
            onBatch={() => undefined}
          />
        </QueryClientProvider>,
      );
      await settle();

      assert.equal(
        byText(view, "button", enPages.legalRuleCatalog.scopeAuthAction),
        null,
      );

      click(byText(view, "button", enPages.legalRuleCatalog.batchCancelRun));
      await settle();
      assert.equal(
        stub.calls.filter((c) => c.method === "POST").length,
        0,
        "cancel POST must wait for confirmation dialog",
      );
      const confirmBtn = byText(
        document.body,
        "button",
        enPages.legalRuleCatalog.batchCancelConfirmAction,
      );
      assert.ok(confirmBtn, "confirmation dialog button should appear");
      click(confirmBtn);
      await settle();
      assert.equal(stub.calls.filter((c) => c.method === "POST").length, 1);
    } finally {
      stub.restore();
    }
  });

  it("LegalRuleResultDialog keeps the accepted result unchanged in the inline detail when regeneration queues", async () => {
    const historyPayload = preparationRuleHistorySchema.parse({
      nextBeforeRevision: null,
      ruleId: RULE_ID,
      currentResultId: RESULT_ID,
      latestResultId: RESULT_ID,
      results: [
        {
          id: RESULT_ID,
          revision: 2,
          batchId: BATCH_ID,
          preparationRunId: RUN_ID,
          executionState: AGENT_EXECUTION_STATES.SUCCEEDED,
          requestedBy: "admin@example.com",
          createdAt: "2026-10-14T03:00:00.000Z",
          startedAt: "2026-10-14T03:00:05.000Z",
          completedAt: "2026-10-14T03:01:00.000Z",
          inputFingerprint: "f".repeat(64),
          input: {
            ruleId: RULE_ID,
            legalRuleId: "LR-VN-01",
            title: "Log retention",
            description: "Keep access logs",
            catalogVersionId: CATALOG_ID,
            catalogVersion: "cat.v1",
            catalogRevision: 1,
            legalSourceVersionId: SOURCE_ID,
            sourceVersion: "2026.10",
            indexId: INDEX_ID,
            indexContentHash: "a".repeat(64),
            citations: [
              {
                chunkId: "99999999-9999-4999-8999-999999999999",
                documentId: "134-2025-QH15",
                locator: "Điều 12",
                contentSha256: `sha256:${"a".repeat(64)}`,
                content: "Doanh nghiệp phải lưu giữ nhật ký truy cập tối thiểu 02 năm.",
              },
            ],
          },
          instructionReceipt: null,
          output: {
            analysis: "Completed prepared rule mapping.",
            legalRequirements: [
              {
                legalRequirementId: "aaaa1111-1111-4111-8111-111111111111",
                title: "Access Log Retention",
                proposition: "Retain logs for 24 months",
                applicabilityConditions: ["Online AI systems in Vietnam"],
                qualifiers: ["Minimum 24 months"],
                exceptions: ["None stated"],
                nonRepositoryDuty: false,
                sourceRefs: [
                  {
                    documentId: "134-2025-QH15",
                    locator: "Điều 12",
                    contentSha256: `sha256:${"a".repeat(64)}`,
                  },
                ],
                coverage: {
                  state: "COVERED_BY_ASSESSMENT_RULES",
                  nonAssessableReason: null,
                },
              },
            ],
            contextRelations: [],
            assessmentRules: [
              {
                assessmentRuleId: "bbbb2222-2222-4222-8222-222222222222",
                legalRequirementIds: ["aaaa1111-1111-4111-8111-111111111111"],
                concept: "Access Log Retention",
                investigationGoals: ["Inspect retention configuration"],
                startingNodeTypes: ["File"],
                targetNodeTypes: ["ConfigKey"],
                edgeStrategies: ["CONTAINS"],
                graphQueries: [],
                keywords: ["retention"],
                commonApis: [],
                commonLibraries: [],
                patterns: ["retention_days"],
                requiredEvidence: ["Log retention config"],
                supportingEvidence: [],
                negativeEvidence: [],
                sourceRefs: [
                  {
                    documentId: "134-2025-QH15",
                    locator: "Điều 12",
                    contentSha256: `sha256:${"a".repeat(64)}`,
                  },
                ],
                criteria: [
                  {
                    criterionId: "cccc3333-3333-4333-8333-333333333333",
                    legalRequirementIds: ["aaaa1111-1111-4111-8111-111111111111"],
                    investigationFocus: "Logs retained >= 730 days",
                  },
                ],
              },
            ],
          },
          failureCode: null,
        },
      ],
    });

    historyPayload.results.push({
      ...historyPayload.results[0]!,
      id: "aabbccdd-1111-4111-8111-111111111111",
      revision: 1,
      executionState: AGENT_EXECUTION_STATES.FAILED,
      output: null,
      failureCode: "PREPARATION_FAILED",
    });
    const stub = installFetch({
      [`GET /api/admin/legal-rule-catalog/rules/${RULE_ID}/results`]: historyPayload,
      [`POST /api/admin/legal-rule-catalog/rules/${RULE_ID}/regenerate`]: {
        id: BATCH_REGEN_ID,
        selectionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        requestedBy: "admin@example.com",
        createdAt: "2026-10-14T04:00:00.000Z",
        scope: {
          catalogVersionId: CATALOG_ID,
          expectedRevision: 1,
          mode: "EXPLICIT",
          filters: { search: "" },
          ruleIds: [RULE_ID],
        },
        selected: 1,
        prepared: 0,
        failed: 0,
        skipped: 0,
        complete: true,
        items: [],
        ruleSet: { legalRequirements: [], assessmentRules: [], contextRelations: [] },
      },
      [`GET /api/admin/legal-rule-catalog/${CATALOG_ID}/rules/${RULE_ID}/scope-authorizations`]: {
        authorizations: [],
      },
    });
    try {
      render(
        <QueryClientProvider client={client()}>
          <LegalRuleResultDialog
            ruleId={RULE_ID}
            catalogId={CATALOG_ID}
            onClose={() => undefined}
            onBatch={() => undefined}
          />
        </QueryClientProvider>,
      );
      await settle();

      const hero = document.body.querySelector("[data-testid='current-prepared-rule-hero']");
      assert.ok(hero, "current prepared rule hero renders");
      const revision = document.body.querySelector(`[aria-label="${enPages.legalRuleCatalog.chooseRevision}"]`);
      assert.match(revision?.textContent ?? "", /Result revision 2/);
      assert.doesNotMatch(revision?.textContent ?? "", /Succeeded|Failed|33333333/);
      assert.equal(document.body.querySelector(`[aria-label="${enPages.legalRuleCatalog.compare}"]`), null);
      assert.match(hero.textContent ?? "", /Result revision 2/);
      assert.equal(
        byText(document.body, "button", enPages.legalRuleCatalog.scopeAuthAction),
        null,
      );

      click(byText(document.body, "button", enPages.legalRuleCatalog.regenerate));
      await settle();
      const regenButtons = [...document.body.querySelectorAll("button")].filter(
        (b) => b.textContent === enPages.legalRuleCatalog.regenerate,
      );
      click(regenButtons[regenButtons.length - 1]);
      await settle();

      assert.match(hero.textContent ?? "", /Result revision 2/);
      assert.doesNotMatch(hero.textContent ?? "", /Queued/);
      const attemptCard = document.body.querySelector(
        "[data-testid='latest-attempt-regeneration-card']",
      );
      assert.ok(attemptCard);
      assert.match(attemptCard.textContent ?? "", /Attempt 3 · Queued/);

      assert.ok(document.body.querySelector('[data-testid="preparation-result-page"]'));
      assert.ok(byText(document.body, "button", enPages.legalRuleCatalog.backToRuleList));
      assert.ok(byText(document.body, "summary", enPages.legalRuleCatalog.resultLegalReviewTab));
      assert.equal(byText(document.body, "button", enPages.legalRuleCatalog.resultHistoricalScopeTab), null);
      assert.equal(document.body.querySelector('[role="dialog"]'), null);
    } finally {
      stub.restore();
    }
  });

  it("RuleSetReactivationDialog blocks zero-rule targets", async () => {
    const stub = installFetch({});
    try {
      const qc = client();
      const baseActive = {
        ruleSetVersionId: ACTIVE_ID,
        version: "2026.10.p1",
        legalSourceVersionId: CATALOG_ID,
        legalSourceVersion: "2026.10",
        ruleSetDigest: "a".repeat(64),
        lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
        activatedAt: "2026-10-10T00:00:00.000Z",
        supersededAt: null,
        createdAt: "2026-10-10T00:00:00.000Z",
        legalRequirementCount: 10,
        assessmentRuleCount: 12,
      };
      const zeroRuleTarget = {
        ruleSetVersionId: TARGET_ID,
        version: "2026.08.p1",
        legalSourceVersionId: CATALOG_ID,
        legalSourceVersion: "2026.08",
        ruleSetDigest: "b".repeat(64),
        lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
        activatedAt: "2026-08-10T00:00:00.000Z",
        supersededAt: "2026-09-10T00:00:00.000Z",
        createdAt: "2026-08-10T00:00:00.000Z",
        legalRequirementCount: 5,
        assessmentRuleCount: 0,
      };
      render(
        <QueryClientProvider client={qc}>
          <RuleSetReactivationDialog
            open
            onOpenChange={() => undefined}
            targetRuleSet={zeroRuleTarget}
            activeRuleSet={baseActive}
            hasUnresolvedPreparation={false}
          />
        </QueryClientProvider>,
      );
      await settle();
      assert.match(
        document.body.textContent ?? "",
        /zero Assessment Rules are not eligible/,
      );
      const confirmBtn = document.body.querySelector<HTMLButtonElement>(
        "[data-testid='confirm-rule-set-reactivation']",
      );
      assert.equal(confirmBtn?.disabled, true);
    } finally {
      stub.restore();
    }
  });
});
