import "server-only";
import type { NextRequest } from "next/server";
import { aiProviderModelListSchema, aiProviderDiscoverySchema } from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Discover vendor models from an Admin connection draft.
 * Business rules:
 * - Shared validation and session forwarding prevent unvalidated credential proxying.
 * Execution flow:
 * 1. Validate and forward the draft, then validate the secret-free response.
 * Failure cases:
 * - Invalid session, draft or upstream data returns the shared problem contract.
 * Side effects:
 * - One metadata request; no persistence or inference.
 */
export function POST(request: NextRequest) {
 return adminAiUpstream(request,"/admin/ai-configuration/providers/models",aiProviderModelListSchema,aiProviderDiscoverySchema);
}
