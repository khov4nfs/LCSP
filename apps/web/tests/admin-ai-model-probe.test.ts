import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import {
  aiModelProbeRequestSchema,
  aiModelProbeResultSchema,
} from "@lcsp/contracts/shared";
import { POST } from "../src/app/api/admin/ai-configuration/models/[id]/check/route.ts";
test("model probe BFF requires a session before dispatch", async () => {
  const response = await POST(
    new NextRequest(
      "http://localhost/api/admin/ai-configuration/models/saved/check",
      { method: "POST", body: "{}" },
    ),
    { params: Promise.resolve({ id: "saved" }) },
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).ok, false);
});
test("probe contracts reject browser-supplied keys and provider response bodies", () => {
  assert.equal(
    aiModelProbeRequestSchema.safeParse({ apiKey: "never-accept-client-key" })
      .success,
    false,
  );
  assert.equal(
    aiModelProbeResultSchema.safeParse({
      connected: true,
      status: 200,
      latencyMs: 12,
    }).success,
    true,
  );
  assert.equal(
    aiModelProbeResultSchema.safeParse({
      connected: true,
      status: 200,
      latencyMs: 12,
      apiKey: "never-return-key",
    }).success,
    false,
  );
});
