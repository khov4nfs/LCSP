import "server-only";
import type { NextRequest } from "next/server";
import {
  aiProviderHistoryRequestSchema,
  aiProviderRequestPageSchema,
} from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Forward Admin provider evidence inspection through the session boundary.
 * Business rules:
 * - Strict selectors, bearer/correlation forwarding and safe response validation apply.
 * Execution flow:
 * 1. Resolve the saved connection id and delegate through shared BFF plumbing.
 * Failure cases:
 * - Invalid sessions, upstream problems and malformed evidence reject safely.
 * Side effects:
 * - One authenticated metadata/evidence request without financial mutation.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/ai-configuration/connections/${encodeURIComponent(id)}/requests`,
    aiProviderRequestPageSchema,
    aiProviderHistoryRequestSchema,
  );
}
