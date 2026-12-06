import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { billingReconciliationCaseItemSchema } from "@lcsp/contracts/billing";
import { AdminModelReconciliationTable } from "../src/features/admin/components/organisms/admin-model-reconciliation-table.tsx";
const fixtures = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/model-reconciliation-scenarios.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
test("queue prioritizes customer names, model and slot impact instead of opaque identifiers", () => {
  const rows = fixtures.map((item: unknown) =>
    billingReconciliationCaseItemSchema.parse(item),
  );
  const html = renderToStaticMarkup(
    <AdminModelReconciliationTable cases={rows} onInspect={() => {}} />,
  );
  assert.match(html, /Demo · Thu Hà/);
  assert.match(html, /claude-sonnet-4-6/);
  assert.doesNotMatch(html, />recon-demo-3</);
  assert.match(html, /data-slot-impact="released"/);
  // The timeout fixtures remain financially open, but no longer claim a physical slot hold.
  assert.doesNotMatch(html, /data-slot-impact="held"/);
});
