import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  RULE_SET_REACTIVATION_ERROR_CODES,
  RULE_SET_REACTIVATION_REASONS,
} from "@lcsp/contracts/compliance-rule-set";
import { enPages, viPages, type MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { ApiRequestError } from "@/lib/api/api-request";
import { ASSESSMENT_RULE_IMPORT_STAGES } from "../config/legal-rule-catalog.config";
import {
  EXECUTION_STATUS_TONES,
  LIFECYCLE_STATUS_TONES,
} from "../config/rule-set-lifecycle.config";
import { ruleSetReactivationFormSchema } from "../schemas/rule-set-reactivation.schema";
import { resolveRuleSetReactivationErrorKey } from "./rule-set-reactivation-error";

test("resolveRuleSetReactivationErrorKey maps all server reactivation error codes cleanly in EN and VI", () => {
  const codes = [
    ...Object.values(RULE_SET_REACTIVATION_ERROR_CODES),
    COMPLIANCE_RULE_SET_ERROR_CODES.idempotencyConflict,
    "UNKNOWN_REACTIVATION_ERROR",
  ];
  for (const code of codes) {
    const key = resolveRuleSetReactivationErrorKey(
      new ApiRequestError(code),
    ) as MessageKey;
    const msg = resolveAppMessage(key);
    assert.ok(msg.length > 0 && msg !== key, `missing message for ${key}`);
    const errorField = key.split(".").pop() as keyof typeof enPages.complianceRuleSets.reactivation.errors;
    assert.ok(enPages.complianceRuleSets.reactivation.errors[errorField]);
    assert.ok(viPages.complianceRuleSets.reactivation.errors[errorField]);
  }
  assert.ok(enPages.complianceRuleSets.reactivation.title.length > 0);
  assert.ok(viPages.complianceRuleSets.reactivation.title.length > 0);
});

test("ruleSetReactivationFormSchema requires explicit semantic containment confirmation", () => {
  const rejected = ruleSetReactivationFormSchema.safeParse({
    reason: RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
    confirmsSemanticContainment: false,
  });
  assert.equal(rejected.success, false);
  const accepted = ruleSetReactivationFormSchema.safeParse({
    reason: RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
    confirmsSemanticContainment: true,
  });
  assert.equal(accepted.success, true);
});

test("lifecycle and execution status tone maps cover every contract state", () => {
  for (const state of Object.values(ARTIFACT_LIFECYCLE_STATES)) {
    assert.ok(LIFECYCLE_STATUS_TONES[state]);
  }
  for (const state of Object.values(AGENT_EXECUTION_STATES)) {
    assert.ok(EXECUTION_STATUS_TONES[state]);
  }
  assert.deepEqual(Object.keys(ASSESSMENT_RULE_IMPORT_STAGES), [
    "IDLE",
    "CHECKING",
    "CHECKED",
    "IMPORTING",
    "DONE",
    "ACTIVATION_CONFIRMING",
    "ACTIVATED",
  ]);
});
