import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  ruleSetDiffSchema,
} from "@lcsp/contracts/compliance-rule-set";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import { SESSION_COOKIE_NAME } from "../src/lib/session/session-store.ts";
import { proxyLegalRuleCatalog } from "../src/lib/server/legal-rule-catalog-proxy.ts";
import { GET as getDiff } from "../src/app/api/admin/compliance-rule-sets/[ruleSetVersionId]/diff/route.ts";

const cookie = `${SESSION_COOKIE_NAME}=isolated-session`;
const catalogId = "00000000-0000-4000-8000-000000000010";
const ruleSetId = "00000000-0000-4000-8000-000000000011";
const againstId = "00000000-0000-4000-8000-000000000012";
const emptyDiff = {
  baseRuleSetVersionId: againstId,
  candidateRuleSetVersionId: ruleSetId,
  added: 0,
  removed: 0,
  changed: 0,
  unchanged: 0,
  overlap: 0,
  entries: [],
};
const activationBody = {
  expectedRevision: 3,
  idempotencyKey: "00000000-0000-4000-8000-000000000013",
  results: [
    {
      ruleId: "00000000-0000-4000-8000-000000000014",
      resultId: "00000000-0000-4000-8000-000000000015",
      revision: 1,
    },
  ],
};

const catalogContext = (segments: string[]) => ({
  params: Promise.resolve({ segments }),
});

const noUpstream = (t: test.TestContext) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    calls.push(String(url));
    throw new Error("unexpected upstream request");
  });
  return calls;
};

const diffRequest = (id: string, search = "") =>
  getDiff(
    new NextRequest(
      `http://localhost/api/admin/compliance-rule-sets/${id}/diff${search}`,
      { headers: { cookie } },
    ),
    { params: Promise.resolve({ ruleSetVersionId: id }) },
  );

test("activation preview is proxied as a validated read-only POST", async (t) => {
  const seen: Array<{ path: string; method?: string; body?: unknown }> = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: URL | string, init?: RequestInit) => {
      seen.push({
        path: new URL(String(url)).pathname,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({
        ok: true,
        data: {
          diff: emptyDiff,
          activeRuleSetVersionId: againstId,
          removedCount: 0,
          requiresAcknowledgement: false,
        },
      });
    },
  );

  const response = await proxyLegalRuleCatalog(
    new NextRequest(
      `http://localhost/api/admin/legal-rule-catalog/${catalogId}/assessment-rules/activation-preview`,
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(activationBody),
      },
    ),
    catalogContext([catalogId, "assessment-rules", "activation-preview"]),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(seen, [
    {
      path: `/admin/legal-rule-catalog/${catalogId}/assessment-rules/activation-preview`,
      method: "POST",
      body: activationBody,
    },
  ]);
  assert.equal(
    C.legalRuleActivationPreviewSchema.safeParse((await response.json()).data)
      .success,
    true,
  );
});

test("activation preview rejects a non-boolean acknowledgement before any upstream call", async (t) => {
  const calls = noUpstream(t);
  const response = await proxyLegalRuleCatalog(
    new NextRequest(
      `http://localhost/api/admin/legal-rule-catalog/${catalogId}/assessment-rules/activation-preview`,
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ ...activationBody, acknowledgeRemovals: "yes" }),
      },
    ),
    catalogContext([catalogId, "assessment-rules", "activation-preview"]),
  );

  assert.equal(response.status, 422);
  assert.equal(
    (await response.json()).problem.code,
    C.LEGAL_RULE_CATALOG_ERRORS.INVALID,
  );
  assert.equal(calls.length, 0);
});

test("active baseline is proxied as a validated GET", async (t) => {
  const seen: Array<{ path: string; method?: string }> = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: URL | string, init?: RequestInit) => {
      seen.push({ path: new URL(String(url)).pathname, method: init?.method });
      return Response.json({
        ok: true,
        data: { activeRuleSetVersionId: null, items: [] },
      });
    },
  );

  const response = await proxyLegalRuleCatalog(
    new NextRequest(
      `http://localhost/api/admin/legal-rule-catalog/${catalogId}/assessment-rules/active-baseline`,
      { headers: { cookie } },
    ),
    catalogContext([catalogId, "assessment-rules", "active-baseline"]),
  );

  assert.equal(response.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0]?.path,
    `/admin/legal-rule-catalog/${catalogId}/assessment-rules/active-baseline`,
  );
  assert.equal(
    C.activeBaselineSchema.safeParse((await response.json()).data).success,
    true,
  );
});

test("diff route forwards the id and optional against and validates the response", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    urls.push(String(url));
    return Response.json({ ok: true, data: emptyDiff });
  });

  const withAgainst = await diffRequest(ruleSetId, `?against=${againstId}`);
  assert.equal(withAgainst.status, 200);
  assert.equal(
    ruleSetDiffSchema.safeParse((await withAgainst.json()).data).success,
    true,
  );
  const withoutAgainst = await diffRequest(ruleSetId);
  assert.equal(withoutAgainst.status, 200);

  assert.equal(
    new URL(urls[0] ?? "").pathname +
      new URL(urls[0] ?? "").search,
    `/admin/compliance-rule-sets/${ruleSetId}/diff?against=${againstId}`,
  );
  assert.equal(
    new URL(urls[1] ?? "").pathname + new URL(urls[1] ?? "").search,
    `/admin/compliance-rule-sets/${ruleSetId}/diff`,
  );
});

test("diff route rejects malformed identifiers before any upstream call", async (t) => {
  const calls = noUpstream(t);
  for (const response of [
    await diffRequest(ruleSetId, "?against=not-a-uuid"),
    await diffRequest("not-a-uuid"),
  ]) {
    assert.equal(response.status, 422);
    assert.equal(
      (await response.json()).problem.code,
      COMPLIANCE_RULE_SET_ERROR_CODES.submitRequestInvalid,
    );
  }
  assert.equal(calls.length, 0);
});

test("diff route requires a session", async (t) => {
  const calls = noUpstream(t);
  const response = await getDiff(
    new NextRequest(
      `http://localhost/api/admin/compliance-rule-sets/${ruleSetId}/diff`,
    ),
    { params: Promise.resolve({ ruleSetVersionId: ruleSetId }) },
  );
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});
