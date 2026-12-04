import "server-only";
import type { NextRequest } from "next/server";
import {
  aiModelProbeRequestSchema,
  aiModelProbeResultSchema,
} from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Proxy an explicit Admin model inference probe without exposing saved provider keys.
 * Business rules:
 * - Require an authenticated session and strict empty input; the shared mutation helper rejects mock-to-live requests.
 * Execution flow: 1. Read saved model id. 2. Validate empty input. 3. Forward Admin request and validate safe result.
 * Failure cases:
 * - Auth, invalid input and upstream errors use shared problem handling.
 * Side effects:
 * - One upstream inference diagnostic can incur provider token charges.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/ai-configuration/models/${encodeURIComponent(id)}/check`,
    aiModelProbeResultSchema,
    aiModelProbeRequestSchema,
  );
}
