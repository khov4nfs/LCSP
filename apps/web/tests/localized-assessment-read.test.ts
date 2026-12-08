import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  assessmentFinalReportArtifactVersionedSchema,
  buildAssessmentReportPresentation,
} from "@lcsp/contracts/assessment-report";
import {
  assessmentEventsPageSchema,
  ruleAuditCatalogSchema,
} from "@lcsp/contracts/assessment-domain";
import { GET as reportRoute } from "../src/app/api/assessments/[id]/artifacts/[artifactId]/report/route.ts";
import { GET as eventsRoute } from "../src/app/api/assessments/[id]/events/route.ts";
import { GET as catalogRoute } from "../src/app/api/assessments/[id]/rules/route.ts";
import { projectConversation } from "../src/features/assessment-runtime/utils/conversation-projection.ts";
import type { AssessmentEvent } from "@lcsp/contracts/assessment";
import type { SubmitRuleAudit } from "@lcsp/contracts/assessment-domain";

// Validated wire data only. The API producer test verifies these against real HTTP controllers/services.
const wire = z
  .object({
    reports: z.record(z.string(), assessmentFinalReportArtifactVersionedSchema),
    events: z.record(z.string(), assessmentEventsPageSchema),
    catalog: z.record(z.string(), ruleAuditCatalogSchema),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../src/public/assets/mocks/localized-assessment-wire.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );

function request(path: string, locale: string) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { cookie: `lcsp_session=fixture-session; lcsp_locale=${locale}` },
  });
}

for (const [key, report] of Object.entries(wire.reports))
  test(`${key}: JSON BFF supplies the complete versioned report to the view`, async () => {
    const locale = key.split(":")[1];
    const fetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      assert.equal(
        new URL(String(input)).pathname,
        `/assessments/${report.assessmentId}/artifacts/${report.artifactId}/download`,
      );
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer fixture-session");
      assert.equal(headers.get("x-lcsp-locale"), null);
      return Response.json(report);
    };
    try {
      const response = await reportRoute(request("/report", locale), {
        params: Promise.resolve({
          id: report.assessmentId,
          artifactId: report.artifactId,
        }),
      });
      assert.equal(response.status, 200);
      const result = z
        .object({
          ok: z.literal(true),
          data: assessmentFinalReportArtifactVersionedSchema,
        })
        .parse(await response.json());
      assert.deepEqual(result.data, report);
      assert.equal(result.data.decisionFingerprint, report.decisionFingerprint);
      if ("ruleDetails" in result.data)
        assert.ok(
          buildAssessmentReportPresentation(result.data).sections.length > 0,
        );
      else
        assert.match(
          result.data.summary,
          new RegExp(`^${locale.toUpperCase()}:`),
        );
    } finally {
      globalThis.fetch = fetch;
    }
  });

for (const locale of ["en", "vi"] as const)
  test(`${locale}: paged BFF event history returns the original conversation narratives`, async () => {
    const first = wire.events["vi:0"];
    const fetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      assert.equal(new Headers(init?.headers).get("x-lcsp-locale"), null);
      const after = new URL(String(input)).searchParams.get("afterSequence");
      return Response.json({
        ok: true,
        data: wire.events[`vi:${after}`],
      });
    };
    try {
      const events: AssessmentEvent[] = [];
      for (const after of [0, 1]) {
        const response = await eventsRoute(
          request(`/events?afterSequence=${after}&limit=1`, locale),
          { params: Promise.resolve({ id: first.assessmentId }) },
        );
        assert.equal(response.status, 200);
        const { data } = z
          .object({ ok: z.literal(true), data: assessmentEventsPageSchema })
          .parse(await response.json());
        assert.deepEqual(data, wire.events[`vi:${after}`]);
        events.push(...data.events);
      }
      const projection = projectConversation({
        assessmentId: first.assessmentId,
        events,
        detail: null,
        requests: [],
        repository: null,
      });
      const work = projection.turns.find((turn) => "technical" in turn);
      assert.ok(work && "technical" in work);
      assert.deepEqual(
        work.technical.map((event) => event.summary),
        ["VI: Analysis 1", "VI: Analysis 2"],
      );
      assert.deepEqual(
        work.technical.map((event) => event.eventId),
        events.map((event) => event.eventId),
      );
    } finally {
      globalThis.fetch = fetch;
    }
  });

for (const locale of ["en", "vi"] as const)
  test(`${locale}: grouped catalog BFF preserves complete pinned selection across pages`, async () => {
    const first = wire.catalog["vi:0"];
    const fetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      assert.equal(new Headers(init?.headers).get("x-lcsp-locale"), null);
      const offset = new URL(String(input)).searchParams.get("offset");
      return Response.json({
        ok: true,
        data: wire.catalog[`vi:${offset}`],
      });
    };
    try {
      const selected: SubmitRuleAudit["rules"] = [];
      for (const offset of [0, 1]) {
        const response = await catalogRoute(
          request(`/rules?offset=${offset}&limit=1`, locale),
          { params: Promise.resolve({ id: first.assessmentId }) },
        );
        const { data } = z
          .object({ ok: z.literal(true), data: ruleAuditCatalogSchema })
          .parse(await response.json());
        assert.equal(response.status, 200);
        assert.deepEqual(data, wire.catalog[`vi:${offset}`]);
        assert.equal(data.ruleSetVersionId, first.ruleSetVersionId);
        assert.equal(data.ruleSetDigest, first.ruleSetDigest);
        assert.equal(data.repositorySnapshotId, first.repositorySnapshotId);
        assert.equal(data.repositoryCommit, first.repositoryCommit);
        for (const rule of data.rules) {
          assert.match(rule.concept, /^VI:/);
          assert.match(rule.summary, /^VI:/);
          assert.ok(
            rule.legalRequirements.every((requirement) =>
              requirement.title.startsWith("VI:"),
            ),
          );
          selected.push({
            assessmentRuleId: rule.assessmentRuleId,
            assessmentRuleVersion: rule.assessmentRuleVersion,
          });
        }
      }
      assert.deepEqual(selected, [
        { assessmentRuleId: "rule-1", assessmentRuleVersion: "v1" },
        { assessmentRuleId: "rule-2", assessmentRuleVersion: "v1" },
      ]);
      assert.deepEqual(
        first.groups[0].ruleIds,
        selected.map((rule) => rule.assessmentRuleId),
      );
      assert.equal(
        new Set(selected.map((rule) => rule.assessmentRuleId)).size,
        first.total,
      );
    } finally {
      globalThis.fetch = fetch;
    }
  });

test("JSON BFF rejects an internal overlay instead of presenting it as a report", async () => {
  const report = Object.values(wire.reports)[0],
    fetch = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({
      schemaVersion: "ASSESSMENT_LOCALIZED_REPORT_V1",
      localizedFields: { "/summary": "overlay" },
    });
  try {
    const response = await reportRoute(request("/report", "vi"), {
      params: Promise.resolve({
        id: report.assessmentId,
        artifactId: report.artifactId,
      }),
    });
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = fetch;
  }
});
