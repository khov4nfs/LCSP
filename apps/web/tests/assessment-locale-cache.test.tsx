import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import {
  useAssessmentReportQuery,
  useAssessmentDetailQuery,
  useHumanRequestsQuery,
} from "../src/lib/api/assessment-domain-queries.ts";
import {
  assessmentDetailSchema,
  assessmentHumanRequestsResultSchema,
} from "@lcsp/contracts/assessment-domain";
import { assessmentFinalReportArtifactVersionedSchema } from "@lcsp/contracts/assessment-report";

test("switching the shell locale reuses original assessment, question and report data", async () => {
  const read = (name: string) =>
    JSON.parse(
      readFileSync(
        new URL(`../src/public/assets/mocks/${name}`, import.meta.url),
        "utf8",
      ),
    );
  const detailFixture = read("localized-assessment-detail.json");
  const reportFixture = read("localized-assessment-wire.json");
  const detail = assessmentDetailSchema.parse(detailFixture.en);
  const questions = assessmentHumanRequestsResultSchema.parse(
    detailFixture.humanRequests.en,
  );
  const report = assessmentFinalReportArtifactVersionedSchema.parse(
    reportFixture.reports["ASSESSMENT_FINAL_REPORT_V2:vi"],
  );
  const data = new Map<string, unknown>([
    [`/api/assessments/${detail.assessment_id}`, detail],
    [`/api/assessments/${detail.assessment_id}/human-requests`, questions],
    [
      `/api/assessments/${detail.assessment_id}/artifacts/${report.artifactId}/report`,
      report,
    ],
  ]);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (url) => {
    const path = String(url);
    requests.push(path);
    return Response.json({ ok: true, data: data.get(path) });
  };
  function Consumer() {
    const caseView = useAssessmentDetailQuery(detail.assessment_id);
    const humanView = useHumanRequestsQuery(detail.assessment_id);
    const reportView = useAssessmentReportQuery(
      detail.assessment_id,
      report.artifactId,
    );
    return (
      <output>
        {JSON.stringify([caseView.data, humanView.data, reportView.data])}
      </output>
    );
  }
  try {
    setAppLocale("en");
    const mounted = render(
      <QueryClientProvider client={client}>
        <Consumer />
      </QueryClientProvider>,
    );
    await settle();
    const persisted = JSON.stringify([detail, questions, report]);
    assert.equal(mounted.textContent, persisted);
    for (const locale of ["vi", "en"] as const) {
      act(() => setAppLocale(locale));
      await settle();
      assert.equal(mounted.textContent, persisted);
      assert.equal(requests.length, 3);
    }
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
  }
});
