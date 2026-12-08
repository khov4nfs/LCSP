import "server-only";
import type { NextRequest } from "next/server";
import { aiProviderAccountSchema } from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Proxy an Admin's read-only provider account check without exposing stored API keys.
 * Business rules:
 * - The encoded id identifies a saved connection; authorization stays with NestJS.
 * Execution flow: 1. Await route params. 2. Forward POST. 3. Validate safe status response.
 * Failure cases:
 * - Missing session or unavailable connection is returned through shared problem handling.
 * Side effects:
 * - One upstream check request; never generates model output.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/ai-configuration/connections/${encodeURIComponent(id)}/account`,
    aiProviderAccountSchema,
  );
}
