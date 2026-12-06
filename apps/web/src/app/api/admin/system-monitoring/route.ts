import { NextRequest } from "next/server";
import { requireSessionToken } from "@/lib/server/session-token";
import { upstreamJson, upstreamRequest } from "@/lib/server/upstream-request";

/**
 * Business purpose: Expose infrastructure snapshots through the authenticated Web BFF.
 *
 * Business rules:
 * - Require a session; upstream Admin RBAC remains authoritative.
 *
 * Execution flow:
 * 1. Resolve the session, call the fixed upstream route, and return its envelope without caching.
 *
 * Failure cases:
 * - Missing session or upstream failure returns the existing error response.
 *
 * Side effects:
 * - Reads metrics through the backend; no runtime state is changed.
 */
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const response = await upstreamJson(await upstreamRequest("/admin/system-monitoring", { bearerToken: session.token }));
  response.headers.set("Cache-Control", "no-store");
  return response;
}
