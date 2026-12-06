import "server-only";
import type {NextRequest} from "next/server";
import {aiProviderTestEmailSchema} from "@lcsp/contracts/shared";
import {adminAiUpstream} from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Forward an explicit Admin manual quota-alert action without accepting recipient overrides.
 * Business rules:
 * - Session and correlation forwarding apply; no provider credential is sent by the browser.
 * Execution flow:
 * 1. Resolve connection identity and delegate to the protected API.
 * Failure cases:
 * - Invalid sessions or SMTP failures preserve standard problem responses.
 * Side effects:
 * - Sends one labelled quota alert through the API, using a provider metadata read without a debit.
 */
export async function POST(request:NextRequest,context:{params:Promise<{id:string}>}){
 const {id}=await context.params;
 return adminAiUpstream(request,`/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring/test-email`,aiProviderTestEmailSchema);
}
