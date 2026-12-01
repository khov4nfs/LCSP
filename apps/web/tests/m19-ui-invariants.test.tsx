import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byText, click, installFetch, render, settle } from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import { RULE_SET_REACTIVATION_ERROR_CODES } from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  LEGAL_RULE_CATALOG_ERRORS,
  LEGAL_RULE_PREPARATION_STATES,
  preparationRuleHistorySchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { ApiRequestError } from "../src/lib/api/api-request.ts";
import { enPages } from "@lcsp/i18n";
import { setAppLocale } from "../src/lib/locale.ts";
import { SelectableRuleRow } from "../src/features/admin/components/molecules/selectable-rule-row.tsx";
import { LegalRuleResultDialog } from "../src/features/admin/components/molecules/legal-rule-catalog-result.tsx";
import { AssessmentRuleImportPanel } from "../src/features/admin/components/organisms/assessment-rule-import-panel.tsx";
import { LegalRuleCatalogBatch } from "../src/features/admin/components/organisms/legal-rule-catalog-batch.tsx";
import { RuleSetReactivationDialog } from "../src/features/admin/components/organisms/rule-set-reactivation-dialog.tsx";
import { assessmentRuleImportErrorMessage } from "../src/features/admin/utils/assessment-rule-import-error.ts";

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
          busy={false}
          onToggle={() => undefined}
          onEdit={() => undefined}
          onInspect={() => undefined}
        />
      </ul>,
    );
    await settle();
    assert.equal(
      byText(view, "button", enPages.legalRuleCatalog.scopeAuthAction),
      null,
    );
    assert.ok(byText(view, "button", enPages.legalRuleCatalog.editRule));
    assert.ok(byText(view, "button", enPages.legalRuleCatalog.viewResult));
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
          failureCode: LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED,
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
      const scopeBlocked = view.querySelector(
        "[data-testid='batch-scope-review-blocked']",
      );
      assert.ok(scopeBlocked, "LCSP-424 scope dependency block note must render");
      assert.match(scopeBlocked.textContent ?? "", /DEVELOPMENT_ONLY/);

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

  it("LegalRuleResultDialog keeps accepted current result hero unchanged when regeneration queues and exposes read-only LCSP-424 audit tab", async () => {
    const historyPayload = preparationRuleHistorySchema.parse({
      nextBeforeRevision: null,
      ruleId: RULE_ID,
      currentResultId: RESULT_ID,
      latestResultId: RESULT_ID,
      results: [
        {
          id: RESULT_ID,
          revision: 1,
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
      assert.match(hero.textContent ?? "", /Result revision 1 · Succeeded/);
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

      assert.match(hero.textContent ?? "", /Result revision 1 · Succeeded/);
      assert.doesNotMatch(hero.textContent ?? "", /Queued/);
      const attemptCard = document.body.querySelector(
        "[data-testid='latest-attempt-regeneration-card']",
      );
      assert.ok(attemptCard);
      assert.match(attemptCard.textContent ?? "", /Attempt 2 · Queued/);

      click(byText(document.body, "button", enPages.legalRuleCatalog.resultLegalReviewTab));
      await settle();
      assert.match(
        document.body.textContent ?? "",
        /Doanh nghiệp phải lưu giữ nhật ký truy cập/,
      );

      click(byText(document.body, "button", enPages.legalRuleCatalog.resultHistoricalScopeTab));
      await settle();
      assert.match(
        document.body.textContent ?? "",
        /DEVELOPMENT_ONLY is the fixed canonical LCSP business scope/,
      );
      assert.equal(
        byText(document.body, "button", enPages.legalRuleCatalog.scopeAuthApproveAction),
        null,
      );
      assert.equal(
        byText(document.body, "button", enPages.legalRuleCatalog.scopeAuthRevokeAction),
        null,
      );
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

  it("RuleSetReactivationDialog keeps receipt coherent when active version swaps and blocks server conflict/drift cleanly", async () => {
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
    const eligibleTarget = {
      ruleSetVersionId: TARGET_ID,
      version: "2026.09.p1",
      legalSourceVersionId: CATALOG_ID,
      legalSourceVersion: "2026.09",
      ruleSetDigest: "b".repeat(64),
      lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
      activatedAt: "2026-09-10T00:00:00.000Z",
      supersededAt: "2026-10-10T00:00:00.000Z",
      createdAt: "2026-09-10T00:00:00.000Z",
      legalRequirementCount: 8,
      assessmentRuleCount: 9,
    };
    const otherActive = {
      ...baseActive,
      ruleSetVersionId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
      version: "2026.11.p1",
    };

    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const qc = client();
    const stub = installFetch({
      [`POST /api/admin/compliance-rule-sets/${TARGET_ID}/reactivate`]: {
        transitionId: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
        ruleSetVersionId: TARGET_ID,
        previousActiveRuleSetVersionId: ACTIVE_ID,
        ruleSetDigest: "b".repeat(64),
        correlationId: "corr-r3-1",
        completedAt: "2026-11-01T00:00:00.000Z",
        auditEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
        outboxEventId: "outbox-1",
        replayed: false,
      },
    });
    try {
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <RuleSetReactivationDialog
              open
              onOpenChange={() => undefined}
              targetRuleSet={eligibleTarget}
              activeRuleSet={baseActive}
              hasUnresolvedPreparation={false}
            />
          </QueryClientProvider>,
        );
      });
      await settle();

      // Simulate active version change while dialog open -> stale alert + disabled confirm.
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <RuleSetReactivationDialog
              open
              onOpenChange={() => undefined}
              targetRuleSet={eligibleTarget}
              activeRuleSet={otherActive}
              hasUnresolvedPreparation={false}
            />
          </QueryClientProvider>,
        );
      });
      await settle();
      assert.ok(
        document.body.querySelector(
          "[data-testid='rule-set-reactivation-stale-alert']",
        ),
      );
      assert.equal(
        document.body.querySelector<HTMLButtonElement>(
          "[data-testid='confirm-rule-set-reactivation']",
        )?.disabled,
        true,
      );

      // Simulate Refresh review with baseline active -> check containment & submit reactivation.
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <RuleSetReactivationDialog
              open
              onOpenChange={() => undefined}
              targetRuleSet={eligibleTarget}
              activeRuleSet={baseActive}
              hasUnresolvedPreparation={false}
            />
          </QueryClientProvider>,
        );
      });
      await settle();
      const refreshBtn = byText(
        document.body,
        "button",
        enPages.complianceRuleSets.reactivation.refreshReview,
      );
      if (refreshBtn) {
        click(refreshBtn);
        await settle();
      }
      click(document.body.querySelector("#confirm-reactivation-containment"));
      await settle();
      click(
        document.body.querySelector(
          "[data-testid='confirm-rule-set-reactivation']",
        ),
      );
      await settle();

      // Post-invalidation props swap: activeRuleSet becomes 2026.09.p1 while receipt stays mounted.
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <RuleSetReactivationDialog
              open
              onOpenChange={() => undefined}
              targetRuleSet={{
                ...eligibleTarget,
                lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
                supersededAt: null,
              }}
              activeRuleSet={{
                ...eligibleTarget,
                lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
                supersededAt: null,
              }}
              hasUnresolvedPreparation={false}
            />
          </QueryClientProvider>,
        );
      });
      await settle();

      const receipt = document.body.querySelector(
        "[data-testid='rule-set-reactivation-receipt']",
      );
      assert.ok(receipt, "verified transition receipt must render");
      const transitionGrid = document.body.querySelector(
        "[data-testid='reactivation-receipt-transition']",
      );
      assert.ok(transitionGrid);
      assert.match(transitionGrid.textContent ?? "", /2026\.09\.p1 · Active/);
      assert.match(transitionGrid.textContent ?? "", /2026\.10\.p1 · Superseded/);
      assert.doesNotMatch(
        document.body.textContent ?? "",
        /2026\.09\.p1 · Historical SUPERSEDED/,
      );
    } finally {
      act(() => root.unmount());
      host.remove();
      stub.restore();
    }
  });

  it("RuleSetReactivationDialog surfaces server conflict without fabricating receipt", async () => {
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
    const eligibleTarget = {
      ruleSetVersionId: TARGET_ID,
      version: "2026.09.p1",
      legalSourceVersionId: CATALOG_ID,
      legalSourceVersion: "2026.09",
      ruleSetDigest: "b".repeat(64),
      lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
      activatedAt: "2026-09-10T00:00:00.000Z",
      supersededAt: "2026-10-10T00:00:00.000Z",
      createdAt: "2026-09-10T00:00:00.000Z",
      legalRequirementCount: 8,
      assessmentRuleCount: 9,
    };
    const stub = installFetch({
      [`POST /api/admin/compliance-rule-sets/${TARGET_ID}/reactivate`]:
        Response.json(
          {
            ok: false,
            problem: {
              type: "urn:lcsp:problem",
              status: 409,
              code: RULE_SET_REACTIVATION_ERROR_CODES.EXPECTED_ACTIVE_MISMATCH,
              titleKey: "t",
              detailKey: "d",
              requiredAction: "NONE",
              correlationId: "c1",
              meta: {},
            },
          },
          { status: 409 },
        ),
    });
    try {
      render(
        <QueryClientProvider client={client()}>
          <RuleSetReactivationDialog
            open
            onOpenChange={() => undefined}
            targetRuleSet={eligibleTarget}
            activeRuleSet={baseActive}
            hasUnresolvedPreparation={false}
          />
        </QueryClientProvider>,
      );
      await settle();
      click(document.body.querySelector("#confirm-reactivation-containment"));
      await settle();
      click(
        document.body.querySelector(
          "[data-testid='confirm-rule-set-reactivation']",
        ),
      );
      await settle();
      assert.equal(
        document.body.querySelector("[data-testid='rule-set-reactivation-receipt']"),
        null,
      );
      assert.match(
        document.body.textContent ?? "",
        /The active rule set changed while your dialog was open/,
      );
    } finally {
      stub.restore();
    }
  });

  it("maps LEGAL_RULE_SCOPE_REVIEW_REQUIRED explicitly and AssessmentRuleImportPanel enforces neutral pre-check provenance, 1-of-2 selection, portable halt, and idempotency reuse", async () => {
    const scopeErrorMsg = assessmentRuleImportErrorMessage(
      new ApiRequestError(LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED),
    );
    assert.match(scopeErrorMsg, /DEVELOPMENT_ONLY/);

    const RULE_2 = "22222222-2222-4222-8222-222222222223";
    const RESULT_2 = "33333333-3333-4333-8333-333333333334";
    const forgedPayload = JSON.stringify({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: CATALOG_ID,
      legalSourceVersionId: SOURCE_ID,
      dryRun: false,
      items: [],
      excludedItems: [],
    });
    const portableDoc2 = JSON.stringify({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: CATALOG_ID,
      legalSourceVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc",
      dryRun: false,
      items: [],
      excludedItems: [],
    });

    let dryRunCount = 0;
    let writeCount = 0;
    let activateCalls = 0;
    const activatePayloads: Array<{ expectedRevision: number; idempotencyKey: string; results: Array<{ ruleId: string }> }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).split("?")[0];
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      if (url.endsWith("/assessment-rules/import")) {
        if (body.dryRun) {
          dryRunCount += 1;
          return Response.json({
            ok: true,
            data: {
              catalogVersionId: CATALOG_ID,
              catalogRevision: 4,
              legalSourceVersionId: SOURCE_ID,
              dryRun: true,
              imported: [
                { ruleId: RULE_ID, resultId: null, revision: 1, assessmentRuleCount: 2, replayed: false },
                { ruleId: RULE_2, resultId: null, revision: 1, assessmentRuleCount: 3, replayed: false },
              ],
              excludedItems: [],
              unmatched: [],
            },
          });
        }
        writeCount += 1;
        return Response.json({
          ok: true,
          data: {
            catalogVersionId: CATALOG_ID,
            catalogRevision: 4,
            legalSourceVersionId: SOURCE_ID,
            dryRun: false,
            imported: [
              { ruleId: RULE_ID, resultId: RESULT_ID, revision: 2, assessmentRuleCount: 2, replayed: false },
              { ruleId: RULE_2, resultId: RESULT_2, revision: 2, assessmentRuleCount: 3, replayed: false },
            ],
            excludedItems: [],
            unmatched: [],
          },
        });
      }
      if (url.endsWith("/assessment-rules/activate")) {
        activateCalls += 1;
        activatePayloads.push(body);
        if (activateCalls === 1) {
          return Response.json(
            { ok: false, problem: { code: "CONFLICT", status: 500 } },
            { status: 500 },
          );
        }
        return Response.json({
          ok: true,
          data: {
            ruleSetVersionId: ACTIVE_ID,
            version: "2026.11.p1",
            selectedResultCount: body.results.length,
            assessmentRuleCount: 2,
            reused: false,
          },
        });
      }
      return Response.json({ ok: false, problem: { code: "NOT_STUBBED", status: 404 } }, { status: 404 });
    }) as typeof fetch;

    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const qc = client();
    try {
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <AssessmentRuleImportPanel
              catalogId={CATALOG_ID}
              catalogRevision={4}
              legalSourceVersionId={SOURCE_ID}
              activeRuleSetVersionId={ACTIVE_ID}
              activeRuleSetVersion="2026.10.p1"
              activeRuleSetCount={12}
              onClose={() => undefined}
            />
          </QueryClientProvider>,
        );
      });
      await settle();

      const input = host.querySelector<HTMLInputElement>(
        "#assessment-rule-import-files",
      );
      assert.ok(input);
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [
          { name: "FAKE-142-2026-ND-CP.json", text: async () => forgedPayload },
          { name: "doc-2.json", text: async () => portableDoc2 },
        ],
      });
      await act(async () => {
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();

      assert.doesNotMatch(
        host.textContent ?? "",
        /Official Vietnamese Công báo source/,
      );
      assert.match(host.textContent ?? "", /Unverified — awaiting server validation/);

      const checkForm = host.querySelector("form");
      assert.ok(checkForm);
      act(() => {
        checkForm.dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true }),
        );
      });
      await settle(10);
      assert.equal(dryRunCount, 2);
      assert.match(host.textContent ?? "", /Server dry-run \/ import checks passed/);

      click(byText(host, "button", enPages.legalRuleCatalog.importConfirm));
      await settle(10);
      assert.equal(writeCount, 2);

      // Select strictly 1 of the 2 eligible imported results.
      click(host.querySelector(`#import-candidate-${RULE_ID}`));
      await settle();
      click(byText(host, "button", enPages.legalRuleCatalog.importReviewActivation));
      await settle();

      const confirmActBtn = byText(
        host,
        "button",
        enPages.legalRuleCatalog.importConfirmActivation,
      );
      click(confirmActBtn);
      await settle();
      // Retry failed confirmation -> preserves SAME idempotencyKey and sends strictly 1 rule.
      click(confirmActBtn);
      await settle();

      assert.equal(activateCalls, 2);
      assert.equal(activatePayloads[0]?.results.length, 1);
      assert.equal(activatePayloads[0]?.results[0]?.ruleId, RULE_ID);
      assert.equal(
        activatePayloads[0]?.idempotencyKey,
        activatePayloads[1]?.idempotencyKey,
      );
    } finally {
      globalThis.fetch = originalFetch;
      act(() => root.unmount());
      host.remove();
    }
  });

  it("AssessmentRuleImportPanel halts sequential portable multi-file import on revision advance and blocks stale pre-open activation", async () => {
    const doc1 = JSON.stringify({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: CATALOG_ID,
      legalSourceVersionId: SOURCE_ID,
      dryRun: false,
      items: [],
      excludedItems: [],
    });
    const doc2 = JSON.stringify({
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: CATALOG_ID,
      legalSourceVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbd",
      dryRun: false,
      items: [],
      excludedItems: [],
    });

    let writeCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).split("?")[0];
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      if (url.endsWith("/assessment-rules/import")) {
        if (body.dryRun) {
          return Response.json({
            ok: true,
            data: {
              catalogVersionId: CATALOG_ID,
              catalogRevision: 4,
              legalSourceVersionId: SOURCE_ID,
              dryRun: true,
              imported: [
                { ruleId: RULE_ID, resultId: null, revision: 1, assessmentRuleCount: 2, replayed: false },
              ],
              excludedItems: [],
              unmatched: [],
            },
          });
        }
        writeCalls += 1;
        return Response.json({
          ok: true,
          data: {
            catalogVersionId: CATALOG_ID,
            // Server revision advances from 4 -> 5 on file 1 commit!
            catalogRevision: 5,
            legalSourceVersionId: SOURCE_ID,
            dryRun: false,
            imported: [
              { ruleId: RULE_ID, resultId: RESULT_ID, revision: 2, assessmentRuleCount: 2, replayed: false },
            ],
            excludedItems: [],
            unmatched: [],
          },
        });
      }
      return Response.json({ ok: false, problem: { code: "NOT_STUBBED", status: 404 } }, { status: 404 });
    }) as typeof fetch;

    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const qc = client();
    try {
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <AssessmentRuleImportPanel
              catalogId={CATALOG_ID}
              catalogRevision={4}
              legalSourceVersionId={SOURCE_ID}
              activeRuleSetVersionId={ACTIVE_ID}
              activeRuleSetVersion="2026.10.p1"
              activeRuleSetCount={12}
              onClose={() => undefined}
            />
          </QueryClientProvider>,
        );
      });
      await settle();

      const input = host.querySelector<HTMLInputElement>(
        "#assessment-rule-import-files",
      );
      assert.ok(input);
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [
          { name: "doc-1.json", text: async () => doc1 },
          { name: "doc-2.json", text: async () => doc2 },
        ],
      });
      await act(async () => {
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();

      const checkForm = host.querySelector("form");
      assert.ok(checkForm);
      act(() => {
        checkForm.dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true }),
        );
      });
      await settle(10);
      click(byText(host, "button", enPages.legalRuleCatalog.importConfirm));
      await settle(10);

      assert.equal(
        writeCalls,
        1,
        "portable doc 2 must NOT POST after doc 1 shifts server catalogRevision",
      );
      assert.ok(
        host.querySelector("[data-testid='import-partial-alert']"),
        "partial multi-file alert must appear cleanly",
      );

      // Select eligible committed rule from doc 1, then simulate concurrent live catalog move to rev 6.
      click(host.querySelector(`#import-candidate-${RULE_ID}`));
      await settle();
      act(() => {
        root.render(
          <QueryClientProvider client={qc}>
            <AssessmentRuleImportPanel
              catalogId={CATALOG_ID}
              catalogRevision={6}
              legalSourceVersionId={SOURCE_ID}
              activeRuleSetVersionId={ACTIVE_ID}
              activeRuleSetVersion="2026.10.p1"
              activeRuleSetCount={12}
              onClose={() => undefined}
            />
          </QueryClientProvider>,
        );
      });
      await settle();

      assert.ok(
        host.querySelector("[data-testid='import-pre-open-stale-alert']"),
        "pre-open stale alert must block opening activation review",
      );
      assert.equal(
        byText<HTMLButtonElement>(
          host,
          "button",
          enPages.legalRuleCatalog.importReviewActivation,
        )?.disabled,
        true,
      );
    } finally {
      globalThis.fetch = originalFetch;
      act(() => root.unmount());
      host.remove();
    }
  });
});
