import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AI_PROVIDER_EVIDENCE_STATES,
  AI_PROVIDER_REQUEST_STATES,
  type AiProviderEvidence,
} from "@lcsp/contracts/shared";
import { providerSettlementEvidence } from "./admin-provider-settlement-evidence";
const evidence: AiProviderEvidence = {
  evidenceId: "artifact",
  caseId: "case",
  invocationId: "inv",
  checkedAt: "2026-12-06T00:00:00Z",
  verification: AI_PROVIDER_EVIDENCE_STATES.manualReview,
  request: {
    requestId: "request-id",
    model: "model",
    occurredAt: null,
    inputTokens: "0",
    outputTokens: "42",
    cachedInputTokens: "100",
    cacheWriteTokens: null,
    durationMs: 100,
    state: AI_PROVIDER_REQUEST_STATES.succeeded,
    providerQuotaUnits: "999999",
  },
};
const existing = {
  inputTokens: 0,
  outputTokens: 0,
  providerResponseId: "message-id",
  auditRationale: "",
};
test("prefills explicit counts without treating quota as fees or request id as message id", () => {
  const result = providerSettlementEvidence(evidence, "case", "inv", existing);
  assert.equal(result.inputTokens, 0);
  assert.equal(result.outputTokens, 42);
  assert.equal(result.cachedInputTokens, 100);
  assert.equal(result.cacheWriteTokens, undefined);
  assert.equal(result.providerResponseId, "message-id");
  assert.match(result.auditRationale, /artifact/);
  assert.equal(Reflect.has(result, "providerQuotaUnits"), false);
});
test("rejects another physical invocation", () =>
  assert.throws(() =>
    providerSettlementEvidence(evidence, "case", "other", existing),
  ));
test("rejects incomplete usage rather than reuse a default zero", () =>
  assert.throws(() =>
    providerSettlementEvidence(
      { ...evidence, request: { ...evidence.request, inputTokens: null } },
      "case",
      "inv",
      existing,
    ),
  ));
test("rejects unsafe token counts", () =>
  assert.throws(() =>
    providerSettlementEvidence(
      {
        ...evidence,
        request: { ...evidence.request, inputTokens: "99999999999999999999" },
      },
      "case",
      "inv",
      existing,
    ),
  ));
test("does not overwrite recorded pricing-pending evidence", () =>
  assert.throws(() =>
    providerSettlementEvidence(evidence, "case", "inv", existing, {
      outputTokens: 99,
    }),
  ));
