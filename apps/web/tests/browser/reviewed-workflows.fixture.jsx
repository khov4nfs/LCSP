// Isolated HTTP/UI fixture. PostgreSQL authority is verified separately by API integration tests.
import React, { useState, useEffect } from "react";
import { RuleSetPreparationList } from "../../src/features/admin/components/organisms/rule-set-preparation-list";
import preparation from "../../src/public/assets/mocks/preparation-observability.json";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssessmentReportView } from "../../src/features/assessment-runtime/components/organisms/assessment-report-view";
import { RuleAuditPicker } from "../../src/features/assessment-runtime/components/organisms/rule-audit-picker";
import { LocaleProvider } from "../../src/components/providers/locale-provider";
import { setAppLocale } from "../../src/lib/locale";
import auditRequest from "../../src/public/assets/mocks/selected-rule-audit-request.json";
import grouping from "../../src/public/assets/mocks/rule-grouping-review.json";
import details from "../../src/public/assets/mocks/localized-assessment-detail.json";
import reports from "../../src/public/assets/mocks/localized-assessment-wire.json";
import artifact from "../../src/public/assets/mocks/reviewed-report-browser.json";
import hiddenControls from "../../src/public/assets/mocks/hitl-hidden-controls.json";
import { HumanAnswerExchange } from "../../src/features/assessment-runtime/components/molecules/human-answer-exchange";
const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
const state = { auditSubmissions: [], reportReads: 0 };
Object.assign(window, { __fixture: state, __locale: setAppLocale });
if (location.pathname === "/preparation") {
  globalThis.EventSource = class {
    constructor() {
      window.__preparationStream = this;
      setTimeout(() => this.onopen?.(new Event("open")), 0);
    }
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };
}
function PreparationFixture() {
  const [run, setRun] = useState(preparation.run);
  useEffect(() => {
    window.__preparationState = (state) =>
      setRun((current) => ({
        ...current,
        executionState: state,
        resumable: state === "PAUSED",
        failureReason: state === "PAUSED" ? "AGENT_BUDGET_REACHED" : null,
      }));
    return () => {
      delete window.__preparationState;
    };
  }, []);
  return (
    <RuleSetPreparationList
      preparations={[run]}
      availability={preparation.availability}
      ruleSets={[]}
    />
  );
}
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (location.pathname === "/preparation" && url.includes("/activity"))
    return Response.json({
      ok: true,
      data: url.includes("cursor=") ? preparation.older : preparation.page,
    });

  if (url.endsWith("/discovery-runs/latest"))
    return Response.json({
      ok: true,
      data: { available: false, run: null, runs: [] },
    });
  if (url.endsWith("/rule-audits") && init?.method === "POST") {
    state.auditSubmissions.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true, data: auditRequest });
  }
  if (url.includes("/rules")) {
    return Response.json({
      ok: true,
      data: grouping.ruleCatalog.vi,
    });
  }
  if (url.endsWith("/report")) {
    state.reportReads += 1;
    // Mutate a copy only so normal browser fixtures retain their original report narrative.
    const report = structuredClone(reports.reports["ASSESSMENT_FINAL_REPORT_V2:vi"]);
    if (location.pathname === "/hidden-report") report.ruleDetails[0].legalIntent = hiddenControls.reportNarrative;
    return Response.json({
      ok: true,
      data: report,
    });
  }
  const detail = structuredClone(details.vi);
  detail.case.artifacts = [artifact];
  return Response.json({ ok: true, data: detail });
};
const pathname = location.pathname;
createRoot(document.getElementById("root")).render(
  <LocaleProvider initialLocale="en">
    <QueryClientProvider client={client}>
      {pathname === "/preparation" ? (
        <PreparationFixture />
      ) : pathname === "/hidden-report" ? (
        <>
          <HumanAnswerExchange exchange={hiddenControls} />
          <AssessmentReportView assessmentId={id} />
        </>
      ) : pathname === "/report" ? (
        <AssessmentReportView assessmentId={id} />
      ) : (
        <RuleAuditPicker assessmentId={id} />
      )}
    </QueryClientProvider>
  </LocaleProvider>,
);
