import assert from "node:assert/strict";
import { test } from "node:test";

import { ASSESSMENT_RULE_IMPORT_FILE_ISSUES as ISSUES } from "../src/features/admin/config/legal-rule-catalog.config";
import {
  assessmentRuleImportFormSchema,
  parseAssessmentRuleImportDocument,
  withSelfAttestation,
} from "../src/features/admin/schemas/assessment-rule-import-form.schema";

const catalogId = "00000000-0000-4000-8000-0000000000c1";
const sourceId = "00000000-0000-4000-8000-0000000000a1";
const target = { catalogId, catalogRevision: 7 };

function parse(body: Record<string, unknown>) {
  return parseAssessmentRuleImportDocument(
    {
      name: "doc.json",
      text: JSON.stringify({
        schemaVersion: 1,
        items: [],
        excludedItems: [],
        ...body,
      }),
    },
    target,
  );
}

test("a document that omits its catalog pins defers to the selected catalog", () => {
  const result = parse({});
  assert.equal(result.ok, true);
});

test("a supplied catalog, revision or source pin must still match", () => {
  const wrongCatalog = parse({
    catalogVersionId: "00000000-0000-4000-8000-0000000000c2",
  });
  assert.deepEqual(
    wrongCatalog.ok ? null : wrongCatalog.issue,
    ISSUES.WRONG_CATALOG,
  );
  const stale = parse({ catalogVersionId: catalogId, expectedCatalogRevision: 6 });
  assert.deepEqual(stale.ok ? null : stale.issue, ISSUES.STALE_REVISION);
  const matching = parse({
    catalogVersionId: catalogId,
    expectedCatalogRevision: 7,
    legalSourceVersionId: sourceId,
  });
  assert.equal(matching.ok, true);
});

test("an Admin self-attestation in the document is sent through unchanged", () => {
  const result = parse({
    selfAttestation: { confirmsSelfAttestation: true, reason: "đã rà soát" },
  });
  assert.equal(result.ok, true);
  if (result.ok)
    assert.deepEqual(result.request.selfAttestation, {
      confirmsSelfAttestation: true,
      reason: "đã rà soát",
    });
});

test("the form allows self-attestation without requiring a manual reason field", () => {
  const documents = [{ name: "doc.json", text: "{}" }];
  assert.equal(
    assessmentRuleImportFormSchema.safeParse({
      documents,
      selfAttest: false,
      selfAttestReason: "",
    }).success,
    true,
  );
  // LCSP-436 removed the manual reason textarea while keeping optional string validation.
  const blank = assessmentRuleImportFormSchema.safeParse({
    documents,
    selfAttest: true,
    selfAttestReason: "   ",
  });
  assert.equal(blank.success, true);
  assert.equal(
    assessmentRuleImportFormSchema.safeParse({
      documents,
      selfAttest: true,
      selfAttestReason: "đã rà soát",
    }).success,
    true,
  );
});

test("withSelfAttestation adds the trimmed reason or fallback when chosen and keeps a file's own attestation otherwise", () => {
  const base = { schemaVersion: 1, items: [], excludedItems: [] } as never;
  const chosen = withSelfAttestation(base, {
    selfAttest: true,
    selfAttestReason: "  đã rà soát  ",
  });
  assert.deepEqual(chosen.selfAttestation, {
    confirmsSelfAttestation: true,
    reason: "đã rà soát",
  });
  const defaulted = withSelfAttestation(base, {
    selfAttest: true,
    selfAttestReason: "   ",
  });
  assert.deepEqual(defaulted.selfAttestation, {
    confirmsSelfAttestation: true,
    reason: "Admin self-attested via rule import dialog",
  });
  const own = {
    ...(base as object),
    selfAttestation: { confirmsSelfAttestation: true, reason: "từ file" },
  } as never;
  assert.equal(
    withSelfAttestation(own, { selfAttest: false, selfAttestReason: "x" }),
    own,
  );
});
