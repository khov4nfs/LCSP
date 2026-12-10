import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import { problemEnvelope } from "../src/lib/api/problem-envelope.ts";
import { proxyLegalRuleCatalog } from "../src/lib/server/legal-rule-catalog-proxy.ts";

const sessionCookie = "lcsp_session=isolated-session";
const sourceVersionId = "00000000-0000-4000-8000-000000000001";
const savedRuleId = "00000000-0000-4000-8000-000000000002";

function context(segments: string[]) {
  return { params: Promise.resolve({ segments }) };
}

test("GET source provisions forwards query/auth and validates the response", async () => {
  const originalFetch = globalThis.fetch;
  const page = {
    sourceVersionId,
    documentId: "document-1",
    total: 0,
    page: 2,
    pageSize: 25,
    items: [],
    limitations: [],
  };
  let requestedUrl: URL | undefined;
  let requestedAuthorization: string | null = null;
  globalThis.fetch = async (input, init) => {
    requestedUrl = new URL(String(input));
    requestedAuthorization = new Headers(init?.headers).get("authorization");
    return Response.json({ ok: true, data: page });
  };

  try {
    const response = await proxyLegalRuleCatalog(
      new NextRequest(
        `http://localhost/api/admin/legal-rule-catalog/source-provisions?sourceVersionId=${sourceVersionId}&documentId=document-1&page=2&pageSize=25`,
        { headers: { cookie: sessionCookie } },
      ),
      context(["source-provisions"]),
    );

    assert.equal(response.status, 200);
    assert.equal(
      requestedUrl?.pathname,
      "/admin/legal-rule-catalog/source-provisions",
    );
    assert.equal(requestedUrl?.searchParams.get("page"), "2");
    assert.equal(requestedUrl?.searchParams.get("pageSize"), "25");
    assert.equal(requestedUrl?.searchParams.get("documentId"), "document-1");
    assert.equal(
      requestedUrl?.searchParams.get("sourceVersionId"),
      sourceVersionId,
    );
    assert.equal(requestedAuthorization, "Bearer isolated-session");

    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(
      C.legalRuleSourceProvisionPageSchema.safeParse(result.data).success,
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST provision import validates and forwards its catalog-scoped body", async () => {
  const originalFetch = globalThis.fetch;
  const importBody = {
    documentId: "document-1",
    locator: "art-5::cl-1::pt-a",
    expectedRevision: 3,
  };
  const saved = { rule: { id: savedRuleId }, catalogRevision: 4 };
  let requestedUrl: URL | undefined;
  let requestedMethod: string | undefined;
  let requestedBody: unknown;
  globalThis.fetch = async (input, init) => {
    requestedUrl = new URL(String(input));
    requestedMethod = init?.method;
    requestedBody = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: saved });
  };

  try {
    const response = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/catalog-1/source-provisions/import",
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(importBody),
        },
      ),
      context(["catalog-1", "source-provisions", "import"]),
    );

    assert.equal(response.status, 200);
    assert.equal(
      requestedUrl?.pathname,
      "/admin/legal-rule-catalog/catalog-1/source-provisions/import",
    );
    assert.equal(requestedMethod, "POST");
    assert.deepEqual(requestedBody, importBody);
    assert.equal(
      C.legalRuleSourceProvisionImportSchema.safeParse(requestedBody).success,
      true,
    );
    const result = await response.json();
    assert.equal(C.legalRuleSavedSchema.safeParse(result.data).success, true);

    for (const invalidBody of [undefined, { ...importBody, extra: true }]) {
      const invalidResponse = await proxyLegalRuleCatalog(
        new NextRequest(
          "http://localhost/api/admin/legal-rule-catalog/catalog-1/source-provisions/import",
          {
            method: "POST",
            headers: {
              cookie: sessionCookie,
              "content-type": "application/json",
            },
            ...(invalidBody === undefined
              ? {}
              : { body: JSON.stringify(invalidBody) }),
          },
        ),
        context(["catalog-1", "source-provisions", "import"]),
      );
      assert.equal(invalidResponse.status, 422);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unknown paths and missing session are rejected before upstream calls", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ ok: true, data: {} });
  };

  try {
    const unknown = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/not-a-route",
        {
          headers: { cookie: sessionCookie },
        },
      ),
      context(["not-a-route"]),
    );
    assert.equal(unknown.status, 404);

    const unauthorized = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/source-provisions",
      ),
      context(["source-provisions"]),
    );
    assert.equal(unauthorized.status, 401);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("backend legal-rule errors retain their status and code", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json(problemEnvelope(C.LEGAL_RULE_CATALOG_ERRORS.STALE, 409), {
      status: 409,
    });

  try {
    const response = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/catalog-1/source-provisions/import",
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            documentId: "document-1",
            locator: "art-5::cl-1::pt-a",
            expectedRevision: 3,
          }),
        },
      ),
      context(["catalog-1", "source-provisions", "import"]),
    );
    const result = await response.json();

    assert.equal(response.status, 409);
    assert.equal(result.problem.code, C.LEGAL_RULE_CATALOG_ERRORS.STALE);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST assessment-rule import forwards a valid v1 document and rejects an invalid one before upstream", async () => {
  const originalFetch = globalThis.fetch;
  const result = {
    catalogVersionId: savedRuleId,
    catalogRevision: 3,
    legalSourceVersionId: sourceVersionId,
    dryRun: true,
    imported: [],
    excludedItems: [],
  };
  let upstreamCalls = 0;
  let requestedPath: string | undefined;
  globalThis.fetch = async (input) => {
    upstreamCalls += 1;
    requestedPath = new URL(String(input)).pathname;
    return Response.json({ ok: true, data: result });
  };
  const send = (body: unknown) =>
    proxyLegalRuleCatalog(
      new NextRequest(
        `http://localhost/api/admin/legal-rule-catalog/${savedRuleId}/assessment-rules/import`,
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      ),
      context([savedRuleId, "assessment-rules", "import"]),
    );

  try {
    const accepted = await send({
      schemaVersion: C.ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: savedRuleId,
      expectedCatalogRevision: 3,
      legalSourceVersionId: sourceVersionId,
      items: [],
      excludedItems: [],
    });
    assert.equal(accepted.status, 200);
    assert.equal(
      requestedPath,
      `/admin/legal-rule-catalog/${savedRuleId}/assessment-rules/import`,
    );
    assert.equal(upstreamCalls, 1);

    // An unsupported schema version is refused by the BFF without an upstream call.
    const rejected = await send({ schemaVersion: 2 });
    assert.equal(rejected.status, 422);
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET source provision identities and POST batch import are proxied and validated", async () => {
  const originalFetch = globalThis.fetch;
  const identities = {
    sourceVersionId,
    documentId: "document-1",
    total: 1,
    items: [{ legalRuleId: "rule-1", locator: "art-1::cl-1" }],
  };
  const batchBody = {
    items: [{ documentId: "document-1", locator: "art-1::cl-1" }],
    expectedRevision: 3,
  };
  const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({
      path: url.pathname,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json({
      ok: true,
      data: url.pathname.endsWith("identities")
        ? identities
        : { importedCount: 1, catalogRevision: 4 },
    });
  };

  try {
    const read = await proxyLegalRuleCatalog(
      new NextRequest(
        `http://localhost/api/admin/legal-rule-catalog/source-provisions/identities?sourceVersionId=${sourceVersionId}&documentId=document-1`,
        { headers: { cookie: sessionCookie } },
      ),
      context(["source-provisions", "identities"]),
    );
    assert.equal(read.status, 200);
    assert.equal(
      C.legalRuleSourceProvisionIdentityListSchema.safeParse(
        (await read.json()).data,
      ).success,
      true,
    );

    const write = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/catalog-1/source-provisions/import-batch",
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(batchBody),
        },
      ),
      context(["catalog-1", "source-provisions", "import-batch"]),
    );
    assert.equal(write.status, 200);
    assert.deepEqual(calls[1], {
      path: "/admin/legal-rule-catalog/catalog-1/source-provisions/import-batch",
      method: "POST",
      body: batchBody,
    });

    // An empty batch is rejected at the BFF before any upstream call.
    const rejected = await proxyLegalRuleCatalog(
      new NextRequest(
        "http://localhost/api/admin/legal-rule-catalog/catalog-1/source-provisions/import-batch",
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ ...batchBody, items: [] }),
        },
      ),
      context(["catalog-1", "source-provisions", "import-batch"]),
    );
    assert.equal(rejected.status, 422);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("POST carry-forward forwards a valid body, validates the report and refuses an invalid body before upstream", async () => {
  const originalFetch = globalThis.fetch;
  const baseCatalogId = "00000000-0000-4000-8000-000000000003";
  const report = {
    baseCatalogVersionId: baseCatalogId,
    targetCatalogVersionId: savedRuleId,
    dryRun: true,
    counts: {
      CARRIED: 0,
      ALREADY_CURRENT: 0,
      NEEDS_PREPARATION: 0,
      NOT_PORTABLE: 0,
      UNMATCHED: 0,
    },
    rules: [],
    newProvisionCount: 0,
    newProvisions: [],
  };
  let upstreamCalls = 0;
  let requestedPath: string | undefined;
  let forwardedBody: unknown;
  globalThis.fetch = async (input, init) => {
    upstreamCalls += 1;
    requestedPath = new URL(String(input)).pathname;
    forwardedBody = JSON.parse(String(init?.body));
    return Response.json({ ok: true, data: report });
  };
  const send = (body: unknown) =>
    proxyLegalRuleCatalog(
      new NextRequest(
        `http://localhost/api/admin/legal-rule-catalog/${savedRuleId}/carry-forward`,
        {
          method: "POST",
          headers: {
            cookie: sessionCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      ),
      context([savedRuleId, "carry-forward"]),
    );

  try {
    const accepted = await send({
      baseCatalogVersionId: baseCatalogId,
      dryRun: true,
    });
    assert.equal(accepted.status, 200);
    assert.equal(
      requestedPath,
      `/admin/legal-rule-catalog/${savedRuleId}/carry-forward`,
    );
    assert.deepEqual(forwardedBody, {
      baseCatalogVersionId: baseCatalogId,
      dryRun: true,
    });
    assert.equal(upstreamCalls, 1);

    // A body that names no base catalog is refused by the BFF without an upstream call.
    const rejected = await send({ dryRun: true });
    assert.equal(rejected.status, 422);
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
