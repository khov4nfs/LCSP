import { NextRequest } from "next/server";
import { requireSessionToken } from "@/lib/server/session-token";
import { upstreamJson, upstreamRequest } from "@/lib/server/upstream-request";

// Reuse the authenticated BFF; the upstream Admin guard is the authority.
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const response = await upstreamJson(await upstreamRequest("/admin/system-monitoring", { bearerToken: session.token }));
  response.headers.set("Cache-Control", "no-store");
  return response;
}
