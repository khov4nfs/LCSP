import { setTimeout } from "node:timers/promises";
import dotenv from "dotenv";

dotenv.config({
  path: process.env.LCSP_DEPLOY_ENV_FILE ?? ".env.pm2",
  quiet: true,
});
const key = process.env.WORKER_API_KEY;
if (!key)
  throw new Error("WORKER_API_KEY is required for authenticated native drain");
const url = `${(process.env.LCSP_AGENT_SERVER_URL ?? "http://127.0.0.1:2024").replace(/\/$/, "")}/internal/execution-capacity`;
const reopen = process.argv.includes("--resume-admission");
// The post-restart probe observes admission without changing the runtime's drain flag.
const checkAdmission = process.argv.includes("--check-admission");

/**
 * Business purpose: Drain native execution before replacement and verify that the new runtime accepts work.
 * Business rules:
 * - Never terminate an admitted Root or infer quiescence from lease TTL; keep credentials in headers.
 * Execution flow:
 * 1. Set the drain flag for operator controls or read it for the post-restart probe.
 * 2. When draining, wait until physical execution is quiescent. When probing, require open admission.
 * Failure cases:
 * - Invalid responses or a still-drained replacement block release verification. An interrupted drain leaves admission fenced.
 * Side effects:
 * - Drain and resume change admission state. The probe is read-only. All modes print sanitized aggregate receipts.
 */
async function drain() {
  let method = checkAdmission ? "GET" : "POST";
  for (;;) {
    const response = await fetch(url, {
      method,
      headers: { "x-worker-api-key": key, "content-type": "application/json" },
      body:
        method === "POST" ? JSON.stringify({ draining: !reopen }) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const envelope = await response.json();
    if (
      !response.ok ||
      envelope.ok !== true ||
      typeof envelope.data?.quiescent !== "boolean"
    ) {
      throw new Error(
        checkAdmission
          ? "Agent Runtime admission probe failed after restart"
          : "Native drain unavailable; deployment must not replace the runtime",
      );
    }
    if (checkAdmission && envelope.data.draining !== false) {
      throw new Error("Agent Runtime is still draining after restart");
    }
    console.log(
      JSON.stringify({
        observedAt: new Date().toISOString(),
        ...envelope.data,
      }),
    );
    if (checkAdmission || reopen || envelope.data.quiescent) return;
    method = "GET";
    await setTimeout(5000);
  }
}
await drain();
