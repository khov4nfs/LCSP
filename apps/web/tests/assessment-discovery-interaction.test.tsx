import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ASSESSMENT_DISCOVERY_RUN_STATUSES,
  DISCOVERY_DETAIL_COLLECTIONS,
  DISCOVERY_EVIDENCE_STRENGTHS,
  DISCOVERY_OBSERVATION_STATUSES,
  DISCOVERY_REACHABILITY_STATES,
  DISCOVERY_RULE_CANDIDATE_STATES,
  DISCOVERY_SIGNAL_TYPES,
  DISCOVERY_SOURCE_CLASSIFICATIONS,
  REPOSITORY_DISCOVERY_VERSIONS,
  REPOSITORY_SCANNER_VERSIONS,
} from "@lcsp/contracts/assessment-domain";
import { AGENT_STREAM_BOUNDARY_TYPES, ASSESSMENT_AGENT_STREAM_EVENT_TYPES, REPOSITORY_DISCOVERY_SSE_EVENT, REPOSITORY_DISCOVERY_STREAM_SOURCE } from "@lcsp/contracts/evidence";
import { render, settle, click, byText, installFakeEventSource } from "./support/dom.ts";
import { WorkspaceRuntimeProvider } from "../src/features/workspace/components/organisms/workspace-runtime-provider";
import { setAppLocale } from "../src/lib/locale.ts";
import { RuleAuditPicker } from "../src/features/assessment-runtime/components/organisms/rule-audit-picker.tsx";
import { copy } from "../src/features/assessment-runtime/utils/conversation-copy.ts";

const catalog = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const ASSESSMENT_ID = catalog.assessmentId as string;
const RUN_ID = "11111111-1111-4111-8111-111111111111";
const USE_CASE_ID = `sha256:${"a".repeat(64)}`;
const RANGE_ID = `sha256:${"b".repeat(64)}`;
const DIGEST = `sha256:${"c".repeat(64)}`;
const COMMIT = "d".repeat(40);
const QUESTION = "Does the service retain account access logs?";

