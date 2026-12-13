import type { NextRequest } from "next/server";
import { proxyAssessmentDownload } from "@/lib/server/assessment-domain-proxy";

// Preserve the backend's canonical JSON bytes and download digest through the owner-session proxy.
/**
 * Business purpose: Deliver a verifiable JSON comparison attachment.
 * Business rules:
 * - Forward the owner session and preserve the canonical bytes.
 * Execution flow:
 * 1. Resolve the ordered pair and forward its encoded path.
 * Failure cases:
 * - Upstream problems remain standard JSON errors.
 * Side effects:
 * - Performs one authenticated download request.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; targetId: string }> },
) {
  const { id, targetId } = await params;
  return proxyAssessmentDownload(
    request,
    id,
    "/comparison/" + encodeURIComponent(targetId) + "/export",
  );
}
