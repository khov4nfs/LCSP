import assert from "node:assert/strict";
import test from "node:test";

import { NextRequest } from "next/server";
import { GET } from "../src/app/api/assessments/[id]/evidence/[evidenceId]/source/route.ts";

const assessmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const evidenceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("source excerpt reaches the customer as an uncacheable response", async () => {
  const oldFetch = globalThis.fetch;
  let sentUrl = "";
  globalThis.fetch = async (url) => {
    sentUrl = String(url);
    return Response.json({
      ok: true,
      data: {
        path: "src/app.ts",
        repositoryKey: null,
        repositoryCommit: "a".repeat(40),
        firstLine: 1,
        highlight: { startLine: 1, endLine: 1 },
        lines: ["export {};"],
      },
    });
  };
  try {
    const response = await GET(
      new NextRequest(
        `http://localhost/api/assessments/${assessmentId}/evidence/${evidenceId}/source?query=0&match=1`,
        { headers: { cookie: "lcsp_session=authorized-test-session" } },
      ),
      { params: Promise.resolve({ id: assessmentId, evidenceId }) },
    );
    assert.equal(response.status, 200);
    assert.ok(sentUrl.endsWith(`/evidence/${evidenceId}/source?query=0&match=1`));
    // The body is customer code and the proxy does not carry upstream headers.
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  } finally {
    globalThis.fetch = oldFetch;
  }
});