function makeRunView(overrides?: {
  status?: (typeof ASSESSMENT_DISCOVERY_RUN_STATUSES)[keyof typeof ASSESSMENT_DISCOVERY_RUN_STATUSES];
  aiUseCaseCount?: number;
  ruleCandidateCount?: number;
  knownGapCount?: number;
  truncated?: boolean;
  includeRange?: boolean;
  includeQuestion?: boolean;
}) {
  const status =
    overrides?.status ?? ASSESSMENT_DISCOVERY_RUN_STATUSES.completed;
  const aiUseCaseCount = overrides?.aiUseCaseCount ?? 1;
  const ruleCandidateCount = overrides?.ruleCandidateCount ?? 1;
  const knownGapCount = overrides?.knownGapCount ?? 0;
  const truncated = overrides?.truncated ?? false;
  const includeRange = overrides?.includeRange ?? true;
  const includeQuestion = overrides?.includeQuestion ?? true;

  return {
    runId: RUN_ID,
    assessmentId: ASSESSMENT_ID,
    status,
    attempt: 1,
    repositorySnapshotId: catalog.repositorySnapshotId,
    repositoryCommit: COMMIT,
    sourcePathPrefix: null,
    requestedAt: "2026-11-28T10:00:00.000Z",
    startedAt: "2026-11-28T10:00:01.000Z",
    completedAt:
      status === ASSESSMENT_DISCOVERY_RUN_STATUSES.completed
        ? "2026-11-28T10:00:05.000Z"
        : null,
    failedAt:
      status === ASSESSMENT_DISCOVERY_RUN_STATUSES.failed
        ? "2026-11-28T10:00:05.000Z"
        : null,
    errorCode: status === ASSESSMENT_DISCOVERY_RUN_STATUSES.failed ? "SCAN_FAILED" : null,
    discovery:
      status === ASSESSMENT_DISCOVERY_RUN_STATUSES.completed
        ? {
            available: true as const,
            discovery: {
              recordId: "55555555-5555-4555-8555-555555555555",
              repositorySnapshotId: catalog.repositorySnapshotId,
              repositoryId: "acme/checkout-service",
              repositoryCommit: COMMIT,
              sourcePathPrefix: null,
              scannerVersion: REPOSITORY_SCANNER_VERSIONS.v1,
              discoveryVersion: REPOSITORY_DISCOVERY_VERSIONS.v1,
              scannerSignature: DIGEST,
              graphIndexVersion: "1",
              cacheIdentity: DIGEST,
              contentDigest: DIGEST,
              sourceRangeCount: includeRange ? 1 : 0,
              aiUseCaseCount,
              ruleCandidateCount,
              knownGapCount,
              unsupportedLanguageCount: 0,
              unresolvedCallCount: 0,
              resourceBudget: { maxFiles: 100, maxBytes: 100000, maxRanges: 100 },
              resourceUsage: { filesScanned: 10, bytesInspected: 2048, rangesProduced: 1 },
              remainingBudget: { files: 90, bytes: 97952, ranges: 99 },
              coverageImpact: {
                knownGapCount,
                unresolvedCallCount: 0,
                unsupportedLanguageCount: 0,
                truncated,
              },
              expansionCount: 0,
              preview: {
                ranges: includeRange
                  ? [
                      {
                        rangeId: RANGE_ID,
                        path: "src/auth/access-log.ts",
                        startLine: 12,
                        endLine: 28,
                        symbol: "writeAccessLog",
                        signalType: DISCOVERY_SIGNAL_TYPES.control,
                        sourceClassification:
                          DISCOVERY_SOURCE_CLASSIFICATIONS.reachableProduction,
                        reachability: DISCOVERY_REACHABILITY_STATES.confirmed,
                        observationStatus:
                          DISCOVERY_OBSERVATION_STATUSES.observedSourceFact,
                        evidenceStrength:
                          DISCOVERY_EVIDENCE_STRENGTHS.directSource,
                        explanation: "Writes user access logs to audit store.",
                        snippet:
                          "export async function writeAccessLog(event: AccessLogEvent): Promise<void> {\n  await auditStore.insert(\"access_logs\", event);\n}",
                        useCaseIds: [USE_CASE_ID],
                      },
                    ]
                  : [],
                aiUseCases:
                  aiUseCaseCount > 0
                    ? [
                        {
                          useCaseId: USE_CASE_ID,
                          name: "Checkout Fraud Scorer",
                          observationStatus:
                            DISCOVERY_OBSERVATION_STATUSES.observedSourceFact,
                          providerOrFramework: "openai",
                          invocationRangeIds: includeRange ? [RANGE_ID] : [],
                          unresolvedQuestions: includeQuestion ? [QUESTION] : [],
                        },
                      ]
                    : [],
                ruleCandidates:
                  ruleCandidateCount > 0
                    ? [
                        {
                          assessmentRuleId: "Rule-3",
                          assessmentRuleVersion: "v1",
                          state: DISCOVERY_RULE_CANDIDATE_STATES.needsContext,
                          supportingUseCaseIds: [USE_CASE_ID],
                          supportingRangeIds: includeRange ? [RANGE_ID] : [],
                          supportingFactIds: [],
                          matchedTerms: ["access log"],
                          applicabilityElements: ["Account access logs"],
                          unresolvedConditions: [],
                          rationale: "Access logging module detected.",
                          limitations: [],
                          authorizesAssessment: false as const,
                        },
                      ]
                    : [],
                knownGaps: [],
                unsupportedLanguages: [],
                unresolvedCalls: [],
              },
              createdAt: "2026-11-28T10:00:05.000Z",
            },
          }
        : { available: false as const, discovery: null },
  };
}

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
}

