import assert from "node:assert/strict";
import test from "node:test";
import { LEGAL_RULE_CATALOG_ERRORS } from "@lcsp/contracts/legal-rule-catalog";
import { resolveMessage } from "@lcsp/i18n";
import { resolveActivationProblemMessageKey } from "../src/features/admin/utils/legal-rule-formatter.ts";

test("removal acknowledgement refusal maps to its own actionable message in both locales", () => {
  const key = resolveActivationProblemMessageKey(
    LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED,
  );
  assert.equal(key, "pages.complianceRuleSets.diff.removalRejected");
  assert.ok(key);
  assert.notEqual(resolveMessage("en", key), key);
  assert.notEqual(resolveMessage("vi", key), key);
  assert.notEqual(resolveMessage("en", key), resolveMessage("vi", key));
});

test("a catalog of an outdated source maps to its own message that tells the Admin to review the ACTIVE Rule Set", () => {
  const key = resolveActivationProblemMessageKey(
    LEGAL_RULE_CATALOG_ERRORS.SOURCE_NOT_ACTIVE,
  );
  assert.equal(key, "pages.complianceRuleSets.diff.sourceNotActive");
  assert.ok(key);
  assert.notEqual(resolveMessage("en", key), key);
  assert.notEqual(resolveMessage("vi", key), key);
  assert.notEqual(resolveMessage("en", key), resolveMessage("vi", key));
});

test("other or missing activation problem codes fall back to the generic error", () => {
  for (const code of [
    LEGAL_RULE_CATALOG_ERRORS.STALE,
    LEGAL_RULE_CATALOG_ERRORS.INVALID,
    "",
    null,
    undefined,
  ])
    assert.equal(resolveActivationProblemMessageKey(code), null);
});
