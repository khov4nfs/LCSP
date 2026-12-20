import { randomUUID } from "node:crypto";
import {
  AGENT_EXECUTION_STATES,
  RUNTIME_FAILURE_REASONS,
  isRuntimeFailureReason,
} from "../src/assessment/agentic-runtime.ts";
import { finishAssessmentRootRequestSchema } from "../src/assessment-domain/schemas.ts";

describe("runtime failure reasons", () => {
  it("defines the bounded customer-safe reason set", () => {
    expect(Object.values(RUNTIME_FAILURE_REASONS).sort()).toEqual([
      "CAPACITY_UNAVAILABLE",
      "CHECKPOINT_NOT_AUTHORIZED",
      "EXECUTION_LEASE_LOST",
      "INTERNAL_ERROR",
      "MODEL_CALL_FAILED",
      "MODEL_PROVIDER_UNAVAILABLE",
      "MODEL_REFUSAL",
      "PLATFORM_INTEGRITY_ERROR",
      "REPOSITORY_INDEX_FAILED",
      "REPOSITORY_SANDBOX_UNAVAILABLE",
      "USAGE_RECORDING_FAILED",
    ]);
  });

  it("accepts every bounded reason on a FAILED finish", () => {
    for (const reason of Object.values(RUNTIME_FAILURE_REASONS)) {
      expect(
        finishAssessmentRootRequestSchema.safeParse({
          state: AGENT_EXECUTION_STATES.FAILED,
          reason,
        }).success,
      ).toBe(true);
    }
  });

  it("rejects an unknown reason on a FAILED finish", () => {
    const result = finishAssessmentRootRequestSchema.safeParse({
      state: AGENT_EXECUTION_STATES.FAILED,
      reason: "Traceback (most recent call last)",
    });
    expect(result.success).toBe(false);
  });

  it("still accepts a FAILED finish without a reason", () => {
    expect(
      finishAssessmentRootRequestSchema.safeParse({
        state: AGENT_EXECUTION_STATES.FAILED,
      }).success,
    ).toBe(true);
  });

  it("keeps free-form pause reasons for PAUSED", () => {
    expect(
      finishAssessmentRootRequestSchema.safeParse({
        state: AGENT_EXECUTION_STATES.PAUSED,
        checkpointId: randomUUID(),
        reason: "PAYMENT_REQUIRED",
      }).success,
    ).toBe(true);
  });

  it("recognizes only bounded reasons", () => {
    expect(isRuntimeFailureReason(RUNTIME_FAILURE_REASONS.INTERNAL_ERROR)).toBe(
      true,
    );
    expect(isRuntimeFailureReason("PAYMENT_REQUIRED")).toBe(false);
    expect(isRuntimeFailureReason(undefined)).toBe(false);
    expect(isRuntimeFailureReason(42)).toBe(false);
  });
});
