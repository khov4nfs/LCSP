import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ADMISSION_STATES, type BillingReconciliationCaseDetailResponse } from "@lcsp/contracts/billing";
import { AdminModelReconciliationDecisionForm } from "../src/features/admin/components/molecules/admin-model-reconciliation-decision-form.tsx";

const detail = {
  caseId: "case-1",
  state: "OPEN",
  evidenceArtifact: null,
} as BillingReconciliationCaseDetailResponse;

test("Admin decision form permits manual no-usage with rationale without a provider artifact", () => {
  const html = renderToStaticMarkup(
    <AdminModelReconciliationDecisionForm
      detail={detail}
      onSubmit={async () => {}}
      isSubmitting={false}
    />,
  );
  assert.match(html, /CONFIRM_NO_USAGE/);
  assert.doesNotMatch(html, /value="CONFIRM_NO_USAGE"[^>]*disabled/);
  assert.match(html, /name="auditRationale"/);
});

test("Admin manual decision form does not submit or claim provider evidence even when historical metadata exists", () => {
  const verified = {
    ...detail,
    evidenceArtifact: {
      artifactId: "artifact-1",
      provider: "anthropic",
      sha256: "a".repeat(64),
      coverageStart: "2026-11-28T00:00:00.000Z",
      coverageEnd: "2026-11-28T00:05:00.000Z",
      verified: true,
      ingestedAt: "2026-11-28T00:06:00.000Z",
    },
  } as BillingReconciliationCaseDetailResponse;
  const html = renderToStaticMarkup(
    <AdminModelReconciliationDecisionForm
      detail={verified}
      onSubmit={async () => {}}
      isSubmitting={false}
    />,
  );
  assert.match(html, /value="CONFIRM_NO_USAGE"/);
  assert.doesNotMatch(html, /value="CONFIRM_NO_USAGE"[^>]*disabled/);
  assert.doesNotMatch(html, /name="providerLogArtifactId"/);
});

for (const state of [ADMISSION_STATES.PRICING_PENDING, ADMISSION_STATES.USAGE_PENDING]) {
test(`completed ${state} must not offer a no-usage decision`, () => {
  const html = renderToStaticMarkup(
    <AdminModelReconciliationDecisionForm
      detail={
        {
          ...detail,
          admission: { state },
        } as BillingReconciliationCaseDetailResponse
      }
      onSubmit={async () => {}}
      isSubmitting={false}
    />,
  );
  assert.doesNotMatch(html, /value="CONFIRM_NO_USAGE"/);
});

}
