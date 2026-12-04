// Production form with an isolated submission fixture; financial behavior is verified separately on PostgreSQL.
import React from "react";
import { createRoot } from "react-dom/client";
import { AdminModelReconciliationDecisionForm } from "../../src/features/admin/components/molecules/admin-model-reconciliation-decision-form";
import detail from "../../src/public/assets/mocks/billing-manual-reconciliation.json";
window.__submissions = [];
window.__rejectSubmission = true;
createRoot(document.getElementById("root")).render(
  <AdminModelReconciliationDecisionForm
    detail={detail}
    isSubmitting={false}
    onSubmit={async (payload) => {
      window.__submissions.push(structuredClone(payload));
      if (window.__rejectSubmission) throw new Error("Synthetic lost response");
    }}
  />,
);
