import "server-only";

import type { NextRequest } from "next/server";
import {
  ROOT_CAPACITY_ERROR_CODES,
  rootCapacityControlResultSchema,
  rootCapacityControlSchema,
} from "@lcsp/contracts/assessment-domain";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import { isMockModeEnabled } from "./fixtures/response";
import { problemJson, successJson } from "./problem-json";
import { requireSessionToken } from "./session-token";
import { upstreamJson, upstreamRequest } from "./upstream-request";

/**
 * Business purpose: Forward one validated Admin capacity change to the audited control endpoint.
 * Business rules:
 * - A session is required locally; NestJS Admin RBAC and optimistic versioning stay authoritative.
 * - Mock sessions are read-only, so a demo can never fabricate a recorded capacity change.
 * - Only the strict contract payload (expected version, reason, policy) is forwarded.
 * Execution flow:
 * 1. Require a session and reject mock mode.
 * 2. Parse the body with the shared control schema.
 * 3. Forward it with one correlation ID.
 * 4. Validate the success payload or forward the problem.
 * Failure cases:
 * - 401 without a session, 403 in mock mode, 422 for invalid input, 502 for malformed success;
 *   upstream conflicts (409) and denials keep their status and problem code.
 * Side effects:
 * - One protected upstream mutation that updates the capacity policy and appends its audit receipt.
 */
export async function mutateAdminCapacity(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || crypto.randomUUID();
  if (isMockModeEnabled()) {
    return problemJson(SHARED_ERROR_CODES.forbidden, {
      status: 403,
      correlationId,
    });
  }
  const parsed = rootCapacityControlSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return problemJson(ROOT_CAPACITY_ERROR_CODES.invalid, {
      status: 422,
      correlationId,
    });
  }
  const upstream = await upstreamRequest("/admin/assessment-root-capacity", {
    method: "POST",
    bearerToken: session.token,
    headers: {
      "content-type": "application/json",
      "x-correlation-id": correlationId,
    },
    body: JSON.stringify(parsed.data),
  });
  if (!upstream.ok) return upstreamJson(upstream);
  const result = rootCapacityControlResultSchema.safeParse(upstream.data);
  return result.success
    ? successJson(result.data, { status: upstream.status })
    : problemJson(SHARED_ERROR_CODES.upstreamResponseInvalid, { status: 502 });
}
