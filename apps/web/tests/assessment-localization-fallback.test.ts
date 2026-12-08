import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { ruleAuditCatalogSchema } from "@lcsp/contracts/assessment-domain";
import { GET as getDetail } from "../src/app/api/assessments/[id]/route.ts";
import { GET as getQuestions } from "../src/app/api/assessments/[id]/human-requests/route.ts";
import { GET as getRules } from "../src/app/api/assessments/[id]/rules/route.ts";
import { problemEnvelope } from "../src/lib/api/problem-envelope.ts";

const wire = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/localized-assessment-detail.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const catalog = ruleAuditCatalogSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/selected-rule-audit-catalog.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const id = wire.en.assessment_id as string;
const routes = [
  { suffix: "", handler: getDetail, data: wire.en },
  {
    suffix: "/human-requests",
    handler: getQuestions,
    data: wire.humanRequests.en,
  },
];

test("assessment reads request canonical data once for either app locale", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; headers: Headers }> = [];
  const canonicalRoutes = [
    ...routes,
    { suffix: "/rules", handler: getRules, data: catalog },
  ];
  try {
    for (const locale of ["en", "vi"]) {
      for (const { suffix, handler, data } of canonicalRoutes) {
        calls.length = 0;
        globalThis.fetch = async (input, init) => {
          calls.push({
            url: String(input),
            headers: new Headers(init?.headers),
          });
          return Response.json({
            ok: true,
            // An API from before the cutover can still attach retired readiness fields.
            data:
              suffix === "/rules"
                ? { ...data, localizationState: "READY" }
                : data,
          });
        };
        const response = await handler(
          new NextRequest(`http://localhost/api/assessments/${id}${suffix}`, {
            headers: {
              cookie: `lcsp_session=test-token; lcsp_locale=${locale}`,
            },
          }),
          { params: Promise.resolve({ id }) },
        );
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).data, data);
        assert.equal(calls.length, 1);
        assert.equal(
          calls[0].headers.get("authorization"),
          "Bearer test-token",
        );
        assert.equal(calls[0].headers.has("x-lcsp-locale"), false);
        assert.equal(
          new URL(calls[0].url).searchParams.has(
            "allowPendingLocalizationFallback",
          ),
          false,
        );
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
