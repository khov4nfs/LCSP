import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addDocumentIdentitiesToSelection,
  buildProvisionImportBatches,
} from "../src/features/admin/utils/legal-rule-source-selection";

const base = { documentTitle: "Luật AI" };

test("batches selections per source version and never exceeds the batch size", () => {
  const selections = [
    ...Array.from({ length: 5 }, (_, index) => ({
      ...base,
      sourceVersionId: "v1",
      legalRuleId: `r${index}`,
      documentId: "d1",
      locator: `art-${index}`,
    })),
    {
      ...base,
      sourceVersionId: "v2",
      legalRuleId: "x",
      documentId: "d2",
      locator: "art-x",
    },
  ];

  const batches = buildProvisionImportBatches(selections, 2);

  assert.deepEqual(
    batches.map((batch) => [batch.sourceVersionId, batch.items.length]),
    [
      ["v1", 2],
      ["v1", 2],
      ["v1", 1],
      ["v2", 1],
    ],
  );
  // Only the identity the API needs is sent.
  assert.deepEqual(batches[3].items, [{ documentId: "d2", locator: "art-x" }]);
});

test("whole-file selection keeps earlier picks from other files", () => {
  const existing = new Map([
    [
      "other",
      {
        ...base,
        sourceVersionId: "v1",
        legalRuleId: "other",
        documentId: "d2",
        locator: "art-9",
      },
    ],
  ]);

  const next = addDocumentIdentitiesToSelection(existing, {
    sourceVersionId: "v1",
    documentId: "d1",
    documentTitle: "Luật AI",
    items: [
      { legalRuleId: "a", locator: "art-1" },
      { legalRuleId: "b", locator: "art-2" },
    ],
  });

  assert.deepEqual([...next.keys()], ["other", "a", "b"]);
  // The previous map is not mutated so React sees a new state value.
  assert.equal(existing.size, 1);
  assert.equal(next.get("b")?.documentId, "d1");
});
