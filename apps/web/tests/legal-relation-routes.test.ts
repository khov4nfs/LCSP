import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import {
  LEGAL_RELATION_EFFECT_STATES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  legalDocumentRelationSchema,
} from "@lcsp/contracts/legal-source";

import { GET } from "../src/app/api/admin/legal-source-versions/[versionId]/relations/route.ts";
import { POST } from "../src/app/api/admin/legal-source-versions/[versionId]/relations/[relationId]/review/route.ts";

const sessionCookie = "lcsp_session=isolated-session";
const versionId = "00000000-0000-4000-8000-000000000001";
const relationId = "a".repeat(64);

const relation = legalDocumentRelationSchema.parse({
  id: relationId,
  kind: LEGAL_RELATION_KINDS.REPEALS,
  granularity: null,
  reviewState: LEGAL_RELATION_REVIEW_STATES.SUGGESTED,
  fromDocumentId: "law-134",
  fromNodeId: "n1",
  fromLocator: "/chapter/viii/article/33",
  toDocumentId: "law-71",
  toNodeId: "n2",
  toLocator: "/chapter/iv",
  targetText: "Chương IV",
  evidenceText: "Bãi bỏ Chương IV",
  effectiveDate: "2026-03-01",
  effectEligibility: LEGAL_RELATION_EFFECT_STATES.ACTIVE,
  conflict: false,
  // This fixture has no prior rejection warning to forward.
  changedSinceRejection: false,
});

function listContext(id: string = versionId) {
  return { params: Promise.resolve({ versionId: id }) };
}
function reviewContext(id: string = versionId, rel: string = relationId) {
  return { params: Promise.resolve({ versionId: id, relationId: rel }) };
}

test("GET relations forwards query and auth and validates the list", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl: URL | undefined;
  let authorization: string | null = null;
  globalThis.fetch = async (input, init) => {
    requestedUrl = new URL(String(input));
    authorization = new Headers(init?.headers).get("authorization");
    return Response.json({ ok: true, data: [relation] });
  };
  try {
    const response = await GET(
      new NextRequest(
        `http://localhost/api/admin/legal-source-versions/${versionId}/relations?documentId=law-71&direction=INCOMING`,
        { headers: { cookie: sessionCookie } },
      ),
      listContext(),
    );
    assert.equal(response.status, 200);
    assert.equal(
      requestedUrl?.pathname,
      `/admin/legal-source-versions/${versionId}/relations`,
    );
    assert.equal(requestedUrl?.searchParams.get("documentId"), "law-71");
    assert.equal(requestedUrl?.searchParams.get("direction"), "INCOMING");
    assert.equal(authorization, "Bearer isolated-session");
    assert.deepEqual((await response.json()).data, [relation]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET relations rejects a malformed version id without calling upstream", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return Response.json({ ok: true, data: [] });
  };
  try {
    const response = await GET(
      new NextRequest("http://localhost/api/admin/legal-source-versions/not-a-uuid/relations", {
        headers: { cookie: sessionCookie },
      }),
      listContext("not-a-uuid"),
    );
    assert.equal(response.status, 422);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST review forwards the decision body and validates the relation", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl: URL | undefined;
  let forwardedBody: unknown;
  let method: string | undefined;
  globalThis.fetch = async (input, init) => {
    requestedUrl = new URL(String(input));
    method = init?.method;
    forwardedBody = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: relation });
  };
  try {
    const response = await POST(
      new NextRequest(
        `http://localhost/api/admin/legal-source-versions/${versionId}/relations/${relationId}/review`,
        {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({ decision: LEGAL_RELATION_REVIEW_STATES.CONFIRMED }),
        },
      ),
      reviewContext(),
    );
    assert.equal(response.status, 200);
    assert.equal(method, "POST");
    assert.equal(
      requestedUrl?.pathname,
      `/admin/legal-source-versions/${versionId}/relations/${relationId}/review`,
    );
    assert.deepEqual(forwardedBody, { decision: "CONFIRMED" });
    assert.deepEqual((await response.json()).data, relation);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST review rejects SUGGESTED as a decision and a malformed relation id", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return Response.json({ ok: true, data: relation });
  };
  try {
    const request = (decision: string, id: string) =>
      new NextRequest(
        `http://localhost/api/admin/legal-source-versions/${versionId}/relations/${id}/review`,
        {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({ decision }),
        },
      );
    const badDecision = await POST(request("SUGGESTED", relationId), reviewContext());
    assert.equal(badDecision.status, 422);
    const badId = await POST(request("CONFIRMED", "../etc"), reviewContext(versionId, "../etc"));
    assert.equal(badId.status, 422);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
