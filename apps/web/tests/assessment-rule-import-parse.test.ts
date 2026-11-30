import assert from "node:assert/strict";
import { test } from "node:test";

import { ASSESSMENT_RULE_IMPORT_FILE_ISSUES as ISSUES } from "../src/features/admin/config/legal-rule-catalog.config";
import { parseAssessmentRuleImportDocument } from "../src/features/admin/schemas/assessment-rule-import-form.schema";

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
