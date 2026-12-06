import "server-only";

import type { NextRequest } from "next/server";
import { proxyEventStream } from "./proxy-event-stream";
import { requireSessionToken } from "./session-token";
import { upstreamUrl } from "./upstream-request";

/**
 * Business purpose: Deliver the Admin-only invocation tree via existing SSE transport.
 *
 * Business rules:
 * - Use only the fixed upstream path; worker credentials never enter the browser.
 *
 * Execution flow:
 * 1. Require session, then forward the SSE request and disconnect signal.
 *
 * Failure cases:
 * - Missing session or upstream rejection remains a failed request.
 *
 * Side effects:
 * - Opens one read-only stream; no runtime mutation.
 */
export function proxyWorkflowMonitoringStream(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  return proxyEventStream(
    upstreamUrl("/admin/workflow-monitoring/stream"),
    {
      accept: "text/event-stream",
      authorization: `Bearer ${session.token}`,
      "x-correlation-id": request.headers.get("x-correlation-id") ?? crypto.randomUUID(),
    },
    request.signal,
  );
}
