import { HttpException } from "@nestjs/common";

/**
 * Business purpose: Read the stable problem code out of a refusal raised by another module, so monitoring reacts to
 * the reason (lost access, missing payment, unacknowledged rules) instead of a message.
 * Business rules:
 * - Only problem envelopes carry a code; any other error (network, bug) has none and is treated as unexpected.
 * Execution flow:
 * 1. Accept only HTTP exceptions whose body holds a `problem.code` string.
 * Failure cases:
 * - Returns undefined for anything else; never throws.
 * Side effects:
 * - Pure; no persistence.
 */
export function problemCodeOf(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body: unknown = error.getResponse();
  if (typeof body !== "object" || body === null || !("problem" in body)) {
    return undefined;
  }
  const problem = (body as { problem?: { code?: unknown } }).problem;
  return typeof problem?.code === "string" ? problem.code : undefined;
}
