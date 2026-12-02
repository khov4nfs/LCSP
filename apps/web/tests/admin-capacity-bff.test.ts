import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";
import {
  ROOT_CAPACITY_ERROR_CODES,
  rootCapacityStatusSchema,
} from "@lcsp/contracts/assessment-domain";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import { SESSION_COOKIE_NAME } from "../src/lib/session/session-store.ts";
import { GET, POST } from "../src/app/api/admin/assessment-root-capacity/route.ts";
import mock from "../src/public/assets/mocks/admin-capacity.json" with { type: "json" };

const URL_ = "http://localhost/api/admin/assessment-root-capacity";
const status = rootCapacityStatusSchema.parse(mock);
const command = {
  expectedVersion: status.version,
  reason: "planned assessment workload",
  policy: { ...status.policy, manualOverride: 10 },
};

const call = (
  handler: typeof GET | typeof POST,
  { authenticated = true, body }: { authenticated?: boolean; body?: unknown } = {},
) =>
  handler(
    new NextRequest(URL_, {
      method: handler === POST ? "POST" : "GET",
      headers: {
        ...(authenticated
          ? {
              cookie: `${SESSION_COOKIE_NAME}=e2e-admin-session-token`,
              "x-correlation-id": "corr-capacity-test",
            }
          : {}),
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const noUpstream = (t: test.TestContext) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    calls.push(String(url));
    throw new Error("unexpected upstream request");
  });
  return calls;
};

test("capacity BFF rejects unauthenticated reads and changes before any upstream access", async (t) => {
  const calls = noUpstream(t);
  for (const handler of [GET, POST]) {
    const response = await call(handler, { authenticated: false, body: handler === POST ? command : undefined });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).problem.code, AUTH_ERROR_CODES.sessionInvalid);
  }
  assert.equal(calls.length, 0);
});

test("capacity BFF never forwards a change from a mock session", async (t) => {
  const calls = noUpstream(t);
  const previous = process.env.MOCK_MODE;
  process.env.MOCK_MODE = "true";
  try {
    const response = await call(POST, { body: command });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).problem.code, SHARED_ERROR_CODES.forbidden);
  } finally {
    if (previous === undefined) delete process.env.MOCK_MODE;
    else process.env.MOCK_MODE = previous;
  }
  assert.equal(calls.length, 0);
});

test("capacity BFF rejects invalid or over-broad change bodies without upstream access", async (t) => {
  const calls = noUpstream(t);
  const bodies = [
    undefined,
    { ...command, reason: "short" },
    { ...command, expectedVersion: -1 },
    { ...command, policy: { ...command.policy, manualOverride: 99 } },
    { ...command, actorId: "spoofed-admin" },
  ];
  for (const body of bodies) {
    const response = await call(POST, { body });
    assert.equal(response.status, 422, JSON.stringify(body)?.slice(0, 60));
    assert.equal((await response.json()).problem.code, ROOT_CAPACITY_ERROR_CODES.invalid);
  }
  assert.equal(calls.length, 0);
});

test("capacity BFF forwards the validated command with bearer and correlation and returns the acknowledgement", async (t) => {
  let seen: { url: string; init?: RequestInit } | null = null;
  t.mock.method(globalThis, "fetch", async (url: URL | string, init?: RequestInit) => {
    seen = { url: String(url), init };
    return Response.json({ ok: true, data: { version: 8, desired: 10, effective: 0, internal: "x" } });
  });
  const response = await call(POST, { body: command });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { version: 8, desired: 10, effective: 0 });
  assert.equal(seen!.url, "http://localhost:3001/admin/assessment-root-capacity");
  assert.equal(seen!.init?.method, "POST");
  const headers = new Headers(seen!.init?.headers);
  assert.equal(headers.get("authorization"), "Bearer e2e-admin-session-token");
  assert.equal(headers.get("x-correlation-id"), "corr-capacity-test");
  assert.deepEqual(JSON.parse(String(seen!.init?.body)), command);
});

test("capacity BFF preserves upstream conflict and denial status and code", async (t) => {
  for (const [status_, code] of [
    [409, ROOT_CAPACITY_ERROR_CODES.conflict],
    [403, AUTH_ERROR_CODES.rbacDenied],
  ] as const) {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json(
        { ok: false, problem: { type: "about:blank", status: status_, code, titleKey: "t", detailKey: "d", requiredAction: "NONE", correlationId: "c", meta: {} } },
        { status: status_ },
      ),
    );
    const response = await call(POST, { body: command });
    assert.equal(response.status, status_);
    assert.equal((await response.json()).problem.code, code);
  }
});

test("capacity BFF reports a malformed upstream acknowledgement as 502", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, data: { version: "x" } }));
  const response = await call(POST, { body: command });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).problem.code, SHARED_ERROR_CODES.upstreamResponseInvalid);
});

test("capacity BFF status read strips internal host and metric snapshots", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      ok: true,
      data: { ...mock, hostId: "a".repeat(64), incarnationId: "inc", runtimeMetrics: { secret: 1 }, databaseMetrics: { secret: 2 } },
    }),
  );
  const response = await call(GET);
  assert.equal(response.status, 200);
  const data = (await response.json()).data;
  for (const field of ["hostId", "incarnationId", "runtimeMetrics", "databaseMetrics"]) {
    assert.equal(field in data, false, field);
  }
  assert.equal(data.active, status.active);
});