// Automatic preparation is the workflow; unknown context remains for the Root's native HITL.
for (const locale of ["en", "vi"] as const) {
  test(`${locale}: automatic discovery precedes selection without a pre-audit interview`, async () => {
    setAppLocale(locale);
    let run = makeRunView({ status: ASSESSMENT_DISCOVERY_RUN_STATUSES.running });
    const originalFetch = globalThis.fetch;
    const posts: string[] = [];
    const contextReads: string[] = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (init?.method === "POST") posts.push(url.pathname);
      if (url.pathname.includes("/context-answers")) contextReads.push(url.pathname);
      if (url.pathname.endsWith("/rules")) return Response.json({ ok: true, data: catalog });
      if (url.pathname.endsWith("/discovery-runs/latest")) {
        return Response.json({ ok: true, data: { available: true, run, runs: [run] } });
      }
      if (url.pathname.endsWith("/details")) {
        const collection = url.searchParams.get("collection");
        if (collection === DISCOVERY_DETAIL_COLLECTIONS.candidateEvidence) {
          assert.equal(url.searchParams.get("assessmentRuleId"), "Rule-3");
          assert.equal(url.searchParams.get("limit"), "1");
          const offset = Number(url.searchParams.get("offset"));
          const files = [
            { path: "src/auth/access-log.ts", ranges: [{ rangeId: RANGE_ID, startLine: 12, endLine: 12, snippet: 'await auditStore.insert("access_logs", event);' }] },
            { path: "src/auth/policy.ts", ranges: [{ rangeId: USE_CASE_ID, startLine: 3, endLine: 3, snippet: null }] },
          ];
          return Response.json({ ok: true, data: {
            recordId: "55555555-5555-4555-8555-555555555555",
            contentDigest: DIGEST, collection, total: files.length, offset,
            limit: 1, nextOffset: offset + 1 < files.length ? offset + 1 : null,
            items: files.slice(offset, offset + 1),
          } });
        }
        const items = run.discovery.available
          ? collection === DISCOVERY_DETAIL_COLLECTIONS.aiUseCases
            ? run.discovery.discovery.preview.aiUseCases
            : run.discovery.discovery.preview.ruleCandidates
          : [];
        return Response.json({ ok: true, data: {
          recordId: "55555555-5555-4555-8555-555555555555",
          contentDigest: DIGEST, collection, total: items.length, offset: 0,
          limit: 100, nextOffset: null, items,
        } });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`);
    };
    const client = createClient();
    const stream = installFakeEventSource();
    try {
      const view = render(
        <QueryClientProvider client={client}>
          <WorkspaceRuntimeProvider>
            <RuleAuditPicker assessmentId={ASSESSMENT_ID} />
          </WorkspaceRuntimeProvider>
        </QueryClientProvider>,
      );
      await settle();
      assert.ok(view.textContent?.includes(copy("ruleAudit.discovery.scanMessage")));
      const event = {
        eventId: "scan-message", sequence: 1, clientSequence: null,
        emittedAt: "2026-11-26T00:00:00.000Z",
        assessmentId: ASSESSMENT_ID, boundaryId: ASSESSMENT_ID, runId: RUN_ID,
        boundaryType: AGENT_STREAM_BOUNDARY_TYPES.assessment,
        eventType: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.customProgress,
        source: REPOSITORY_DISCOVERY_STREAM_SOURCE, text: "Scanner output before completion.",
        preparationRunId: null, correlationId: "corr", agentName: null, subagentName: null,
        namespace: [], nodeName: null, messageId: null, toolName: null, toolCallId: null,
        status: null, data: null,
      };
      // Exercise the real SSE parser and provider with two independent discovery runs.
      act(() => {
        const source = stream.instances.at(-1);
        source?.emit(REPOSITORY_DISCOVERY_SSE_EVENT, event);
        source?.emit(REPOSITORY_DISCOVERY_SSE_EVENT, event);
        source?.emit(REPOSITORY_DISCOVERY_SSE_EVENT, { ...event, eventId: "old-message", runId: "old-run", text: "Old run output." });
        source?.emit("workspace.runtime", {
          emitted_at: event.emittedAt, canonical_assessments: [], canonical_events: [],
        });
      });
      assert.equal(view.querySelector('[role="log"]')?.textContent, event.text);
      assert.equal(view.querySelectorAll("[data-rule-id]").length, 0);
      assert.ok(!byText(view, "button", copy("ruleAudit.discovery.start")));
      run = makeRunView();
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["assessment", ASSESSMENT_ID, "discovery", "latest"] });
      });
      await settle();
      // The main table is ready and seeded before opening repository details.
      assert.ok(!view.textContent?.includes("Checkout Fraud Scorer"));
      assert.match(view.textContent ?? "", /1 of 20 selected|Đã chọn 1 trên 20/);
      assert.ok(view.querySelector('[data-rule-id="Rule-3"] [aria-checked="true"], [data-rule-id="Rule-3"] input:checked'));
      click(byText(view, "button", copy("ruleAudit.discovery.reviewDiscovery")));
      await settle();
      const details = document.querySelector('[role="dialog"]') as HTMLElement;
      assert.ok(details?.textContent?.includes("Checkout Fraud Scorer"));
      assert.ok(!view.textContent?.includes("Access logging module detected."));
      const summary = byText(details, "summary", copy("ruleAudit.discovery.evidenceProvenanceTitle"));
      assert.ok(summary);
      const disclosure = summary.closest("details");
      assert.ok(disclosure);
      act(() => {
        disclosure.open = true;
        disclosure.dispatchEvent(new Event("toggle"));
      });
      await settle();
      assert.equal(disclosure.querySelector("pre code")?.textContent, 'await auditStore.insert("access_logs", event);');
      assert.ok(disclosure.textContent?.includes(copy("ruleAudit.discovery.evidencePage", { current: 1, total: 2 })));
      assert.equal(byText<HTMLButtonElement>(disclosure, "button", copy("ruleAudit.discovery.evidencePrevious"))?.disabled, true);
      click(byText(disclosure, "button", copy("ruleAudit.discovery.evidenceNext")));
      await settle();
      assert.ok(disclosure.textContent?.includes("src/auth/policy.ts"));
      assert.ok(disclosure.textContent?.includes(copy("ruleAudit.discovery.evidenceMissing")));
      assert.equal(disclosure.querySelector("pre code"), null);
      assert.ok(disclosure.textContent?.includes(copy("ruleAudit.discovery.evidencePage", { current: 2, total: 2 })));
      assert.equal(byText<HTMLButtonElement>(disclosure, "button", copy("ruleAudit.discovery.evidenceNext"))?.disabled, true);
      click(byText(disclosure, "button", copy("ruleAudit.discovery.evidencePrevious")));
      await settle();
      assert.equal(disclosure.querySelector("pre code")?.textContent, 'await auditStore.insert("access_logs", event);');
      assert.ok(!view.textContent?.includes(copy("ruleAudit.discovery.statusCompleted")));
      assert.equal(view.querySelectorAll("[data-rule-id]").length, 20);
      assert.ok(details.textContent?.includes(copy("ruleAudit.discovery.suggestedSelectedCount", { count: 1 })));
      assert.equal(byText(details, "button", copy("ruleAudit.discovery.selectCandidateRules")), null);
      assert.equal(posts.length, 0);
      assert.equal(contextReads.length, 0);
      assert.ok(!view.textContent?.includes(QUESTION));
    } finally {
      await client.cancelQueries();
      stream.restore();
      globalThis.fetch = originalFetch;
      client.clear();
      act(() => setAppLocale("en"));
    }
  });
}

test("no-AI, interrupted coverage, and missing evidence render explicit states without blocking manual selection", async () => {
  setAppLocale("en");
  const run = makeRunView({
    aiUseCaseCount: 0,
    ruleCandidateCount: 0,
    knownGapCount: 2,
    truncated: true,
    includeRange: false,
    includeQuestion: false,
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === `/api/assessments/${ASSESSMENT_ID}/rules`) {
      return Response.json({ ok: true, data: catalog });
    }
    if (url.pathname.endsWith("/discovery-runs/latest")) {
      return Response.json({ ok: true, data: { available: true, run, runs: [run] } });
    }
    if (url.pathname.endsWith("/details")) {
      return Response.json({
        ok: true,
        data: {
          recordId: "55555555-5555-4555-8555-555555555555",
          contentDigest: DIGEST,
          collection: url.searchParams.get("collection"),
          total: 0,
          offset: 0,
          limit: 100,
          nextOffset: null,
          items: [],
        },
      });
    }
    throw new Error(`Unexpected fetch: ${url.pathname}`);
  };

  const client = createClient();
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <RuleAuditPicker assessmentId={ASSESSMENT_ID} />
      </QueryClientProvider>,
    );
    await settle();
    click(byText(view, "button", copy("ruleAudit.discovery.reviewDiscovery")));
    await settle();
    const details = document.querySelector('[role="dialog"]');
    assert.ok(details);
    assert.ok(details?.textContent?.includes(copy("ruleAudit.discovery.noAiTitle")));
    assert.ok(details.textContent?.includes(copy("ruleAudit.discovery.interruptedWarning", { gaps: 2 })));
    assert.ok(details.textContent?.includes(copy("ruleAudit.discovery.noCandidates")));
    assert.equal(view.querySelectorAll("[data-rule-id]").length, 20);
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
  }
});

test("failed discovery run allows explicit retry", async () => {
  setAppLocale("en");
  let run = makeRunView({ status: ASSESSMENT_DISCOVERY_RUN_STATUSES.failed });
  const originalFetch = globalThis.fetch;
  let postCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === `/api/assessments/${ASSESSMENT_ID}/rules`) {
      return Response.json({ ok: true, data: catalog });
    }
    if (url.pathname.endsWith("/discovery-runs/latest")) {
      return Response.json({ ok: true, data: { available: true, run, runs: [run] } });
    }
    if (url.pathname.endsWith("/discovery-runs") && method === "POST") {
      postCount += 1;
      run = makeRunView({
        status: ASSESSMENT_DISCOVERY_RUN_STATUSES.completed,
        includeQuestion: false,
      });
      return Response.json({ ok: true, data: { batchId: null, run, runs: [run] } });
    }
    if (url.pathname.endsWith("/details")) {
      return Response.json({
        ok: true,
        data: {
          recordId: "55555555-5555-4555-8555-555555555555",
          contentDigest: DIGEST,
          collection: url.searchParams.get("collection"),
          total: 0,
          offset: 0,
          limit: 100,
          nextOffset: null,
          items: [],
        },
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url.pathname}`);
  };

  const client = createClient();
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <RuleAuditPicker assessmentId={ASSESSMENT_ID} />
      </QueryClientProvider>,
    );
    await settle();

    click(byText(view, "button", copy("ruleAudit.discovery.reviewDiscovery")));
    await settle();
    const details = document.querySelector('[role="dialog"]') as HTMLElement;
    assert.ok(details?.textContent?.includes(copy("ruleAudit.discovery.failed")));
    const retryBtn = byText<HTMLButtonElement>(
      details,
      "button",
      copy("ruleAudit.discovery.retry"),
    );
    assert.ok(retryBtn);
    click(retryBtn);
    await settle();

    assert.equal(postCount, 1);
    assert.ok(!view.textContent?.includes(copy("ruleAudit.discovery.scanMessage")));
  } finally {
    await client.cancelQueries();
    globalThis.fetch = originalFetch;
    client.clear();
  }
});
