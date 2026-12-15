import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { setAppLocale } from "../src/lib/locale.ts";
import { LegalRuleDocumentFilter } from "../src/features/admin/components/molecules/legal-rule-document-filter.tsx";
import { render, settle } from "./support/dom.ts";

setAppLocale("en");

test("document filter tabs align document titles to the left instead of centering", async () => {
  const view = render(
    <LegalRuleDocumentFilter
      documents={[
        {
          documentId: "doc-1",
          title: "Luật An ninh mạng",
        },
        {
          documentId: "doc-2",
          title: "Luật Trí tuệ nhân tạo (134/2025/QH15)",
        },
      ]}
      documentId="doc-1"
      disabled={false}
      onChange={() => undefined}
      allDocuments={{
        checked: false,
        disabled: false,
        onCheckedChange: () => undefined,
      }}
    >
      <div>Rules</div>
    </LegalRuleDocumentFilter>,
  );
  await settle();

  const tabs = [...view.querySelectorAll<HTMLElement>('[role="tab"]')];
  assert.equal(tabs.length, 2);
  for (const tab of tabs) {
    const classes = tab.className.split(/\s+/);
    assert.ok(
      classes.includes("justify-start"),
      `Expected document tab "${tab.textContent}" to include justify-start so it is left-aligned, got: ${tab.className}`,
    );
    assert.ok(
      classes.includes("text-left") || classes.includes("text-start"),
      `Expected document tab "${tab.textContent}" to include text-left or text-start, got: ${tab.className}`,
    );
  }
});
