import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as getComparison } from "../src/app/api/assessments/[id]/comparison/[targetId]/route";
import { GET as getDownload } from "../src/app/api/assessments/[id]/comparison/[targetId]/export/route";
import { SESSION_COOKIE_NAME } from "../src/lib/session/session-store";

test("the comparison BFF requires a session before reading an assessment", async () => {
  const request = new NextRequest(
    "http://localhost/api/assessments/base/comparison/target",
  );
  const response = await getComparison(request, {
    params: Promise.resolve({ id: "base", targetId: "target" }),
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).ok, false);
});

const baseId = "00000000-0000-4000-8000-000000000001";
const authenticated = () =>
  new NextRequest("http://localhost/api/assessments/" + baseId, {
    headers: { cookie: SESSION_COOKIE_NAME + "=comparison-test-token" },
  });

test("encodes the target segment and rejects malformed upstream comparison data", async (t) => {
  const target = "target/segment?x=1";
  const upstream = t.mock.method(
    globalThis,
    "fetch",
    (...args: Parameters<typeof fetch>) => {
      assert.equal(args.length, 2);
      return Promise.resolve(
        Response.json({ ok: true, data: { unexpected: true } }),
      );
    },
  );
  const response = await getComparison(authenticated(), {
    params: Promise.resolve({ id: baseId, targetId: target }),
  });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).problem.status, 502);
  const [url, init] = upstream.mock.calls[0]!.arguments;
  assert.equal(
    new URL(String(url)).pathname,
    "/assessments/" + baseId + "/comparison/" + encodeURIComponent(target),
  );
  assert.equal(
    new Headers(init?.headers).get("authorization"),
    "Bearer comparison-test-token",
  );
});

test("proxies the attachment bytes without changing the digest or filename", async (t) => {
  const body = '{"comparisonDigest":"fixture"}';
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(body, {
        headers: {
          "content-type": "application/json",
          "content-disposition": 'attachment; filename="comparison.json"',
          "x-content-sha256": "a".repeat(64),
        },
      }),
  );
  const response = await getDownload(authenticated(), {
    params: Promise.resolve({ id: baseId, targetId: "target" }),
  });
  assert.equal(await response.text(), body);
  assert.equal(
    response.headers.get("content-disposition"),
    'attachment; filename="comparison.json"',
  );
  assert.equal(response.headers.get("x-content-sha256"), "a".repeat(64));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});
