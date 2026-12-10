import assert from "node:assert/strict";
import test from "node:test";
import {
  CARRY_FORWARD_CITATION_CHANGES,
  CARRY_FORWARD_OUTCOMES,
  carryForwardRequestSchema,
  type CarryForwardReport,
} from "@lcsp/contracts/legal-rule-catalog";
import { resolveMessage } from "@lcsp/i18n";
import {
  buildCarryForwardRequest,
  carryForwardFormSchema,
} from "../src/features/admin/schemas/carry-forward-form.schema.ts";
import {
  carryForwardChangeKey,
  carryForwardOutcomeKey,
  carryForwardUnmatchedKey,
  rulesNeedingAttention,
} from "../src/features/admin/utils/carry-forward-report.ts";

const baseId = "00000000-0000-4000-8000-000000000003";
const valid = { baseCatalogVersionId: baseId, confirm: false, reason: "" };

test("the form needs a base catalog and, when the Admin confirms, a reason", () => {
  assert.equal(carryForwardFormSchema.safeParse(valid).success, true);
  const noBase = carryForwardFormSchema.safeParse({
    ...valid,
    baseCatalogVersionId: "",
  });
  assert.equal(noBase.success, false);
  assert.equal(noBase.error?.issues[0]?.message, "carryForward.baseRequired");
  const noReason = carryForwardFormSchema.safeParse({
    ...valid,
    confirm: true,
    reason: "   ",
  });
  assert.equal(noReason.success, false);
  assert.equal(
    noReason.error?.issues[0]?.message,
    "carryForward.reasonRequired",
  );
  assert.deepEqual(noReason.error?.issues[0]?.path, ["reason"]);
});

test("the request carries a confirmation only when the Admin gave one, and always matches the API contract", () => {
  const plain = buildCarryForwardRequest(valid, true);
  assert.deepEqual(plain, { baseCatalogVersionId: baseId, dryRun: true });
  const confirmed = buildCarryForwardRequest(
    { ...valid, confirm: true, reason: "  Điều khoản không đổi.  " },
    false,
  );
  assert.deepEqual(confirmed, {
    baseCatalogVersionId: baseId,
    dryRun: false,
    selfAttestation: {
      confirmsSelfAttestation: true,
      reason: "Điều khoản không đổi.",
    },
  });
  assert.equal(carryForwardRequestSchema.safeParse(plain).success, true);
  assert.equal(carryForwardRequestSchema.safeParse(confirmed).success, true);
  // A reason typed and then unticked must not leak into the request.
  assert.equal(
    "selfAttestation" in
      buildCarryForwardRequest({ ...valid, reason: "stale" }, false),
    false,
  );
});

test("every outcome, change and unmatched reason resolves to localized copy in both languages", () => {
  const keys = [
    ...Object.values(CARRY_FORWARD_OUTCOMES).map(carryForwardOutcomeKey),
    ...Object.values(CARRY_FORWARD_CITATION_CHANGES).map(carryForwardChangeKey),
    ...[
      "NOT_IN_CATALOG",
      "SOURCE_TEXT_CHANGED",
      "AMBIGUOUS",
      "anything-else",
      null,
    ].map(carryForwardUnmatchedKey),
  ];
  for (const key of keys)
    for (const locale of ["en", "vi"] as const) {
      const text = resolveMessage(
        locale,
        `pages.legalRuleCatalog.${key}` as never,
      );
      assert.notEqual(text, `pages.legalRuleCatalog.${key}`);
      // No raw SCREAMING_SNAKE_CASE enum may reach the screen.
      assert.doesNotMatch(text, /^[A-Z_]+$/u);
    }
  assert.equal(
    carryForwardUnmatchedKey("anything-else"),
    "carryForward.unmatched.DEFAULT",
  );
});

test("only rules that still need work are listed for attention", () => {
  const rule = (
    outcome: CarryForwardReport["rules"][number]["outcome"],
    id: string,
  ) => ({
    legalRuleId: id,
    title: id,
    outcome,
    classification: null,
    changes: [],
    unmatchedReason: null,
    resultId: null,
    revision: null,
  });
  const report = {
    rules: [
      rule("CARRIED", "a"),
      rule("NEEDS_PREPARATION", "b"),
      rule("ALREADY_CURRENT", "c"),
      rule("UNMATCHED", "d"),
      rule("NOT_PORTABLE", "e"),
    ],
  };
  assert.deepEqual(
    rulesNeedingAttention(report).map((item) => item.legalRuleId),
    ["b", "d", "e"],
  );
});
